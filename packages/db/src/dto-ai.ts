import type { AiCapability, AiProviderId, PlatformId, StructuredMode } from "@posthub/core";
import type { IAiConnection, IBrandVoice, IContentDraft, IGeneration, IMediaAsset } from "./models";

/** Allowlisted, like dto.ts. AiConnectionDTO never carries the key, only whether one is stored. */
export type AiConnectionDTO = {
  id: string;
  name: string;
  provider: AiProviderId;
  baseUrl: string | null;
  hasKey: boolean;
  models: Array<{ id: string; capabilities: AiCapability[]; inputPricePerM: number | null; outputPricePerM: number | null }>;
  structuredMode: StructuredMode;
  timeoutSec: number;
  lastTest: { at: string; ok: boolean; message: string } | null;
  updatedAt: string;
};

export function toAiConnectionDTO(c: IAiConnection & { encryptedKey?: string | null }, hasKey: boolean): AiConnectionDTO {
  return {
    id: String(c._id),
    name: c.name,
    provider: c.provider,
    baseUrl: c.baseUrl ?? null,
    hasKey,
    models: (c.models ?? []).map((m) => ({ id: m.id, capabilities: [...m.capabilities], inputPricePerM: m.inputPricePerM ?? null, outputPricePerM: m.outputPricePerM ?? null })),
    structuredMode: c.structuredMode,
    timeoutSec: c.timeoutSec,
    lastTest: c.lastTest ? { at: new Date(c.lastTest.at).toISOString(), ok: !!c.lastTest.ok, message: String(c.lastTest.message ?? "") } : null,
    updatedAt: c.updatedAt.toISOString(),
  };
}

export type BrandVoiceDTO = {
  id: string;
  name: string;
  description: string;
  doWords: string[];
  dontWords: string[];
  examples: string[];
  alwaysHashtags: string[];
  bannedHashtags: string[];
  updatedAt: string;
};
export function toBrandVoiceDTO(v: IBrandVoice): BrandVoiceDTO {
  return {
    id: String(v._id),
    name: v.name,
    description: v.description ?? "",
    doWords: [...(v.doWords ?? [])],
    dontWords: [...(v.dontWords ?? [])],
    examples: [...(v.examples ?? [])],
    alwaysHashtags: [...(v.alwaysHashtags ?? [])],
    bannedHashtags: [...(v.bannedHashtags ?? [])],
    updatedAt: v.updatedAt.toISOString(),
  };
}

export type DraftSummaryDTO = {
  id: string;
  title: string;
  topic: string;
  platforms: PlatformId[];
  valid: boolean;
  issueCount: number;
  updatedAt: string;
  createdAt: string;
  /** Set once scheduled; the composer then sends people to the post. */
  postId: string | null;
  retryOf: { postId: string; accountIds: string[] } | null;
  returnedNote: { note: string; at: string } | null;
};
export type DraftDTO = DraftSummaryDTO & {
  package: Record<string, unknown>;
  brief: { notes: string; keywords: string[]; extraLanguages: string[] };
  issues: Array<{ path: string; message: string }>;
  version: number;
  seenGenerationId: string | null;
};

export function toDraftSummaryDTO(d: IContentDraft): DraftSummaryDTO {
  const core = (d.package?.core ?? {}) as { topic?: string };
  return {
    id: String(d._id),
    title: d.title,
    topic: core.topic ?? "",
    platforms: [...(d.platforms ?? [])],
    valid: d.valid,
    issueCount: d.issues?.length ?? 0,
    updatedAt: d.updatedAt.toISOString(),
    createdAt: d.createdAt.toISOString(),
    postId: d.postId ? String(d.postId) : null,
    retryOf: d.retryOf ? { postId: String(d.retryOf.postId), accountIds: d.retryOf.accountIds.map(String) } : null,
    returnedNote: d.returnedNote ? { note: d.returnedNote.note, at: d.returnedNote.at.toISOString() } : null,
  };
}
export function toDraftDTO(d: IContentDraft): DraftDTO {
  return {
    ...toDraftSummaryDTO(d),
    package: d.package,
    brief: { notes: d.brief?.notes ?? "", keywords: [...(d.brief?.keywords ?? [])], extraLanguages: [...(d.brief?.extraLanguages ?? [])] },
    issues: (d.issues ?? []).map((i) => ({ path: i.path, message: i.message })),
    version: d.version,
    seenGenerationId: d.seenGenerationId ?? null,
  };
}

export type GenerationDTO = {
  id: string;
  kind: IGeneration["kind"];
  status: IGeneration["status"];
  provider: string;
  model: string;
  output: Record<string, unknown> | null;
  error: { kind: string; message: string; detail?: string } | null;
  totals: IGeneration["totals"];
  createdAt: string;
  finishedAt: string | null;
};
export function toGenerationDTO(g: IGeneration): GenerationDTO {
  return {
    id: String(g._id),
    kind: g.kind,
    status: g.status,
    provider: g.provider,
    model: g.model,
    output: g.output ?? null,
    error: g.error ?? null,
    totals: { calls: g.totals.calls, inputTokens: g.totals.inputTokens, outputTokens: g.totals.outputTokens, costUsd: g.totals.costUsd ?? null },
    createdAt: g.createdAt.toISOString(),
    finishedAt: g.finishedAt ? g.finishedAt.toISOString() : null,
  };
}

export type MediaVariantDTO = {
  key: string;
  status: IMediaAsset["variants"][number]["status"];
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  notes: string[];
  error: string | null;
};
export type MediaAssetDTO = {
  id: string;
  kind: "image" | "video" | "caption";
  status: IMediaAsset["status"];
  error: string | null;
  mimeType: string;
  width: number;
  height: number;
  durationSec: number | null;
  sizeBytes: number;
  video: { videoCodec: string; audioCodec: string | null; fps: number; container: string; bitrateKbps: number } | null;
  hasPoster: boolean;
  caption: { format: "srt" | "vtt"; cues: number; endSec: number } | null;
  metadataStripped: boolean;
  originalName: string;
  source: "upload" | "ai";
  variants: MediaVariantDTO[];
  createdAt: string;
};
export function toMediaAssetDTO(m: IMediaAsset): MediaAssetDTO {
  return {
    id: String(m._id),
    kind: m.kind ?? "image",
    status: m.status ?? "ready",
    error: m.error ?? null,
    mimeType: m.mimeType,
    width: m.width,
    height: m.height,
    durationSec: m.durationSec ?? null,
    sizeBytes: m.sizeBytes,
    video: m.video ? { ...m.video } : null,
    hasPoster: !!m.posterKey,
    caption: m.caption ? { ...m.caption } : null,
    metadataStripped: !!m.metadataStripped,
    originalName: m.originalName,
    source: m.source,
    variants: (m.variants ?? []).map((v) => ({ key: v.key, status: v.status, mimeType: v.mimeType ?? null, sizeBytes: v.sizeBytes ?? null, width: v.width ?? null, height: v.height ?? null, notes: [...(v.notes ?? [])], error: v.error ?? null })),
    createdAt: m.createdAt.toISOString(),
  };
}
