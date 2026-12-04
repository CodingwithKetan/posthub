import { Types } from "mongoose";
import { ContentPackageSchema, conflict, notFound, type PlatformId } from "@posthub/core";
import { connectDb } from "../connection";
import { toDraftDTO, toDraftSummaryDTO, toGenerationDTO, type DraftDTO, type DraftSummaryDTO, type GenerationDTO } from "../dto-ai";
import { ContentDraft, Generation, UsageLog, type GenerationKind } from "../models";
import { recordAudit } from "./audit";

const oid = (id: string, what: string) => {
  if (!Types.ObjectId.isValid(id)) throw notFound(what);
  return new Types.ObjectId(id);
};

// ---------- drafts ----------
export function emptyPackage(language = "en"): Record<string, unknown> {
  return {
    schemaVersion: 1,
    core: { topic: "", language, tone: "", audience: "" },
    text: { title: "", subtitle: "", shortSummary: "", body: "", callToAction: "" },
    seo: { metaDescription: "", slug: "", primaryKeyword: "", keywords: [] },
    taxonomy: { tags: [], hashtags: [], category: "", topics: [] },
    media: [],
    disclosure: { aiGenerated: false, sponsored: false, madeForKids: false },
    platformOverrides: {},
    localizations: {},
    provenance: {},
  };
}

/** Validate without rejecting: drafts may be half-written. Issues are stored for the UI. */
function assess(pkg: Record<string, unknown>) {
  const r = ContentPackageSchema.safeParse(pkg);
  const issues = r.success ? [] : r.error.issues.slice(0, 200).map((i) => ({ path: `/${i.path.map(String).join("/")}`, message: i.message }));
  const text = (pkg.text ?? {}) as { title?: string };
  const core = (pkg.core ?? {}) as { topic?: string };
  return { valid: r.success, issues, title: (text.title || core.topic || "").slice(0, 200) };
}

export async function listDrafts(workspaceId: string, limit = 100): Promise<DraftSummaryDTO[]> {
  await connectDb();
  const docs = await ContentDraft.find({ workspaceId, postId: null }).sort({ updatedAt: -1 }).limit(limit).lean();
  return docs.map(toDraftSummaryDTO);
}

export async function getDraft(workspaceId: string, id: string): Promise<DraftDTO> {
  await connectDb();
  const d = await ContentDraft.findOne({ _id: oid(id, "Draft"), workspaceId }).lean();
  if (!d) throw notFound("Draft");
  return toDraftDTO(d);
}

export async function createDraft(workspaceId: string, actorId: string, opts: { language?: string } = {}): Promise<DraftDTO> {
  await connectDb();
  const pkg = emptyPackage(opts.language);
  const a = assess(pkg);
  const [doc] = await ContentDraft.create([{ workspaceId, package: pkg, ...a, createdBy: actorId, updatedBy: actorId }]);
  return toDraftDTO(doc!.toObject());
}

export async function saveDraft(
  workspaceId: string,
  actorId: string,
  id: string,
  input: {
    package: Record<string, unknown>;
    platforms: PlatformId[];
    version: number;
    brief?: { notes: string; keywords: string[]; extraLanguages: string[] };
    seenGenerationId?: string;
  },
): Promise<DraftDTO> {
  await connectDb();
  const a = assess(input.package);
  // Optimistic concurrency: only the editor holding the latest version may write.
  const d = await ContentDraft.findOneAndUpdate(
    { _id: oid(id, "Draft"), workspaceId, version: input.version, postId: null },
    { $set: { package: input.package, platforms: input.platforms, ...a, ...(input.brief ? { brief: input.brief } : {}), ...(input.seenGenerationId ? { seenGenerationId: input.seenGenerationId } : {}), updatedBy: actorId }, $inc: { version: 1 } },
    { returnDocument: "after" },
  ).lean();
  if (!d) {
    const exists = await ContentDraft.findOne({ _id: id, workspaceId }).select("postId").lean();
    if (!exists) throw notFound("Draft");
    if (exists.postId) throw conflict("This draft has been scheduled. Open the post to change it");
    throw conflict("This draft was changed in another tab or by someone else. Reload to see the latest version");
  }
  return toDraftDTO(d);
}

export async function deleteDraft(workspaceId: string, actorId: string, id: string): Promise<void> {
  await connectDb();
  const res = await ContentDraft.deleteOne({ _id: oid(id, "Draft"), workspaceId, postId: null });
  if (res.deletedCount === 0) {
    if (await ContentDraft.exists({ _id: id, workspaceId })) throw conflict("This draft has been scheduled. Cancel the post first");
    throw notFound("Draft");
  }
  await recordAudit({ workspaceId, actorId, action: "draft.delete", targetType: "draft", targetId: id });
}

// ---------- generations & usage ----------
export async function startGeneration(args: {
  workspaceId: string;
  actorId: string;
  draftId: string | null;
  kind: GenerationKind;
  connectionId: string | null;
  provider: string;
  model: string;
  input: Record<string, unknown>;
}): Promise<string> {
  await connectDb();
  const [doc] = await Generation.create([
    {
      workspaceId: args.workspaceId,
      draftId: args.draftId && Types.ObjectId.isValid(args.draftId) ? args.draftId : null,
      kind: args.kind,
      connectionId: args.connectionId,
      provider: args.provider,
      model: args.model,
      input: args.input,
      createdBy: args.actorId,
    },
  ]);
  return String(doc!._id);
}

async function totalsFor(generationId: string) {
  const [row] = await UsageLog.aggregate<{ calls: number; inputTokens: number; outputTokens: number; cost: number; unpriced: number }>([
    { $match: { generationId: new Types.ObjectId(generationId) } },
    {
      $group: {
        _id: null,
        calls: { $sum: 1 },
        inputTokens: { $sum: "$inputTokens" },
        outputTokens: { $sum: "$outputTokens" },
        cost: { $sum: { $ifNull: ["$costUsd", 0] } },
        unpriced: { $sum: { $cond: [{ $and: [{ $eq: ["$costUsd", null] }, { $gt: [{ $add: ["$inputTokens", "$outputTokens"] }, 0] }] }, 1, 0] } },
      },
    },
  ]);
  if (!row) return { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: null };
  return { calls: row.calls, inputTokens: row.inputTokens, outputTokens: row.outputTokens, costUsd: row.unpriced > 0 ? null : row.cost };
}

export async function finishGeneration(workspaceId: string, id: string, result: { output?: Record<string, unknown>; error?: { kind: string; message: string; detail?: string } }): Promise<GenerationDTO> {
  await connectDb();
  const totals = await totalsFor(id);
  const d = await Generation.findOneAndUpdate(
    { _id: id, workspaceId },
    { $set: { status: result.error ? "failed" : "succeeded", output: result.output ?? null, error: result.error ?? null, totals, finishedAt: new Date() } },
    { returnDocument: "after" },
  ).lean();
  if (!d) throw notFound("Generation");
  return toGenerationDTO(d);
}

export async function getGeneration(workspaceId: string, id: string): Promise<GenerationDTO> {
  await connectDb();
  const d = await Generation.findOne({ _id: oid(id, "Generation"), workspaceId }).lean();
  if (!d) throw notFound("Generation");
  return toGenerationDTO(d);
}

export async function latestGenerationForDraft(workspaceId: string, draftId: string, kind: GenerationKind = "package"): Promise<GenerationDTO | null> {
  await connectDb();
  const d = await Generation.findOne({ workspaceId, draftId: oid(draftId, "Draft"), kind }).sort({ createdAt: -1 }).lean();
  return d ? toGenerationDTO(d) : null;
}

export async function recordUsage(entry: {
  workspaceId: string;
  generationId: string | null;
  userId: string | null;
  connectionId: string | null;
  task: string;
  operation: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  ms: number;
  ok: boolean;
  errorKind: string | null;
  attempt: number;
}): Promise<void> {
  await connectDb();
  await UsageLog.create(entry);
}

export type UsageSummaryRow = { model: string; provider: string; calls: number; failed: number; inputTokens: number; outputTokens: number; costUsd: number | null };
export async function usageSummary(workspaceId: string, sinceDays = 30): Promise<{ rows: UsageSummaryRow[]; since: string }> {
  await connectDb();
  const since = new Date(Date.now() - sinceDays * 86_400_000);
  const rows = await UsageLog.aggregate([
    { $match: { workspaceId: new Types.ObjectId(workspaceId), createdAt: { $gte: since } } },
    {
      $group: {
        _id: { model: "$model", provider: "$provider" },
        calls: { $sum: 1 },
        failed: { $sum: { $cond: ["$ok", 0, 1] } },
        inputTokens: { $sum: "$inputTokens" },
        outputTokens: { $sum: "$outputTokens" },
        cost: { $sum: { $ifNull: ["$costUsd", 0] } },
        unpriced: { $sum: { $cond: [{ $and: [{ $eq: ["$costUsd", null] }, { $gt: [{ $add: ["$inputTokens", "$outputTokens"] }, 0] }] }, 1, 0] } },
      },
    },
    { $sort: { cost: -1, calls: -1 } },
  ]);
  return {
    since: since.toISOString(),
    rows: rows.map((r) => ({ model: r._id.model, provider: r._id.provider, calls: r.calls, failed: r.failed, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.unpriced > 0 ? null : r.cost })),
  };
}

