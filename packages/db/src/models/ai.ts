import mongoose, { Schema, type Model, type Types } from "mongoose";
import { AI_CAPABILITIES, AI_PROVIDERS, PLATFORMS, STRUCTURED_MODES, type AiCapability, type AiProviderId, type PlatformId, type StructuredMode } from "@posthub/core";

const define = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);

const stripSecret = (field: string) => ({ transform: (_doc: unknown, ret: Record<string, unknown>) => (delete ret[field], ret) });

// ---------- AiConnection ----------
export interface IAiModel {
  id: string;
  capabilities: AiCapability[];
  inputPricePerM: number | null;
  outputPricePerM: number | null;
}
export interface IAiConnection {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  provider: AiProviderId;
  baseUrl: string | null;
  /** AES-256-GCM, AAD "ai-connection:<id>". Never selected by default, never serialized. */
  encryptedKey?: string | null;
  models: IAiModel[];
  structuredMode: StructuredMode;
  timeoutSec: number;
  lastTest: { at: Date; ok: boolean; message: string } | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const AiConnectionSchema = new Schema<IAiConnection>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    name: { type: String, required: true, trim: true },
    provider: { type: String, enum: AI_PROVIDERS, required: true },
    baseUrl: { type: String, default: null },
    encryptedKey: { type: String, default: null, select: false },
    models: [
      {
        _id: false,
        id: { type: String, required: true },
        capabilities: [{ type: String, enum: AI_CAPABILITIES }],
        inputPricePerM: { type: Number, default: null },
        outputPricePerM: { type: Number, default: null },
      },
    ],
    structuredMode: { type: String, enum: STRUCTURED_MODES, default: "json_schema" },
    timeoutSec: { type: Number, default: 300 },
    lastTest: { type: Schema.Types.Mixed, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true, toJSON: stripSecret("encryptedKey"), toObject: stripSecret("encryptedKey") },
);
AiConnectionSchema.index({ workspaceId: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
export const AiConnection = define("AiConnection", AiConnectionSchema);

// ---------- PromptTemplate (append-only versions) ----------
export interface IPromptTemplate {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  key: string;
  version: number; // 1, 2, 3…; version 0 is the built-in default and is never stored
  body: string;
  note: string;
  createdBy: Types.ObjectId;
  createdAt: Date;
}
const PromptTemplateSchema = new Schema<IPromptTemplate>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    key: { type: String, required: true },
    version: { type: Number, required: true },
    body: { type: String, required: true },
    note: { type: String, default: "" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
PromptTemplateSchema.index({ workspaceId: 1, key: 1, version: -1 }, { unique: true });
export const PromptTemplate = define("PromptTemplate", PromptTemplateSchema);

// ---------- BrandVoice ----------
export interface IBrandVoice {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  description: string;
  doWords: string[];
  dontWords: string[];
  examples: string[];
  alwaysHashtags: string[];
  bannedHashtags: string[];
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const BrandVoiceSchema = new Schema<IBrandVoice>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    doWords: [String],
    dontWords: [String],
    examples: [String],
    alwaysHashtags: [String],
    bannedHashtags: [String],
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);
BrandVoiceSchema.index({ workspaceId: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
export const BrandVoice = define("BrandVoice", BrandVoiceSchema);

// ---------- ContentDraft (the Content Package being written) ----------
export interface IContentDraft {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  title: string; // denormalized for lists
  package: Record<string, unknown>;
  brief: { notes: string; keywords: string[]; extraLanguages: string[] };
  platforms: PlatformId[];
  issues: Array<{ path: string; message: string }>;
  valid: boolean;
  version: number;
  /** Last generation the editor received (applied or dismissed); later ones are offered for recovery. */
  seenGenerationId: string | null;
  /** Set once the draft is scheduled: it then lives on as that post and leaves the Drafts list. */
  postId: Types.ObjectId | null;
  /** "Retry with edits": the post and accounts this draft is a second try for. */
  retryOf: { postId: Types.ObjectId; accountIds: Types.ObjectId[] } | null;
  /** Why an approver sent it back. Shown in the composer until it's scheduled again. */
  returnedNote: { note: string; by: Types.ObjectId; at: Date } | null;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const ContentDraftSchema = new Schema<IContentDraft>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    title: { type: String, default: "" },
    package: { type: Schema.Types.Mixed, required: true },
    brief: {
      notes: { type: String, default: "" },
      keywords: { type: [String], default: [] },
      extraLanguages: { type: [String], default: [] },
    },
    platforms: [{ type: String, enum: PLATFORMS }],
    issues: [{ _id: false, path: String, message: String }],
    valid: { type: Boolean, default: false },
    version: { type: Number, default: 0 },
    seenGenerationId: { type: String, default: null },
    postId: { type: Schema.Types.ObjectId, ref: "Post", default: null },
    retryOf: {
      type: new Schema({ postId: { type: Schema.Types.ObjectId, ref: "Post" }, accountIds: [{ type: Schema.Types.ObjectId, ref: "Account" }] }, { _id: false }),
      default: null,
    },
    returnedNote: {
      type: new Schema({ note: String, by: { type: Schema.Types.ObjectId, ref: "User" }, at: Date }, { _id: false }),
      default: null,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true, minimize: false },
);
ContentDraftSchema.index({ workspaceId: 1, updatedAt: -1 });
export const ContentDraft = define("ContentDraft", ContentDraftSchema);

// ---------- Generation (one press of a Generate/Rewrite button) ----------
export const GENERATION_KINDS = ["package", "field", "alt_text", "image"] as const;
export type GenerationKind = (typeof GENERATION_KINDS)[number];
export interface IGeneration {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  draftId: Types.ObjectId | null;
  kind: GenerationKind;
  status: "running" | "succeeded" | "failed";
  connectionId: Types.ObjectId | null;
  provider: string;
  model: string;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  error: { kind: string; message: string; detail?: string } | null;
  totals: { calls: number; inputTokens: number; outputTokens: number; costUsd: number | null };
  createdBy: Types.ObjectId;
  createdAt: Date;
  finishedAt: Date | null;
}
const GenerationSchema = new Schema<IGeneration>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    draftId: { type: Schema.Types.ObjectId, ref: "ContentDraft", default: null },
    kind: { type: String, enum: GENERATION_KINDS, required: true },
    status: { type: String, enum: ["running", "succeeded", "failed"], default: "running" },
    connectionId: { type: Schema.Types.ObjectId, ref: "AiConnection", default: null },
    provider: { type: String, default: "" },
    model: { type: String, default: "" },
    input: { type: Schema.Types.Mixed, default: {} },
    output: { type: Schema.Types.Mixed, default: null },
    error: { type: Schema.Types.Mixed, default: null },
    totals: {
      calls: { type: Number, default: 0 },
      inputTokens: { type: Number, default: 0 },
      outputTokens: { type: Number, default: 0 },
      costUsd: { type: Number, default: null },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
GenerationSchema.index({ workspaceId: 1, draftId: 1, createdAt: -1 });
export const Generation = define("Generation", GenerationSchema);

// ---------- UsageLog (one provider call) ----------
export interface IUsageLog {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  generationId: Types.ObjectId | null;
  userId: Types.ObjectId | null;
  connectionId: Types.ObjectId | null;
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
  createdAt: Date;
}
const UsageLogSchema = new Schema<IUsageLog>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    generationId: { type: Schema.Types.ObjectId, ref: "Generation", default: null },
    userId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    connectionId: { type: Schema.Types.ObjectId, ref: "AiConnection", default: null },
    task: { type: String, required: true },
    operation: { type: String, required: true },
    provider: { type: String, required: true },
    model: { type: String, required: true },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    costUsd: { type: Number, default: null },
    ms: { type: Number, default: 0 },
    ok: { type: Boolean, required: true },
    errorKind: { type: String, default: null },
    attempt: { type: Number, default: 1 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
UsageLogSchema.index({ workspaceId: 1, createdAt: -1 });
export const UsageLog = define("UsageLog", UsageLogSchema);

// ---------- MediaAsset ----------
// The stored original plus per-platform copies ("variants"). The DB is the source of truth for
// processing state; the media queue only triggers work, and a sweeper re-queues anything stuck.
export const MEDIA_STATUSES = ["processing", "ready", "failed"] as const;
export const VARIANT_STATUSES = ["pending", "processing", "ready", "failed"] as const;

export interface IMediaVariant {
  /** e.g. "instagram.image@0.8000"; see variantKey() in @posthub/core. */
  key: string;
  status: (typeof VARIANT_STATUSES)[number];
  /** Same as the asset's storageKey when the original already fits (no copy made). */
  storageKey: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  notes: string[];
  error: string | null;
  attempts: number;
  updatedAt: Date;
}

export interface IVideoFacts {
  videoCodec: string;
  audioCodec: string | null;
  fps: number;
  container: string;
  bitrateKbps: number;
}

export interface IMediaAsset {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  kind: "image" | "video" | "caption";
  status: (typeof MEDIA_STATUSES)[number];
  error: string | null;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  /** 0 until a video has been probed. */
  width: number;
  height: number;
  durationSec: number | null;
  video: IVideoFacts | null;
  posterKey: string | null;
  /** Caption files: the format and what the parser found. */
  caption: { format: "srt" | "vtt"; cues: number; endSec: number } | null;
  metadataStripped: boolean;
  sha256: string;
  originalName: string;
  source: "upload" | "ai";
  variants: IMediaVariant[];
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const MediaVariantSchema = new Schema<IMediaVariant>(
  {
    key: { type: String, required: true },
    status: { type: String, enum: VARIANT_STATUSES, required: true },
    storageKey: { type: String, default: null },
    mimeType: { type: String, default: null },
    sizeBytes: { type: Number, default: null },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    notes: { type: [String], default: [] },
    error: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    updatedAt: { type: Date, default: () => new Date() },
  },
  { _id: false },
);
const MediaAssetSchema = new Schema<IMediaAsset>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    kind: { type: String, enum: ["image", "video", "caption"], required: true },
    status: { type: String, enum: MEDIA_STATUSES, default: "ready" },
    error: { type: String, default: null },
    storageKey: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    durationSec: { type: Number, default: null },
    video: { type: Schema.Types.Mixed, default: null },
    posterKey: { type: String, default: null },
    caption: { type: Schema.Types.Mixed, default: null },
    metadataStripped: { type: Boolean, default: false },
    sha256: { type: String, required: true },
    originalName: { type: String, default: "" },
    source: { type: String, enum: ["upload", "ai"], default: "upload" },
    variants: { type: [MediaVariantSchema], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);
MediaAssetSchema.index({ workspaceId: 1, createdAt: -1 });
// The sweeper looks for work that was queued but never finished.
MediaAssetSchema.index({ status: 1, updatedAt: 1 });
MediaAssetSchema.index({ "variants.status": 1, "variants.updatedAt": 1 });
export const MediaAsset = define("MediaAsset", MediaAssetSchema);
