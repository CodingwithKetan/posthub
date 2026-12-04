import { z } from "zod";
import { PLATFORMS } from "./platforms";
import { HttpUrl, LanguageTag, ObjectId } from "./primitives";

// ---------- providers & tasks ----------
export const AI_PROVIDERS = ["anthropic", "openai", "gemini", "openai_compatible"] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];

export const AI_PROVIDER_INFO: Record<AiProviderId, { name: string; needsKey: boolean; needsBaseUrl: boolean; hint: string }> = {
  anthropic: { name: "Anthropic (Claude)", needsKey: true, needsBaseUrl: false, hint: "Key from console.anthropic.com → API keys." },
  openai: { name: "OpenAI", needsKey: true, needsBaseUrl: false, hint: "Key from platform.openai.com → API keys." },
  gemini: { name: "Google Gemini", needsKey: true, needsBaseUrl: false, hint: "Key from aistudio.google.com → Get API key." },
  openai_compatible: {
    name: "OpenAI-compatible / local",
    needsKey: false,
    needsBaseUrl: true,
    hint: "Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, Groq… Point it at the server's /v1 URL. From Docker, reach your computer at host.docker.internal.",
  },
};

/** Task types a default model is chosen for (spec: copywriting / vision-alt-text / image-gen / transcription). */
export const AI_TASKS = ["copywriting", "vision", "image", "transcription"] as const;
export type AiTask = (typeof AI_TASKS)[number];
export const AI_TASK_INFO: Record<AiTask, { name: string; description: string; capability: AiCapability }> = {
  copywriting: { name: "Writing", description: "Drafts the content package, platform versions, translations and single-field rewrites.", capability: "text" },
  vision: { name: "Alt text from images", description: "Looks at each image and writes its alt text. Images are sent to this provider.", capability: "vision" },
  image: { name: "Image generation", description: "Creates images from a prompt in the composer.", capability: "image" },
  transcription: { name: "Transcription", description: "Turns video audio into a transcript for captions and descriptions.", capability: "transcription" },
};

export const AI_CAPABILITIES = ["text", "vision", "image", "transcription"] as const;
export type AiCapability = (typeof AI_CAPABILITIES)[number];

export const EFFORTS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];

/** How an OpenAI-compatible server is asked for JSON. Servers differ; the schema is always validated afterwards. */
export const STRUCTURED_MODES = ["json_schema", "json_object", "prompt"] as const;
export type StructuredMode = (typeof STRUCTURED_MODES)[number];

// ---------- connections ----------
const ModelId = z.string().trim().min(1).max(200).regex(/^[\w.:/@+-]+$/, "Letters, digits and . : / @ + - _ only");
const Price = z.number().min(0).max(10_000).nullable();

export const AiModelConfig = z.object({
  id: ModelId,
  capabilities: z.array(z.enum(AI_CAPABILITIES)).min(1).max(4),
  /** USD per 1M tokens; null = unknown, cost shown as "—". */
  inputPricePerM: Price.default(null),
  outputPricePerM: Price.default(null),
});
export type AiModelConfig = z.infer<typeof AiModelConfig>;

export const AiConnectionInput = z
  .object({
    name: z.string().trim().min(1, "Name this connection").max(60),
    provider: z.enum(AI_PROVIDERS),
    /** Write-only. Omit or send "" on update to keep the stored key; send null to remove it. */
    apiKey: z.string().trim().max(500).nullable().optional(),
    baseUrl: HttpUrl.nullable().default(null),
    models: z.array(AiModelConfig).min(1, "Add at least one model").max(30),
    structuredMode: z.enum(STRUCTURED_MODES).default("json_schema"),
    timeoutSec: z.int().min(10).max(1800).default(300),
  })
  .superRefine((c, ctx) => {
    if (AI_PROVIDER_INFO[c.provider].needsBaseUrl && !c.baseUrl) {
      ctx.addIssue({ code: "custom", path: ["baseUrl"], message: "Enter the server URL, e.g. http://localhost:11434/v1" });
    }
    const ids = new Set<string>();
    c.models.forEach((m, i) => {
      if (ids.has(m.id)) ctx.addIssue({ code: "custom", path: ["models", i, "id"], message: "Listed twice" });
      ids.add(m.id);
    });
  });
export type AiConnectionInput = z.infer<typeof AiConnectionInput>;

/** For testing a connection before saving it. */
export const AiConnectionProbeInput = z.object({
  connectionId: ObjectId.optional(),
  provider: z.enum(AI_PROVIDERS),
  apiKey: z.string().trim().max(500).nullable().optional(),
  baseUrl: HttpUrl.nullable().default(null),
  structuredMode: z.enum(STRUCTURED_MODES).default("json_schema"),
  /** When set, also asks this model for a tiny JSON reply, to prove structured output works. */
  model: ModelId.optional(),
});

const TaskChoice = z.object({ connectionId: ObjectId, model: ModelId, effort: z.enum(EFFORTS).optional() }).nullable();

export const AiSettingsInput = z
  .object({
    tasks: z.object(Object.fromEntries(AI_TASKS.map((t) => [t, TaskChoice])) as Record<AiTask, typeof TaskChoice>).partial(),
    /** Ask the writing model to check its own output against content policies. */
    moderation: z.boolean(),
    /** Phrases the AI must never use; matching output is flagged. One per line in the UI. */
    bannedClaims: z.array(z.string().trim().min(2).max(200)).max(200),
  })
  .partial();
export type AiSettingsInput = z.infer<typeof AiSettingsInput>;

/** Per-generation override of the workspace default. */
export const AiOverride = z.object({ connectionId: ObjectId, model: ModelId }).optional();

// ---------- brand voice ----------
const WordList = z.array(z.string().trim().min(1).max(80)).max(100);
export const BrandVoiceInput = z.object({
  name: z.string().trim().min(1, "Name this voice").max(80),
  description: z.string().trim().max(2_000).default(""),
  doWords: WordList.default([]),
  dontWords: WordList.default([]),
  examples: z.array(z.string().trim().min(1).max(3_000)).max(5).default([]),
  alwaysHashtags: z.array(z.string().trim().min(1).max(100)).max(10).default([]),
  bannedHashtags: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
});
export type BrandVoiceInput = z.infer<typeof BrandVoiceInput>;

// ---------- prompt templates ----------
export const PromptTemplateInput = z.object({
  body: z.string().min(1, "The template can't be empty").max(20_000),
  note: z.string().trim().max(200).default(""),
});

// ---------- generation ----------
export const Brief = z.object({
  topic: z.string().trim().min(3, "Describe what the post is about").max(300),
  language: LanguageTag,
  tone: z.string().trim().max(60).default(""),
  audience: z.string().trim().max(200).default(""),
  brandVoiceId: ObjectId.nullable().default(null),
  canonicalUrl: HttpUrl.nullable().default(null),
  keywords: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  /** Facts, offers, links and dates the AI may use. The only source of URLs it may include. */
  notes: z.string().trim().max(5_000).default(""),
});
export type Brief = z.infer<typeof Brief>;

export const GenerateInput = z.object({
  brief: Brief,
  platforms: z.array(z.enum(PLATFORMS)).max(PLATFORMS.length).default([]),
  /** Additional languages written natively (not translated) alongside the primary one. */
  extraLanguages: z.array(LanguageTag).max(5).default([]),
  images: z.array(z.object({ mediaId: z.uuid(), assetId: ObjectId })).max(20).default([]),
  override: AiOverride,
});
export type GenerateInput = z.infer<typeof GenerateInput>;

export const REGENERATE_PRESETS = ["shorter", "longer", "more_formal", "more_casual", "more_hashtags", "fewer_hashtags", "rephrase"] as const;
export type RegeneratePreset = (typeof REGENERATE_PRESETS)[number];

export const RegenerateFieldInput = z.object({
  brief: Brief,
  /** JSON Pointer into the package, e.g. /text/title or /platformOverrides/instagram/caption. */
  pointer: z.string().regex(/^(\/[\w.-]+)+$/),
  current: z.union([z.string().max(100_000), z.array(z.string().max(500)).max(100)]),
  preset: z.enum(REGENERATE_PRESETS).optional(),
  instruction: z.string().trim().max(500).default(""),
  /** Other text from the package, for context only. */
  context: z.string().max(20_000).default(""),
  override: AiOverride,
});
export type RegenerateFieldInput = z.infer<typeof RegenerateFieldInput>;

export const AltTextInput = z.object({
  assetId: ObjectId,
  language: LanguageTag,
  topic: z.string().trim().max(300).default(""),
  override: AiOverride,
});

export const ImageGenerateInput = z.object({
  prompt: z.string().trim().min(5).max(2_000),
  size: z.enum(["1024x1024", "1024x1536", "1536x1024"]).default("1024x1024"),
  override: AiOverride,
});

// ---------- drafts ----------
/**
 * Drafts may be saved while invalid (half-written posts are normal). The server stores the
 * package as sent, plus the issues ContentPackageSchema reports, after a size and shape check.
 */
export const DraftSaveInput = z.object({
  package: z.record(z.string(), z.unknown()).refine((p) => JSON.stringify(p).length <= 1_500_000, "Draft is too large"),
  platforms: z.array(z.enum(PLATFORMS)).max(PLATFORMS.length).default([]),
  /** Optimistic concurrency: the version the editor loaded. */
  version: z.int().min(0),
  brief: z
    .object({
      notes: z.string().max(5_000).default(""),
      keywords: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
      extraLanguages: z.array(LanguageTag).max(5).default([]),
    })
    .optional(),
  seenGenerationId: ObjectId.optional(),
});
