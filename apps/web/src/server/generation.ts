import "server-only";
import { z } from "zod";
import { AppError, AltTextInput, invalid, GenerateInput, ImageGenerateInput, ObjectId, RegenerateFieldInput, type Brief, type ProposedChange } from "@posthub/core";
import {
  allowedUrlsFrom,
  checkChanges,
  generateAltText,
  generatePackage,
  localizePackage,
  moderate,
  packageChanges,
  rewriteField,
  type BrandVoiceForPrompt,
  type GuardrailContext,
  type GuardrailFinding,
  type ModerationFinding,
  type PromptContext,
} from "@posthub/ai";
import {
  createMediaAsset,
  finishGeneration,
  getAiSettings,
  getBrandVoice,
  getMediaAssetForRead,
  startGeneration,
  type GenerationKind,
  type MediaAssetDTO,
} from "@posthub/db";
import { aiFailure, aiFor, hasTaskModel, optional, templateSource, type BoundAi } from "./ai";
import { imageForVision, inspectImage } from "./images";
import type { WorkspaceContext } from "./session";
import { getStorage, newStorageKey } from "./storage";

export const GenerateBody = GenerateInput.extend({ draftId: ObjectId.nullable().default(null) });
export const RewriteBody = RegenerateFieldInput.extend({ hasMedia: z.boolean().default(false), draftId: ObjectId.nullable().default(null) });
export const AltTextBody = AltTextInput.extend({ draftId: ObjectId.nullable().default(null) });
export const ImageBody = ImageGenerateInput.extend({ draftId: ObjectId.nullable().default(null) });

export type GenerateResult = {
  generationId: string;
  model: string;
  changes: ProposedChange[];
  findings: GuardrailFinding[];
  moderation: ModerationFinding[];
  /** Steps that were skipped or failed without stopping the generation. */
  notices: string[];
  totals: { calls: number; inputTokens: number; outputTokens: number; costUsd: number | null };
};

async function loadVoice(workspaceId: string, id: string | null): Promise<BrandVoiceForPrompt | null> {
  if (!id) return null;
  return getBrandVoice(workspaceId, id).catch(() => null);
}

function guardrails(brief: Brief, voice: BrandVoiceForPrompt | null, bannedClaims: string[]): GuardrailContext {
  return {
    allowedUrls: allowedUrlsFrom(brief),
    bannedClaims,
    dontWords: voice?.dontWords ?? [],
    sourceText: [brief.topic, brief.notes, brief.audience, brief.keywords.join(" "), brief.canonicalUrl ?? ""].join("\n"),
  };
}

/**
 * Wraps one Generate/Rewrite press: creates the Generation record, tags every provider
 * call with it (for cost), and records the outcome, so a reload can show what happened.
 */
async function tracked<T extends Record<string, unknown>>(
  ctx: WorkspaceContext,
  kind: GenerationKind,
  draftId: string | null,
  ai: BoundAi,
  tag: { generationId: string | null },
  input: Record<string, unknown>,
  run: (generationId: string) => Promise<T>,
) {
  const generationId = await startGeneration({
    workspaceId: ctx.workspace.id,
    actorId: ctx.user.id,
    draftId,
    kind,
    connectionId: ai.connection.id,
    provider: ai.connection.provider,
    model: ai.model,
    input,
  });
  tag.generationId = generationId;
  try {
    const output = await run(generationId);
    const g = await finishGeneration(ctx.workspace.id, generationId, { output });
    return { generationId, totals: g.totals, output };
  } catch (err) {
    const mapped = aiFailure(err);
    const message = mapped instanceof Error ? mapped.message : "Failed";
    const details = mapped instanceof AppError ? (mapped.details as { kind?: string; detail?: string } | undefined) : undefined;
    await finishGeneration(ctx.workspace.id, generationId, { error: { kind: details?.kind ?? "internal", message, ...(details?.detail ? { detail: details.detail } : {}) } }).catch(() => {});
    throw mapped;
  }
}

async function altTextFor(ctx: WorkspaceContext, vision: BoundAi, assetId: string, language: string, topic: string, signal: AbortSignal) {
  const asset = await getMediaAssetForRead(ctx.workspace.id, assetId);
  if (asset.kind !== "image") throw invalid("Alt text is written for images only.");
  const image = await imageForVision(await getStorage().get(asset.storageKey));
  const templates = await templateSource(ctx.workspace.id);
  return generateAltText({ ai: vision.client, templates, image, language, topic, signal });
}

// ---------- whole package ----------
export async function runGenerate(ctx: WorkspaceContext, body: z.output<typeof GenerateBody>, signal: AbortSignal): Promise<GenerateResult> {
  const ws = ctx.workspace.id;
  const tag = { generationId: null as string | null };
  const writer = await aiFor(ctx, "copywriting", { override: body.override, tag });
  const { brief, platforms } = body;
  const extraLanguages = [...new Set(body.extraLanguages)].filter((l) => l !== brief.language);
  const hasMedia = body.images.length > 0;

  const { generationId, totals, output } = await tracked(
    ctx,
    "package",
    body.draftId,
    writer,
    tag,
    { brief, platforms, extraLanguages, images: body.images.length },
    async () => {
      const [templates, settings, voice] = await Promise.all([templateSource(ws), getAiSettings(ws), loadVoice(ws, brief.brandVoiceId)]);
      const pctx: PromptContext = { brief, brandVoice: voice, allowedUrls: allowedUrlsFrom(brief), bannedClaims: settings.bannedClaims };
      const notices: string[] = [];

      // Alt text runs alongside the main package; a failure there never loses the package.
      const altJob = (async () => {
        if (!hasMedia) return [] as ProposedChange[];
        if (!(await hasTaskModel(ws, "vision"))) {
          notices.push("Alt text wasn't written: no model is chosen for “Alt text from images” in Settings → AI.");
          return [];
        }
        const vision = await aiFor(ctx, "vision", { tag });
        const results = await Promise.all(
          body.images.map((img) => optional("alt text", () => altTextFor(ctx, vision, img.assetId, brief.language, brief.topic, signal)).then((r) => ({ img, r }))),
        );
        const out: ProposedChange[] = [];
        for (const { img, r } of results) {
          if (!r.ok) {
            notices.push(`Alt text for one image failed: ${r.message}`);
            continue;
          }
          out.push({ pointer: `/media/${img.mediaId}/altText`, value: r.value.altText, source: "ai" });
          out.push({ pointer: `/media/${img.mediaId}/decorative`, value: r.value.decorative, source: "ai" });
        }
        return out;
      })().catch((err: unknown) => {
        notices.push(`Alt text wasn't written: ${err instanceof Error ? err.message : "unknown error"}`);
        return [] as ProposedChange[];
      });

      const pkg = await generatePackage({ ai: writer.client, templates, ctx: pctx, platforms, hasMedia, signal });
      const changes = packageChanges(pkg.output, platforms, voice);

      // Other languages are written from the primary text, natively rather than word for word.
      const localized = await Promise.all(
        extraLanguages.map((language) =>
          optional(`localize ${language}`, () => localizePackage({ ai: writer.client, templates, ctx: pctx, language, platforms, hasMedia, source: pkg.output, signal })).then((r) => ({ language, r })),
        ),
      );
      for (const { language, r } of localized) {
        if (r.ok) changes.push(...r.value.changes);
        else notices.push(`The ${language} version failed: ${r.message}`);
      }
      changes.push(...(await altJob));

      const findings = checkChanges(changes, guardrails(brief, voice, settings.bannedClaims));
      let moderation: ModerationFinding[] = [];
      if (settings.moderation) {
        const m = await optional("moderation", () => moderate({ ai: writer.client, templates, bannedClaims: settings.bannedClaims, changes, signal }));
        if (m.ok) moderation = m.value.findings;
        else notices.push(`The safety check didn't run: ${m.message} Review the text yourself before publishing.`);
      }
      return { changes, findings, moderation, notices };
    },
  );
  return { generationId, model: writer.model, totals, ...output };
}

// ---------- one field ----------
export async function runRewrite(ctx: WorkspaceContext, body: z.output<typeof RewriteBody>, signal: AbortSignal) {
  const ws = ctx.workspace.id;
  const tag = { generationId: null as string | null };
  const writer = await aiFor(ctx, "copywriting", { override: body.override, tag });
  const { generationId, totals, output } = await tracked(
    ctx,
    "field",
    body.draftId,
    writer,
    tag,
    { pointer: body.pointer, preset: body.preset ?? null, instruction: body.instruction },
    async () => {
      const [templates, settings, voice] = await Promise.all([templateSource(ws), getAiSettings(ws), loadVoice(ws, body.brief.brandVoiceId)]);
      const pctx: PromptContext = { brief: body.brief, brandVoice: voice, allowedUrls: allowedUrlsFrom(body.brief), bannedClaims: settings.bannedClaims };
      const r = await rewriteField({ ai: writer.client, templates, ctx: pctx, pointer: body.pointer, current: body.current, preset: body.preset, instruction: body.instruction, context: body.context, hasMedia: body.hasMedia, signal });
      const findings = checkChanges([{ pointer: body.pointer, value: r.value }], guardrails(body.brief, voice, settings.bannedClaims));
      return { value: r.value, findings };
    },
  );
  return { generationId, model: writer.model, totals, ...output };
}

// ---------- alt text for one image ----------
export async function runAltText(ctx: WorkspaceContext, body: z.output<typeof AltTextBody>, signal: AbortSignal) {
  const tag = { generationId: null as string | null };
  const vision = await aiFor(ctx, "vision", { override: body.override, tag });
  const { generationId, totals, output } = await tracked(ctx, "alt_text", body.draftId, vision, tag, { assetId: body.assetId, language: body.language }, async () => {
    const r = await altTextFor(ctx, vision, body.assetId, body.language, body.topic, signal);
    return { altText: r.altText, decorative: r.decorative };
  });
  return { generationId, model: vision.model, totals, ...output };
}

// ---------- image ----------
export async function runImage(ctx: WorkspaceContext, body: z.output<typeof ImageBody>, signal: AbortSignal) {
  const tag = { generationId: null as string | null };
  const painter = await aiFor(ctx, "image", { override: body.override, tag });
  const { generationId, totals, output } = await tracked(ctx, "image", body.draftId, painter, tag, { prompt: body.prompt, size: body.size }, async () => {
    const r = await painter.client.generateImage({ prompt: body.prompt, size: body.size, signal });
    const info = await inspectImage(r.image);
    const storageKey = newStorageKey(ctx.workspace.id, info.ext);
    await getStorage().put(storageKey, r.image);
    const asset: MediaAssetDTO = await createMediaAsset({
      workspaceId: ctx.workspace.id,
      createdBy: ctx.user.id,
      kind: "image",
      storageKey,
      mimeType: info.mimeType,
      sizeBytes: r.image.length,
      width: info.width,
      height: info.height,
      sha256: info.sha256,
      originalName: "",
      source: "ai",
    });
    return { asset, revisedPrompt: r.revisedPrompt ?? null };
  });
  return { generationId, model: painter.model, totals, ...output };
}
