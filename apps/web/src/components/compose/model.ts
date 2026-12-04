import { PLATFORM_FIELDS, PLATFORM_INFO, fieldSpec, getAt, type FieldSpec, type PlatformId, type Provenance } from "@posthub/core";

/** The package as the composer edits it: plain JSON, addressed by JSON Pointer. */
export type Pkg = Record<string, unknown> & { provenance?: Provenance };

export type MediaImage = {
  id: string;
  assetId: string;
  type: "image";
  mimeType: string;
  width: number;
  height: number;
  altText: string;
  decorative: boolean;
  order: number;
  caption: string;
  title: string;
  description: string;
};

export type CaptionUI = { assetId: string; format: "srt" | "vtt"; language: string; name?: string };

export type MediaVideo = {
  captions?: CaptionUI[];
  id: string;
  assetId: string;
  type: "video";
  mimeType: string;
  width: number;
  height: number;
  durationSec: number;
  order: number;
  caption: string;
  title: string;
  description: string;
  burnInCaptions: boolean;
};

export type MediaUI = MediaImage | MediaVideo;

export type FieldDef = { pointer: string; spec: FieldSpec; group: string; fallback?: string };
export type Tab = { id: string; label: string; kind: "main" | "platform" | "language"; platform?: PlatformId; language?: string; fields: FieldDef[] };

const MAIN: Array<[string, string]> = [
  ["/text/title", "Text"],
  ["/text/subtitle", "Text"],
  ["/text/shortSummary", "Text"],
  ["/text/body", "Text"],
  ["/text/callToAction", "Text"],
  ["/seo/metaDescription", "Search"],
  ["/seo/slug", "Search"],
  ["/seo/primaryKeyword", "Search"],
  ["/seo/keywords", "Search"],
  ["/taxonomy/tags", "Tags"],
  ["/taxonomy/hashtags", "Tags"],
  ["/taxonomy/category", "Tags"],
  ["/taxonomy/topics", "Tags"],
];

/** Where a platform field falls back to when left empty (adapters use the same rule). */
const FALLBACK: Record<string, string> = {
  message: "/text/body",
  caption: "/text/body",
  text: "/text/body",
  description: "/text/body",
  title: "/text/title",
  subtitle: "/text/subtitle",
  tags: "/taxonomy/tags",
  hashtags: "/taxonomy/hashtags",
};

const def = (pointer: string, group: string, hasMedia: boolean, fallback?: string): FieldDef | null => {
  const spec = fieldSpec(pointer, { hasMedia });
  return spec ? { pointer, spec, group, fallback } : null;
};

export function buildTabs(platforms: PlatformId[], languages: string[], hasMedia: boolean): Tab[] {
  const tabs: Tab[] = [{ id: "main", label: "Main", kind: "main", fields: MAIN.map(([p, g]) => def(p, g, hasMedia)).filter((f): f is FieldDef => !!f) }];
  for (const p of platforms) {
    tabs.push({
      id: p,
      label: PLATFORM_INFO[p].name,
      kind: "platform",
      platform: p,
      // WhatsApp's message only fills a template variable, so it has no fallback to the body.
      fields: PLATFORM_FIELDS[p].map((f) => def(`/platformOverrides/${p}/${f}`, PLATFORM_INFO[p].name, hasMedia, p === "whatsapp" ? undefined : FALLBACK[f])).filter((f): f is FieldDef => !!f),
    });
  }
  for (const lang of languages) {
    const base = `/localizations/${lang}`;
    const fields: FieldDef[] = [];
    for (const p of ["/text/title", "/text/subtitle", "/text/shortSummary", "/text/body", "/text/callToAction"]) {
      const f = def(`${base}${p}`, "Text", hasMedia, p);
      if (f) fields.push(f);
    }
    for (const p of ["/seo/metaDescription", "/seo/primaryKeyword", "/seo/keywords"]) {
      const f = def(`${base}${p}`, "Search", hasMedia, p);
      if (f) fields.push(f);
    }
    const h = def(`${base}/hashtags`, "Tags", hasMedia, "/taxonomy/hashtags");
    if (h) fields.push(h);
    for (const p of platforms) {
      for (const f of PLATFORM_FIELDS[p]) {
        const d = def(`${base}/platformOverrides/${p}/${f}`, PLATFORM_INFO[p].name, hasMedia, `/platformOverrides/${p}/${f}`);
        if (d) fields.push(d);
      }
    }
    tabs.push({ id: `lang:${lang}`, label: languageLabel(lang), kind: "language", language: lang, fields });
  }
  return tabs;
}

/**
 * English name, then the language's own name. A fixed table, not Intl.DisplayNames: Node and the
 * browser ship different locale data (Node has no native name for Odia), and the server and
 * browser must render the same text.
 */
const NAMES: Record<string, [string, string?]> = {
  en: ["English"],
  hi: ["Hindi", "हिन्दी"],
  mr: ["Marathi", "मराठी"],
  gu: ["Gujarati", "ગુજરાતી"],
  bn: ["Bengali", "বাংলা"],
  ta: ["Tamil", "தமிழ்"],
  te: ["Telugu", "తెలుగు"],
  kn: ["Kannada", "ಕನ್ನಡ"],
  ml: ["Malayalam", "മലയാളം"],
  pa: ["Punjabi", "ਪੰਜਾਬੀ"],
  ur: ["Urdu", "اردو"],
  or: ["Odia", "ଓଡ଼ିଆ"],
  es: ["Spanish", "Español"],
  fr: ["French", "Français"],
  de: ["German", "Deutsch"],
  pt: ["Portuguese", "Português"],
  ar: ["Arabic", "العربية"],
  id: ["Indonesian", "Bahasa Indonesia"],
  ja: ["Japanese", "日本語"],
};

export function languageLabel(tag: string): string {
  const n = NAMES[tag];
  if (n) return n[1] ? `${n[0]} · ${n[1]}` : n[0];
  return tag;
}

export const LANGUAGES = ["en", "hi", "mr", "gu", "bn", "ta", "te", "kn", "ml", "pa", "ur", "or", "es", "fr", "de", "pt", "ar", "id", "ja"];

export const isEmptyValue = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** Every pointer the composer can show, for counting what needs review on a tab. */
export const valueAt = (pkg: Pkg, pointer: string) => getAt(pkg, pointer);

/** Human label for any pointer, used in the review panel. */
export function pointerLabel(pointer: string, media: MediaUI[]): string {
  const m = /^\/media\/([^/]+)\/(altText|decorative)$/.exec(pointer);
  if (m) {
    const i = media.findIndex((x) => x.id === m[1]);
    return `Image ${i + 1} alt text`;
  }
  const loc = /^\/localizations\/([^/]+)(\/.*)$/.exec(pointer);
  const spec = fieldSpec(pointer, {});
  if (loc) return `${spec?.label ?? loc[2]} (${languageLabel(loc[1]!).split(" · ")[0]})`;
  if (pointer === "/disclosure/aiGenerated") return "Made with AI";
  return spec?.label ?? pointer;
}

/** Which tab a pointer is shown on. */
export function tabFor(pointer: string): string {
  const loc = /^\/localizations\/([^/]+)/.exec(pointer);
  if (loc) return `lang:${loc[1]}`;
  const p = /^\/platformOverrides\/([a-z]+)\//.exec(pointer);
  if (p) return p[1]!;
  return "main";
}
