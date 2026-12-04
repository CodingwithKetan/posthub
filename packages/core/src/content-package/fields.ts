import { PLATFORM_RULES } from "../platform-rules";
import { PLATFORMS, PLATFORM_INFO, type PlatformId } from "../platforms";
import type { CountMode } from "../text/length";

/**
 * What each editable field is and how long it may be, by JSON Pointer. Used by the composer
 * (labels, counters) and by the AI layer (limits in prompts and output schemas).
 * Package-level limits mirror ContentPackageSchema; platform limits come from PLATFORM_RULES.
 */
export type FieldSpec = {
  label: string;
  kind: "text" | "markdown" | "list";
  max: number;
  mode: CountMode;
  /** For lists. */
  maxItems?: number;
  itemMax?: number;
  hint?: string;
};

const BASE: Record<string, FieldSpec> = {
  "/text/title": { label: "Title", kind: "text", max: 200, mode: "graphemes" },
  "/text/subtitle": { label: "Subtitle", kind: "text", max: 300, mode: "graphemes" },
  "/text/shortSummary": { label: "Short summary", kind: "text", max: 150, mode: "graphemes" },
  "/text/body": { label: "Body", kind: "markdown", max: 100_000, mode: "graphemes" },
  "/text/callToAction": { label: "Call to action", kind: "text", max: 200, mode: "graphemes" },
  "/seo/metaDescription": { label: "Meta description", kind: "text", max: 160, mode: "graphemes" },
  "/seo/slug": { label: "Slug", kind: "text", max: 100, mode: "graphemes", hint: "lowercase-words-with-hyphens" },
  "/seo/primaryKeyword": { label: "Primary keyword", kind: "text", max: 80, mode: "graphemes" },
  "/seo/keywords": { label: "Keywords", kind: "list", max: 80, mode: "graphemes", maxItems: 20, itemMax: 80 },
  "/taxonomy/tags": { label: "Tags", kind: "list", max: 50, mode: "graphemes", maxItems: 50, itemMax: 50 },
  "/taxonomy/hashtags": { label: "Hashtags", kind: "list", max: 100, mode: "graphemes", maxItems: 30, itemMax: 100 },
  "/taxonomy/category": { label: "Category", kind: "text", max: 80, mode: "graphemes" },
  "/taxonomy/topics": { label: "Topics", kind: "list", max: 80, mode: "graphemes", maxItems: 10, itemMax: 80 },
};

function platformField(p: PlatformId, field: string, hasMedia: boolean): FieldSpec | null {
  const r = PLATFORM_RULES[p];
  const name = PLATFORM_INFO[p].name;
  if (p === "whatsapp" && field === "caption") {
    return { label: "WhatsApp message", kind: "text", max: 1_024, mode: "utf16", hint: "Optional. A short message a template variable can use; one paragraph, no line breaks." };
  }
  if (field === r.mainText.field) {
    const limit = hasMedia && r.mainText.withMediaLimit ? r.mainText.withMediaLimit : r.mainText.limit;
    return { label: `${name} ${r.mainText.label.toLowerCase()}`, kind: p === "medium" ? "markdown" : "text", max: limit.max, mode: limit.mode, hint: limit.note };
  }
  if (field === "title" && r.title) return { label: `${name} title`, kind: "text", max: r.title.max, mode: r.title.mode, hint: r.title.note };
  if (field === "subtitle" && p === "medium") return { label: "Medium subtitle", kind: "text", max: 300, mode: "graphemes" };
  if (field === "tags" && r.tags) {
    return { label: `${name} tags`, kind: "list", max: r.tags.maxLength ?? 500, mode: "graphemes", maxItems: r.tags.maxCount, itemMax: r.tags.maxLength ?? 100, hint: r.tags.note };
  }
  if (field === "hashtags") return { label: `${name} hashtags`, kind: "list", max: 100, mode: "graphemes", maxItems: r.hashtags.max, itemMax: 100, hint: `${r.hashtags.recommended[0]}–${r.hashtags.recommended[1]} recommended` };
  return null;
}

export function fieldSpec(pointer: string, opts: { hasMedia?: boolean } = {}): FieldSpec | null {
  const loc = /^\/localizations\/[^/]+(\/.*)$/.exec(pointer);
  if (loc) {
    const inner = loc[1]!;
    return inner === "/hashtags" ? BASE["/taxonomy/hashtags"]! : fieldSpec(inner, opts);
  }
  if (BASE[pointer]) return BASE[pointer];
  const m = /^\/platformOverrides\/([a-z]+)\/([A-Za-z]+)$/.exec(pointer);
  if (m && (PLATFORMS as readonly string[]).includes(m[1]!)) return platformField(m[1] as PlatformId, m[2]!, opts.hasMedia ?? false);
  const alt = /^\/media\/[0-9a-f-]{36}\/altText$/.exec(pointer);
  if (alt) return { label: "Alt text", kind: "text", max: 1000, mode: "graphemes", hint: `Aim for under ${ALT_TEXT_PREFERRED} characters` };
  return null;
}

/** Alt text: ≤125 preferred (screen readers), 1000 hard cap (schema). */
export const ALT_TEXT_PREFERRED = 125;

/** The fields each platform's version has, in display order. */
export const PLATFORM_FIELDS: Record<PlatformId, string[]> = {
  facebook: ["message"],
  instagram: ["caption", "hashtags"],
  telegram: ["text"],
  linkedin: ["text"],
  whatsapp: ["caption"],
  medium: ["title", "subtitle", "tags"],
  youtube: ["title", "description", "tags"],
};
