import { Types } from "mongoose";
import { conflict, invalid, notFound, type AiConnectionInput, type AiSettingsInput, type AiTask, type BrandVoiceInput } from "@posthub/core";
import { getKeyring } from "@posthub/crypto";
import { connectDb, isDuplicateKeyError } from "../connection";
import { toAiConnectionDTO, toBrandVoiceDTO, type AiConnectionDTO, type BrandVoiceDTO } from "../dto-ai";
import { AiConnection, BrandVoice, PromptTemplate, Workspace, type IWorkspaceAiSettings } from "../models";
import { recordAudit } from "./audit";

const keyAad = (id: Types.ObjectId | string) => `ai-connection:${String(id)}`;
const oid = (id: string, what: string) => {
  if (!Types.ObjectId.isValid(id)) throw notFound(what);
  return new Types.ObjectId(id);
};

// ---------- connections ----------
export async function listAiConnections(workspaceId: string): Promise<AiConnectionDTO[]> {
  await connectDb();
  const docs = await AiConnection.find({ workspaceId }).select("+encryptedKey").collation({ locale: "en", strength: 2 }).sort({ name: 1 }).lean();
  return docs.map((d) => toAiConnectionDTO(d, !!d.encryptedKey));
}

export async function getAiConnection(workspaceId: string, id: string): Promise<AiConnectionDTO> {
  await connectDb();
  const d = await AiConnection.findOne({ _id: oid(id, "AI connection"), workspaceId }).select("+encryptedKey").lean();
  if (!d) throw notFound("AI connection");
  return toAiConnectionDTO(d, !!d.encryptedKey);
}

/** The only way to read a stored key. Callers must not log or return it. */
export async function unsealAiConnection(workspaceId: string, id: string): Promise<{ connection: AiConnectionDTO; apiKey: string | null }> {
  await connectDb();
  const d = await AiConnection.findOne({ _id: oid(id, "AI connection"), workspaceId }).select("+encryptedKey").lean();
  if (!d) throw notFound("AI connection");
  return { connection: toAiConnectionDTO(d, !!d.encryptedKey), apiKey: d.encryptedKey ? getKeyring().decrypt(d.encryptedKey, keyAad(d._id)) : null };
}

const duplicateName = (err: unknown) => (isDuplicateKeyError(err) ? conflict("A connection with this name already exists") : err);

export async function createAiConnection(workspaceId: string, actorId: string, input: AiConnectionInput): Promise<AiConnectionDTO> {
  await connectDb();
  const _id = new Types.ObjectId();
  const encryptedKey = input.apiKey ? getKeyring().encrypt(input.apiKey, keyAad(_id)) : null;
  try {
    await AiConnection.create({
      _id,
      workspaceId,
      name: input.name,
      provider: input.provider,
      baseUrl: input.baseUrl,
      encryptedKey,
      models: input.models,
      structuredMode: input.structuredMode,
      timeoutSec: input.timeoutSec,
      createdBy: actorId,
    });
  } catch (err) {
    throw duplicateName(err);
  }
  await recordAudit({ workspaceId, actorId, action: "ai_connection.create", targetType: "ai_connection", targetId: String(_id), meta: { provider: input.provider, keyStored: !!encryptedKey } });
  return getAiConnection(workspaceId, String(_id));
}

export async function updateAiConnection(workspaceId: string, actorId: string, id: string, input: AiConnectionInput): Promise<AiConnectionDTO> {
  await connectDb();
  const _id = oid(id, "AI connection");
  const existing = await AiConnection.findOne({ _id, workspaceId }).lean();
  if (!existing) throw notFound("AI connection");
  if (existing.provider !== input.provider) throw invalid("The provider of a connection can't change. Add a new connection instead", { provider: "Can't change after creation" });
  const set: Record<string, unknown> = {
    name: input.name,
    baseUrl: input.baseUrl,
    models: input.models,
    structuredMode: input.structuredMode,
    timeoutSec: input.timeoutSec,
  };
  // undefined or "" = keep the stored key; null = remove it; a value = replace it.
  if (input.apiKey === null) set.encryptedKey = null;
  else if (input.apiKey) set.encryptedKey = getKeyring().encrypt(input.apiKey, keyAad(_id));
  try {
    await AiConnection.updateOne({ _id, workspaceId }, { $set: set });
  } catch (err) {
    throw duplicateName(err);
  }
  await pruneTaskChoices(workspaceId, String(_id), input.models.map((m) => m.id));
  await recordAudit({ workspaceId, actorId, action: "ai_connection.update", targetType: "ai_connection", targetId: id, meta: { keyChanged: input.apiKey === null ? "removed" : input.apiKey ? "replaced" : "kept" } });
  return getAiConnection(workspaceId, id);
}

export async function deleteAiConnection(workspaceId: string, actorId: string, id: string): Promise<void> {
  await connectDb();
  const res = await AiConnection.deleteOne({ _id: oid(id, "AI connection"), workspaceId });
  if (res.deletedCount === 0) throw notFound("AI connection");
  await pruneTaskChoices(workspaceId, id, []);
  await recordAudit({ workspaceId, actorId, action: "ai_connection.delete", targetType: "ai_connection", targetId: id });
}

export async function recordAiConnectionTest(workspaceId: string, id: string, ok: boolean, message: string): Promise<void> {
  await connectDb();
  await AiConnection.updateOne({ _id: oid(id, "AI connection"), workspaceId }, { $set: { lastTest: { at: new Date(), ok, message: message.slice(0, 300) } } });
}

/** Clear task defaults that point at a removed connection or a model no longer listed on it. */
async function pruneTaskChoices(workspaceId: string, connectionId: string, keepModels: string[]) {
  const ws = await Workspace.findById(workspaceId).lean();
  const tasks = { ...(ws?.settings.ai?.tasks ?? {}) };
  let changed = false;
  for (const [task, choice] of Object.entries(tasks)) {
    if (choice && choice.connectionId === connectionId && !keepModels.includes(choice.model)) {
      tasks[task as AiTask] = null;
      changed = true;
    }
  }
  if (changed) await Workspace.updateOne({ _id: workspaceId }, { $set: { "settings.ai.tasks": tasks } });
}

// ---------- workspace AI settings ----------
export async function getAiSettings(workspaceId: string): Promise<IWorkspaceAiSettings> {
  await connectDb();
  const ws = await Workspace.findById(workspaceId).lean();
  if (!ws) throw notFound("Workspace");
  return { tasks: { ...(ws.settings.ai?.tasks ?? {}) }, moderation: ws.settings.ai?.moderation ?? true, bannedClaims: [...(ws.settings.ai?.bannedClaims ?? [])] };
}

export async function updateAiSettings(workspaceId: string, actorId: string, input: AiSettingsInput): Promise<IWorkspaceAiSettings> {
  await connectDb();
  const set: Record<string, unknown> = {};
  if (input.tasks) {
    const current = (await getAiSettings(workspaceId)).tasks;
    const fields: Record<string, string> = {};
    for (const [task, choice] of Object.entries(input.tasks)) {
      if (choice) {
        const conn = await AiConnection.findOne({ _id: choice.connectionId, workspaceId }).lean();
        const model = conn?.models.find((m) => m.id === choice.model);
        if (!conn) fields[`tasks.${task}`] = "That connection no longer exists";
        else if (!model) fields[`tasks.${task}`] = `${choice.model} isn't listed on ${conn.name}`;
      }
      current[task as AiTask] = choice ?? null;
    }
    if (Object.keys(fields).length) throw invalid("Some choices need attention", fields);
    set["settings.ai.tasks"] = current;
  }
  if (input.moderation !== undefined) set["settings.ai.moderation"] = input.moderation;
  if (input.bannedClaims) set["settings.ai.bannedClaims"] = [...new Set(input.bannedClaims)];
  await Workspace.updateOne({ _id: workspaceId }, { $set: set });
  await recordAudit({ workspaceId, actorId, action: "ai_settings.update", targetType: "workspace", targetId: workspaceId, meta: { fields: Object.keys(set) } });
  return getAiSettings(workspaceId);
}

// ---------- prompt templates ----------
export type TemplateVersionDTO = { key: string; version: number; body: string; note: string; createdAt: string; createdBy: string };
const toTemplateVersion = (t: { key: string; version: number; body: string; note: string; createdAt: Date; createdBy: Types.ObjectId }): TemplateVersionDTO => ({
  key: t.key,
  version: t.version,
  body: t.body,
  note: t.note,
  createdAt: t.createdAt.toISOString(),
  createdBy: String(t.createdBy),
});

/** Latest stored version per key (keys never edited are absent: they use the built-in default). */
export async function latestTemplates(workspaceId: string): Promise<Record<string, TemplateVersionDTO & { versions: number }>> {
  await connectDb();
  const rows = await PromptTemplate.aggregate([
    { $match: { workspaceId: new Types.ObjectId(workspaceId) } },
    { $sort: { key: 1, version: -1 } },
    { $group: { _id: "$key", doc: { $first: "$$ROOT" }, versions: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map((r) => [r._id as string, { ...toTemplateVersion(r.doc), versions: r.versions as number }]));
}

export async function templateHistory(workspaceId: string, key: string): Promise<TemplateVersionDTO[]> {
  await connectDb();
  const docs = await PromptTemplate.find({ workspaceId, key }).sort({ version: -1 }).limit(100).lean();
  return docs.map(toTemplateVersion);
}

/** Append a version. Restoring an old one is also an append, so history is never rewritten. */
export async function addTemplateVersion(workspaceId: string, actorId: string, key: string, body: string, note: string): Promise<TemplateVersionDTO> {
  await connectDb();
  for (let i = 0; i < 3; i++) {
    const last = await PromptTemplate.findOne({ workspaceId, key }).sort({ version: -1 }).lean();
    if (last && last.body === body) return toTemplateVersion(last); // no-op save
    try {
      const [doc] = await PromptTemplate.create([{ workspaceId, key, version: (last?.version ?? 0) + 1, body, note, createdBy: actorId }]);
      await recordAudit({ workspaceId, actorId, action: "prompt_template.save", targetType: "prompt_template", targetId: key, meta: { version: doc!.version } });
      return toTemplateVersion(doc!);
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err; // concurrent save took this number; retry
    }
  }
  throw conflict("Someone else is saving this template. Reload and try again");
}

// ---------- brand voices ----------
const duplicateVoice = (err: unknown) => (isDuplicateKeyError(err) ? conflict("A brand voice with this name already exists") : err);

export async function listBrandVoices(workspaceId: string): Promise<BrandVoiceDTO[]> {
  await connectDb();
  const docs = await BrandVoice.find({ workspaceId }).collation({ locale: "en", strength: 2 }).sort({ name: 1 }).lean();
  return docs.map(toBrandVoiceDTO);
}

export async function getBrandVoice(workspaceId: string, id: string): Promise<BrandVoiceDTO> {
  await connectDb();
  const d = await BrandVoice.findOne({ _id: oid(id, "Brand voice"), workspaceId }).lean();
  if (!d) throw notFound("Brand voice");
  return toBrandVoiceDTO(d);
}

export async function createBrandVoice(workspaceId: string, actorId: string, input: BrandVoiceInput): Promise<BrandVoiceDTO> {
  await connectDb();
  try {
    const [doc] = await BrandVoice.create([{ ...input, workspaceId, createdBy: actorId }]);
    await recordAudit({ workspaceId, actorId, action: "brand_voice.create", targetType: "brand_voice", targetId: String(doc!._id) });
    return toBrandVoiceDTO(doc!.toObject());
  } catch (err) {
    throw duplicateVoice(err);
  }
}

export async function updateBrandVoice(workspaceId: string, actorId: string, id: string, input: BrandVoiceInput): Promise<BrandVoiceDTO> {
  await connectDb();
  try {
    const d = await BrandVoice.findOneAndUpdate({ _id: oid(id, "Brand voice"), workspaceId }, { $set: input }, { returnDocument: "after" }).lean();
    if (!d) throw notFound("Brand voice");
    await recordAudit({ workspaceId, actorId, action: "brand_voice.update", targetType: "brand_voice", targetId: id });
    return toBrandVoiceDTO(d);
  } catch (err) {
    throw duplicateVoice(err);
  }
}

export async function deleteBrandVoice(workspaceId: string, actorId: string, id: string): Promise<void> {
  await connectDb();
  const res = await BrandVoice.deleteOne({ _id: oid(id, "Brand voice"), workspaceId });
  if (res.deletedCount === 0) throw notFound("Brand voice");
  await recordAudit({ workspaceId, actorId, action: "brand_voice.delete", targetType: "brand_voice", targetId: id });
}
