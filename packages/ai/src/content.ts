import { z } from "zod";
import {
  ALT_TEXT_PREFERRED,
  PLATFORM_FIELDS,
  PLATFORM_INFO,
  PLATFORM_RULES,
  cleanHashtags,
  fieldSpec,
  measure,
  type Brief,
  type CountMode,
  type FieldSpec,
  type PlatformId,
  type ProposedChange,
  type RegeneratePreset,
} from "@posthub/core";
import type { AiClient } from "./client";
import { renderTemplate, type TemplateKey } from "./prompts";
import type { ImageInput, Usage } from "./types";

/** Current template body per key, after workspace edits. */
export type TemplateSource = (key: TemplateKey) => string;

export type BrandVoiceForPrompt = {
  name: string;
  description: string;
  doWords: string[];
  dontWords: string[];
  examples: string[];
  alwaysHashtags: string[];
  bannedHashtags: string[];
};

// ---------- schema helpers ----------
const unit = (mode: CountMode) => (mode === "utf8Bytes" ? "bytes (UTF-8)" : "characters");

function limited(max: number, mode: CountMode, description: string) {
  return z
    .string()
    .superRefine((s, ctx) => {
      const n = measure(s, mode);
      if (n > max) ctx.addIssue({ code: "custom", message: `${n} ${unit(mode)}, limit is ${max}. Shorten it.` });
    })
    .describe(`${description} (max ${max} ${unit(mode)})`.trim());
}

function schemaFor(spec: FieldSpec, description = spec.label) {
  if (spec.kind === "list") {
    return z
      .array(limited(spec.itemMax ?? spec.max, spec.mode, ""))
      .max(spec.maxItems ?? 30)
      .describe(`${description}${spec.hint ? `. ${spec.hint}` : ""}`);
  }
  if (spec.kind === "markdown" && spec.max >= 100_000) return z.string().describe(`${description}, Markdown`);
  return limited(spec.max, spec.mode, `${description}${spec.hint ? `. ${spec.hint}` : ""}`);
}

const spec = (pointer: string, hasMedia = false) => {
  const s = fieldSpec(pointer, { hasMedia });
  if (!s) throw new Error(`No field spec for ${pointer}`);
  return s;
};

function platformVariantSchema(p: PlatformId, hasMedia: boolean) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of PLATFORM_FIELDS[p]) {
    let s: z.ZodType = schemaFor(spec(`/platformOverrides/${p}/${f}`, hasMedia));
    if (p === "youtube" && f === "tags") {
      s = (s as z.ZodArray<z.ZodString>).refine((tags) => tags.join(",").length <= 500, "All tags together must be 500 characters or fewer");
    }
    shape[f] = s;
  }
  return z.object(shape);
}

function variantsSchema(platforms: PlatformId[], hasMedia: boolean) {
  return z.object(Object.fromEntries(platforms.map((p) => [p, platformVariantSchema(p, hasMedia)])));
}

/** lowercase-words-with-hyphens, ASCII only (accents dropped), at most 80 characters, cut at a word. */
export function toSlug(s: string): string {
  const base = s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (base.length <= 80) return base;
  const cut = base.slice(0, 81);
  return (cut.includes("-") ? cut.slice(0, cut.lastIndexOf("-")) : cut.slice(0, 80)).replace(/-+$/, "");
}

export function packageOutputSchema(platforms: PlatformId[], hasMedia: boolean) {
  return z.object({
    text: z.object({
      title: schemaFor(spec("/text/title"), "Headline"),
      subtitle: schemaFor(spec("/text/subtitle"), "Subtitle that adds to the headline"),
      shortSummary: schemaFor(spec("/text/shortSummary"), "One-sentence summary"),
      body: z.string().describe("The full long-form version, Markdown"),
      callToAction: schemaFor(spec("/text/callToAction"), "What the reader should do next"),
    }),
    seo: z.object({
      metaDescription: schemaFor(spec("/seo/metaDescription"), "Search result description"),
      // Not validated strictly: a malformed slug is normalized below instead of failing the package.
      slug: z.string().max(200).describe("URL slug from the title, lowercase-words-with-hyphens"),
      primaryKeyword: schemaFor(spec("/seo/primaryKeyword"), "The main search phrase"),
      keywords: z.array(limited(80, "graphemes", "")).max(10).describe("Related search phrases"),
    }),
    taxonomy: z.object({
      tags: z.array(limited(50, "graphemes", "")).max(15).describe("Generic topic tags, plain words"),
      hashtags: z.array(z.string()).max(15).describe("General hashtags, without #, CamelCase"),
      category: schemaFor(spec("/taxonomy/category"), "One broad category"),
      topics: z.array(limited(80, "graphemes", "")).max(5).describe("Main topics covered"),
    }),
    variants: variantsSchema(platforms, hasMedia).describe("One version per platform, written for that platform"),
  });
}
export type PackageOutput = z.output<ReturnType<typeof packageOutputSchema>>;

function localizationSchema(platforms: PlatformId[], hasMedia: boolean) {
  return z.object({
    text: packageOutputSchema([], false).shape.text,
    seo: z.object({
      metaDescription: schemaFor(spec("/seo/metaDescription")),
      primaryKeyword: schemaFor(spec("/seo/primaryKeyword")),
      keywords: z.array(limited(80, "graphemes", "")).max(10),
    }),
    hashtags: z.array(z.string()).max(15).describe("Hashtags this audience uses, without #"),
    variants: variantsSchema(platforms, hasMedia),
  });
}

export const AltTextOutput = z.object({
  altText: limited(1000, "graphemes", `Alt text, ideally under ${ALT_TEXT_PREFERRED} characters`),
  decorative: z.boolean().describe("True only for purely decorative images"),
});

const MODERATION_CATEGORIES = ["hate_harassment", "sexual", "violence_self_harm", "illegal_dangerous", "health_legal_financial_promise", "invented_claim", "personal_data", "banned_phrase", "other"] as const;
export const ModerationOutput = z.object({
  findings: z
    .array(
      z.object({
        field: z.string().describe("The field id exactly as given"),
        category: z.enum(MODERATION_CATEGORIES),
        severity: z.enum(["warn", "block"]),
        reason: z.string().describe("One short sentence for the person reviewing"),
      }),
    )
    .max(50),
});
export type ModerationFinding = { pointer: string; category: (typeof MODERATION_CATEGORIES)[number]; severity: "warn" | "block"; reason: string };

// ---------- prompt variables ----------
export function brandVoiceText(v: BrandVoiceForPrompt | null): string {
  if (!v) return "";
  return [
    `${v.name}${v.description ? `: ${v.description}` : ""}`,
    v.doWords.length ? `Words and phrases we use: ${v.doWords.join(", ")}` : "",
    v.dontWords.length ? `Never use: ${v.dontWords.join(", ")}` : "",
    ...v.examples.map((e, i) => `Example post ${i + 1}:\n"""\n${e}\n"""`),
  ]
    .filter(Boolean)
    .join("\n");
}

export type PromptContext = { brief: Brief; brandVoice: BrandVoiceForPrompt | null; allowedUrls: string[]; bannedClaims: string[] };

function briefVars(c: PromptContext): Record<string, string> {
  return {
    topic: c.brief.topic,
    tone: c.brief.tone,
    audience: c.brief.audience,
    language: languageName(c.brief.language),
    brandVoice: brandVoiceText(c.brandVoice),
    keywords: c.brief.keywords.join(", "),
    notes: c.brief.notes,
    allowedUrls: c.allowedUrls.join(" "),
    bannedClaims: c.bannedClaims.join("; "),
  };
}

const displayNames = new Intl.DisplayNames(["en"], { type: "language" });
export function languageName(tag: string): string {
  try {
    const name = displayNames.of(tag);
    return name && name !== tag ? `${name} (${tag})` : tag;
  } catch {
    return tag;
  }
}

function platformVars(p: PlatformId, hasMedia: boolean): Record<string, string> {
  const r = PLATFORM_RULES[p];
  const main = hasMedia && r.mainText.withMediaLimit ? r.mainText.withMediaLimit : r.mainText.limit;
  const [lo, hi] = r.hashtags.recommended;
  return {
    platform: PLATFORM_INFO[p].name,
    maxLength: `${main.max.toLocaleString("en")} ${unit(main.mode)}${main.note ? ` (${main.note})` : ""}`,
    style: r.style,
    hashtagRules: r.hashtags.max === 0 ? "none" : `${lo === hi ? lo : `${lo}–${hi}`} recommended, never more than ${r.hashtags.max}; ${r.hashtags.placement}`,
    tagRules: r.tags?.note ?? "none",
    titleMax: r.title ? `${r.title.max} ${unit(r.title.mode)}${r.title.warnAbove ? ` (keep it under ${r.title.warnAbove} so it isn't cut off)` : ""}` : "",
  };
}

// ---------- package ----------
export async function generatePackage(args: {
  ai: AiClient;
  templates: TemplateSource;
  ctx: PromptContext;
  platforms: PlatformId[];
  hasMedia: boolean;
  signal?: AbortSignal;
}): Promise<{ output: PackageOutput; usage: Usage; model: string }> {
  const { ai, templates, ctx, platforms, hasMedia } = args;
  const vars = briefVars(ctx);
  const system = renderTemplate(templates("package"), vars);
  const platformLines = platforms.map((p) => `- ${renderTemplate(templates(`platform.${p}`), { ...vars, ...platformVars(p, hasMedia) })}`);
  const prompt = [
    "Write the content package.",
    platforms.length ? `Platform versions to include under "variants":\n${platformLines.join("\n")}` : 'No platform versions are needed: return an empty "variants" object.',
    hasMedia ? "The post has images or video attached." : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const res = await ai.generateStructured({
    task: "copywriting",
    operation: "package.generate",
    system,
    prompt,
    schema: packageOutputSchema(platforms, hasMedia),
    name: "content_package",
    signal: args.signal,
  });
  return { output: res.data, usage: res.usage, model: res.model };
}

/** Turn the model's package into field-level changes, cleaning hashtags and applying brand lists. */
export function packageChanges(out: PackageOutput, platforms: PlatformId[], voice: BrandVoiceForPrompt | null): ProposedChange[] {
  const banned = voice?.bannedHashtags ?? [];
  const always = voice?.alwaysHashtags ?? [];
  const changes: ProposedChange[] = [];
  const ai = (pointer: string, value: string | string[] | boolean) => changes.push({ pointer, value, source: "ai" });
  for (const [k, v] of Object.entries(out.text)) ai(`/text/${k}`, v);
  for (const [k, v] of Object.entries(out.seo)) ai(`/seo/${k}`, k === "slug" && typeof v === "string" ? toSlug(v) || toSlug(String(out.text.title ?? "")) : v);
  ai("/taxonomy/tags", out.taxonomy.tags);
  ai("/taxonomy/category", out.taxonomy.category);
  ai("/taxonomy/topics", out.taxonomy.topics);
  // Decide on the model's own hashtags; the brand's "always" list is added either way.
  if (cleanHashtags(out.taxonomy.hashtags, { banned }).length) ai("/taxonomy/hashtags", cleanHashtags([...always, ...out.taxonomy.hashtags], { banned, max: 30 }));
  else changes.push({ pointer: "/taxonomy/hashtags", value: cleanHashtags([...always, ...out.taxonomy.tags], { banned, max: 30 }), source: "derived", derivedFrom: "/taxonomy/tags" });
  const variants = out.variants as Record<string, Record<string, string | string[]>>;
  for (const p of platforms) {
    for (const [field, value] of Object.entries(variants[p] ?? {})) {
      const max = PLATFORM_RULES[p].hashtags.max;
      ai(`/platformOverrides/${p}/${field}`, field === "hashtags" && Array.isArray(value) ? cleanHashtags([...always, ...value], { banned, max }) : value);
    }
  }
  ai("/disclosure/aiGenerated", true);
  return changes;
}

// ---------- other languages ----------
export async function localizePackage(args: {
  ai: AiClient;
  templates: TemplateSource;
  ctx: PromptContext;
  language: string;
  platforms: PlatformId[];
  hasMedia: boolean;
  source: PackageOutput;
  signal?: AbortSignal;
}): Promise<{ changes: ProposedChange[]; usage: Usage }> {
  const { ai, ctx, language, platforms, hasMedia, source } = args;
  const system = renderTemplate(args.templates("localize"), { ...briefVars(ctx), language: languageName(language) });
  const res = await ai.generateStructured({
    task: "copywriting",
    operation: "package.localize",
    system,
    prompt: `Source content (${languageName(ctx.brief.language)}), as JSON:\n${JSON.stringify({ text: source.text, seo: source.seo, hashtags: source.taxonomy.hashtags, variants: source.variants })}`,
    schema: localizationSchema(platforms, hasMedia),
    name: "localization",
    signal: args.signal,
  });
  const base = `/localizations/${language}`;
  const changes: ProposedChange[] = [];
  const ai_ = (pointer: string, value: string | string[]) => changes.push({ pointer: `${base}${pointer}`, value, source: "ai" });
  for (const [k, v] of Object.entries(res.data.text)) ai_(`/text/${k}`, v);
  for (const [k, v] of Object.entries(res.data.seo)) ai_(`/seo/${k}`, v);
  ai_("/hashtags", cleanHashtags(res.data.hashtags, { banned: ctx.brandVoice?.bannedHashtags, max: 30 }));
  const variants = res.data.variants as Record<string, Record<string, string | string[]>>;
  for (const p of platforms) {
    for (const [field, value] of Object.entries(variants[p] ?? {})) {
      ai_(`/platformOverrides/${p}/${field}`, field === "hashtags" && Array.isArray(value) ? cleanHashtags(value, { max: PLATFORM_RULES[p].hashtags.max }) : value);
    }
  }
  return { changes, usage: res.usage };
}

// ---------- alt text ----------
export async function generateAltText(args: {
  ai: AiClient;
  templates: TemplateSource;
  image: ImageInput;
  language: string;
  topic: string;
  signal?: AbortSignal;
}): Promise<{ altText: string; decorative: boolean; usage: Usage }> {
  const prompt = renderTemplate(args.templates("alt_text"), { language: languageName(args.language), maxLength: `${ALT_TEXT_PREFERRED} characters`, topic: args.topic });
  const res = await args.ai.generateStructured({
    task: "vision",
    operation: "alt_text",
    prompt,
    images: [args.image],
    schema: AltTextOutput,
    name: "alt_text",
    maxTokens: 1_000,
    signal: args.signal,
  });
  const alt = res.data.altText.trim().replace(/^(an? )?(image|picture|photo(graph)?) of\s+/i, "");
  return { altText: res.data.decorative ? "" : alt.charAt(0).toLocaleUpperCase() + alt.slice(1), decorative: res.data.decorative, usage: res.usage };
}

// ---------- single field ----------
const PRESET_TEXT: Record<RegeneratePreset, string> = {
  shorter: "Make it noticeably shorter. Keep the main point.",
  longer: "Make it a bit longer and more specific, still within the limit.",
  more_formal: "Make the tone more formal.",
  more_casual: "Make the tone more casual and conversational.",
  more_hashtags: "Add more relevant hashtags, within the limit.",
  fewer_hashtags: "Keep only the most relevant hashtags.",
  rephrase: "Say the same thing in a fresh way.",
};

export async function rewriteField(args: {
  ai: AiClient;
  templates: TemplateSource;
  ctx: PromptContext;
  pointer: string;
  current: string | string[];
  preset?: RegeneratePreset;
  instruction: string;
  context: string;
  hasMedia: boolean;
  signal?: AbortSignal;
}): Promise<{ value: string | string[]; usage: Usage }> {
  const s = fieldSpec(args.pointer, { hasMedia: args.hasMedia });
  if (!s) throw new Error(`Unknown field ${args.pointer}`);
  const lang = /^\/localizations\/([^/]+)\//.exec(args.pointer)?.[1];
  const instruction = [args.preset ? PRESET_TEXT[args.preset] : "", args.instruction].filter(Boolean).join(" ") || PRESET_TEXT.rephrase;
  const system = renderTemplate(args.templates("rewrite"), {
    ...briefVars(args.ctx),
    ...(lang ? { language: languageName(lang) } : {}),
    field: s.label,
    maxLength: s.kind === "list" ? `${s.maxItems} items of ${s.itemMax} characters` : `${s.max.toLocaleString("en")} ${unit(s.mode)}`,
    instruction,
  });
  const res = await args.ai.generateStructured({
    task: "copywriting",
    operation: "field.rewrite",
    system,
    prompt: `Current value:\n${JSON.stringify(args.current)}\n\nRest of the package, for context only:\n${args.context || "(none)"}`,
    schema: z.object({ value: schemaFor(s) }),
    name: "field",
    signal: args.signal,
  });
  let value = res.data.value as string | string[];
  if (Array.isArray(value) && /hashtags$/.test(args.pointer)) value = cleanHashtags(value, { banned: args.ctx.brandVoice?.bannedHashtags, max: s.maxItems });
  if (typeof value === "string" && args.pointer.endsWith("/seo/slug")) value = toSlug(value);
  return { value, usage: res.usage };
}

// ---------- safety check ----------
export async function moderate(args: {
  ai: AiClient;
  templates: TemplateSource;
  bannedClaims: string[];
  changes: ProposedChange[];
  signal?: AbortSignal;
}): Promise<{ findings: ModerationFinding[]; usage: Usage }> {
  const fields = args.changes
    .filter((c) => typeof c.value === "string" ? c.value.trim() : Array.isArray(c.value) && c.value.length)
    .map((c) => ({ field: c.pointer, text: Array.isArray(c.value) ? c.value.join(", ") : String(c.value) }));
  if (fields.length === 0) return { findings: [], usage: { inputTokens: 0, outputTokens: 0 } };
  const known = new Set(fields.map((f) => f.field));
  const res = await args.ai.generateStructured({
    task: "moderation",
    operation: "moderation",
    system: renderTemplate(args.templates("moderation"), { bannedClaims: args.bannedClaims.join("; ") }),
    prompt: `Review these fields:\n${JSON.stringify(fields)}`,
    schema: ModerationOutput,
    name: "moderation",
    maxTokens: 4_000,
    signal: args.signal,
  });
  return {
    findings: res.data.findings.filter((f) => known.has(f.field)).map((f) => ({ pointer: f.field, category: f.category, severity: f.severity, reason: f.reason })),
    usage: res.usage,
  };
}
