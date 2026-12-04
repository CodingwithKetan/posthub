// The canonical Content Package. Users and the AI edit this; adapters only read it.
//
// Rule for what lives here vs. in platform validators (Phase 3):
//   - Here: shape, enums, the package-level limits from the spec (shortSummary ≤150,
//     metaDescription ≤160), and sanity caps to stop abuse.
//   - Platform validators: every per-platform limit (IG 2200, Telegram 4096/1024,
//     YouTube 5000 bytes…), because those need warn/error severity, the right
//     counting mode (graphemes / UTF-16 / UTF-8 bytes) and "2,310/2,200" messages.
//
// Drafts are stored even when they fail this schema (issues are saved with the draft).
// A package must parse cleanly before any Post can be scheduled from it.

import { z } from "zod";
import { graphemeLength } from "../text/length";
import { PLATFORMS } from "../platforms";
import { HttpUrl, LanguageTag, ObjectId, Slug } from "../primitives";

// ---------- primitives ----------
export const PlatformIdSchema = z.enum(PLATFORMS);

/** String limited by user-perceived characters (emoji, Devanagari clusters count as 1). */
const chars = (max: number) =>
  z.string().trim().superRefine((s, ctx) => {
    const n = graphemeLength(s);
    if (n > max) ctx.addIssue({ code: "custom", message: `${n}/${max} characters`, params: { count: n, max } });
  });


/** Stored WITHOUT '#'. The hashtag cleaner produces CamelCase; adapters add '#'. */
const Hashtag = z
  .string()
  .regex(/^[\p{L}\p{M}\p{N}_]+$/u, "Letters, numbers and _ only")
  .refine((s) => !/^\d+$/.test(s), "A hashtag cannot be only digits")
  .max(100);

const uniqueBy =
  <T>(key: (t: T) => string, label: string, path: PropertyKey[] = []) =>
  (items: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    for (const item of items) {
      const k = key(item);
      if (seen.has(k)) ctx.addIssue({ code: "custom", path, message: `Duplicate ${label}: ${k}` });
      seen.add(k);
    }
  };
const lower = (s: string) => s.toLocaleLowerCase();

// ---------- sections ----------
export const CoreSchema = z.object({
  topic: chars(300).pipe(z.string().min(1, "Topic is required")),
  language: LanguageTag,
  tone: chars(60).default(""),
  audience: chars(200).default(""),
  brandVoiceId: ObjectId.optional(),
  canonicalUrl: HttpUrl.optional(),
  utmCampaign: Slug.optional(),
});

export const TextSchema = z.object({
  title: chars(200).default(""),
  subtitle: chars(300).default(""),
  shortSummary: chars(150).default(""),
  body: z.string().max(100_000).default(""), // markdown
  callToAction: chars(200).default(""),
});

export const SeoSchema = z.object({
  metaDescription: chars(160).default(""),
  slug: Slug.default(""),
  primaryKeyword: chars(80).default(""),
  keywords: z.array(chars(80)).max(20).default([]).superRefine(uniqueBy(lower, "keyword")),
});

export const TaxonomySchema = z.object({
  tags: z.array(chars(50)).max(50).default([]).superRefine(uniqueBy(lower, "tag")),
  hashtags: z.array(Hashtag).max(30).default([]).superRefine(uniqueBy(lower, "hashtag")),
  category: chars(80).default(""),
  topics: z.array(chars(80)).max(10).default([]),
});

export const DisclosureSchema = z.object({
  aiGenerated: z.boolean().default(false), // → YouTube containsSyntheticMedia, IG/FB AI label where available
  sponsored: z.boolean().default(false),
  madeForKids: z.boolean().default(false), // → YouTube selfDeclaredMadeForKids
});

// ---------- media ----------
// No `url` stored here: media points at a MediaAsset; signed/public URLs and
// per-platform variants are resolved at preview/publish time (stored signed URLs expire).
const MediaBase = z.object({
  id: z.uuid(),
  assetId: ObjectId,
  mimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/),
  caption: chars(2200).default(""),
  title: chars(200).default(""),
  description: chars(5000).default(""),
  order: z.int().min(0),
});

const FocalPoint = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });

export const ImageItem = MediaBase.extend({
  type: z.literal("image"),
  width: z.int().positive(), // denormalized from probe so validators need no DB hit
  height: z.int().positive(),
  altText: chars(1000).default(""), // ≤125 preferred: warning in validators, not here
  decorative: z.boolean().default(false), // true = "no alt needed"
  focalPoint: FocalPoint.optional(),
});

const CaptionTrack = z.object({
  assetId: ObjectId,
  format: z.enum(["srt", "vtt"]),
  language: LanguageTag,
  /** Shown in YouTube's captions menu next to the language, e.g. "English (with sound effects)". */
  name: z.string().max(100).optional(),
});

export const VideoItem = MediaBase.extend({
  type: z.literal("video"),
  width: z.int().positive(),
  height: z.int().positive(),
  durationSec: z.number().positive(),
  transcript: z.string().max(200_000).optional(),
  // Caption files, one per language (YouTube uploads each as a caption track). A single object
  // (the first shape of this field) is read as a list of one.
  captions: z.preprocess(
    (v) => (v && !Array.isArray(v) && typeof v === "object" ? [v] : v),
    z.array(CaptionTrack).max(20).optional(),
  ),
  burnInCaptions: z.boolean().default(false), // IG/FB Reels via ffmpeg
  thumbnailAssetId: ObjectId.optional(),
  focalPoint: FocalPoint.optional(), // used when cropping to 9:16 / 1:1
});

export const DocumentItem = MediaBase.extend({
  type: z.literal("document"),
  fileName: z.string().min(1).max(255),
  sizeBytes: z.int().positive(),
});

export const MediaItem = z.discriminatedUnion("type", [ImageItem, VideoItem, DocumentItem]);
export type MediaItem = z.infer<typeof MediaItem>;

// ---------- platform overrides ----------
// Shape + sanity caps only. Absent field = fall back to the canonical package.
// madeForKids / containsSyntheticMedia are NOT overridable: they come from `disclosure`.

const FacebookOverride = z.object({
  format: z.enum(["post", "photo", "album", "link", "video", "reel"]).optional(),
  message: z.string().max(63_206).optional(),
  link: HttpUrl.optional(),
  // Graph API only honours preview overrides for domains the Page has verified ownership of.
  linkPreview: z.object({ title: chars(200), description: chars(500), imageAssetId: ObjectId }).partial().optional(),
});

const InstagramUserTag = z.object({
  username: z.string().regex(/^[A-Za-z0-9._]{1,30}$/),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  mediaId: z.uuid().optional(), // carousel child; omitted = first/only image
});

const InstagramOverride = z.object({
  format: z.enum(["feed", "carousel", "reel", "story"]).optional(),
  caption: z.string().max(10_000).optional(),
  hashtagPlacement: z.enum(["caption", "first_comment"]).optional(),
  /** Instagram's own set (5–12 recommended); falls back to taxonomy.hashtags when absent. */
  hashtags: z.array(Hashtag).max(30).superRefine(uniqueBy(lower, "hashtag")).optional(),
  locationId: z.string().regex(/^\d+$/).optional(),
  userTags: z.array(InstagramUserTag).max(20).optional(),
  collaborators: z.array(z.string().regex(/^[A-Za-z0-9._]{1,30}$/)).max(3).optional(),
  shareToFeed: z.boolean().optional(), // reels
  coverAssetId: ObjectId.optional(), // reels
  thumbOffsetMs: z.int().min(0).optional(), // reels
});

const TelegramOverride = z.object({
  text: z.string().max(10_000).optional(), // rendered to HTML parse mode with escaping by the adapter
  disableLinkPreview: z.boolean().optional(),
  disableNotification: z.boolean().optional(),
  protectContent: z.boolean().optional(),
  appendAltTextToCaption: z.boolean().optional(),
});

const LinkedInOverride = z.object({
  text: z.string().max(10_000).optional(), // 3,000 checked by the validator, on the escaped text
});

const PackagePointer = z.string().regex(/^(\/[^/]+)+$/, "JSON Pointer, e.g. /text/title");
const WhatsAppSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("field"), pointer: PackagePointer }),
  z.object({ kind: z.literal("literal"), value: z.string().max(1024) }),
  // The contact's name, or `fallback` for contacts without one.
  z.object({ kind: z.literal("contact"), field: z.literal("name"), fallback: z.string().max(60).default("") }),
]);

const WhatsAppVariable = z.preprocess(
  // The first shape of this field numbered variables ({ index: 1 }); now any key, so named templates work.
  (v) => (v && typeof v === "object" && !("key" in v) && "index" in v ? { ...v, key: String((v as { index: unknown }).index) } : v),
  z.object({
    component: z.enum(["header", "body", "button"]),
    key: z.string().regex(/^[A-Za-z0-9_]{1,60}$/), // "1", "first_name", or a URL button's index
    source: WhatsAppSource,
  }),
);

const WhatsAppOverride = z.object({
  /** An approved template (synced from WhatsApp Manager) and where each of its variables comes from. */
  template: z
    .object({ name: z.string().regex(/^[a-z0-9_]{1,512}$/), language: z.string().min(2).max(15), variables: z.array(WhatsAppVariable).max(40).default([]) })
    .optional(),
  /** Contact lists that receive it. Only contacts who opted in and haven't opted out are sent to. */
  listIds: z.array(ObjectId).max(20).optional(),
  /** A short message a template variable can use (written per post, or by the AI). */
  caption: z.string().max(1_024).optional(),
});

const MEDIUM_LICENSES = [
  "all-rights-reserved", "cc-40-by", "cc-40-by-sa", "cc-40-by-nd", "cc-40-by-nc",
  "cc-40-by-nc-nd", "cc-40-by-nc-sa", "cc-40-zero", "public-domain",
] as const;

const MediumOverride = z.object({
  title: chars(300).optional(),
  subtitle: chars(300).optional(),
  tags: z.array(z.string().max(100)).max(20).optional(), // ≤5 × ≤25 enforced by the validator
  publishStatus: z.enum(["public", "draft", "unlisted"]).optional(),
  license: z.enum(MEDIUM_LICENSES).optional(),
  notifyFollowers: z.boolean().optional(),
  canonicalUrl: HttpUrl.optional(),
});

const YouTubeOverride = z.object({
  title: z.string().max(500).optional(),
  description: z.string().max(20_000).optional(), // 5000 *bytes* checked by the validator
  tags: z.array(z.string().max(500)).max(100).optional(),
  categoryId: z.string().regex(/^\d+$/).optional(),
  defaultLanguage: LanguageTag.optional(),
  defaultAudioLanguage: LanguageTag.optional(),
  privacyStatus: z.enum(["private", "unlisted", "public"]).optional(),
  useNativeSchedule: z.boolean().optional(), // upload early as private + status.publishAt
  notifySubscribers: z.boolean().optional(),
  embeddable: z.boolean().optional(),
  license: z.enum(["youtube", "creativeCommon"]).optional(),
  thumbnailAssetId: ObjectId.optional(),
  chapters: z.array(z.object({ startSec: z.int().min(0), title: chars(100) })).max(100).optional(),
  playlistIds: z.array(z.string().max(64)).max(20).optional(),
});

export const PlatformOverridesSchema = z.object({
  facebook: FacebookOverride.optional(),
  instagram: InstagramOverride.optional(),
  telegram: TelegramOverride.optional(),
  linkedin: LinkedInOverride.optional(),
  whatsapp: WhatsAppOverride.optional(),
  medium: MediumOverride.optional(),
  youtube: YouTubeOverride.optional(),
});

// ---------- localizations ----------
// Natively written variants per language. Resolution: localization field → primary field.
const MediaTextOverride = z.object({
  altText: chars(1000),
  caption: chars(2200),
  title: chars(200),
  description: chars(5000),
}).partial();

export const LocalizationSchema = z.object({
  text: TextSchema.partial().optional(),
  seo: SeoSchema.pick({ metaDescription: true, primaryKeyword: true, keywords: true }).partial().optional(),
  hashtags: TaxonomySchema.shape.hashtags.optional(),
  media: z.record(z.uuid(), MediaTextOverride).optional(),
  platformOverrides: PlatformOverridesSchema.optional(),
});

// ---------- provenance (manual / AI / derived per field) ----------
// Sidecar map, keyed by JSON Pointer (media by id, not index, so reordering is safe):
//   "/text/title", "/media/<uuid>/altText", "/localizations/hi/text/body"
// Adapters never read it. Regeneration checks it: source "manual" → ask before overwrite.
export const FieldProvenance = z.object({
  source: z.enum(["manual", "ai", "derived"]),
  generationId: ObjectId.optional(), // UsageLog/generation record when source = ai
  derivedFrom: PackagePointer.optional(), // e.g. hashtags derived from /taxonomy/tags
  updatedAt: z.iso.datetime(),
  /** Set when a person has read an AI/derived value and accepted it as is. Editing makes it "manual". */
  reviewedAt: z.iso.datetime().optional(),
});

// ---------- the package ----------
export const ContentPackageSchema = z
  .object({
    schemaVersion: z.literal(1),
    core: CoreSchema,
    text: TextSchema,
    seo: SeoSchema,
    taxonomy: TaxonomySchema,
    media: z.array(MediaItem).max(20).default([]),
    disclosure: DisclosureSchema,
    platformOverrides: PlatformOverridesSchema.default({}),
    localizations: z.record(LanguageTag, LocalizationSchema).default({}),
    provenance: z.record(PackagePointer, FieldProvenance).default({}),
  })
  .superRefine((pkg, ctx) => {
    uniqueBy<MediaItem>((m) => m.id, "media id", ["media"])(pkg.media, ctx);
    uniqueBy<MediaItem>((m) => String(m.order), "media order", ["media"])(pkg.media, ctx);
    if (pkg.core.language in pkg.localizations) {
      ctx.addIssue({ code: "custom", path: ["localizations", pkg.core.language], message: "Primary language belongs in the main fields, not in localizations" });
    }
    const ids = new Set(pkg.media.map((m) => m.id));
    for (const [lang, loc] of Object.entries(pkg.localizations)) {
      for (const id of Object.keys(loc.media ?? {})) {
        if (!ids.has(id)) ctx.addIssue({ code: "custom", path: ["localizations", lang, "media", id], message: "Unknown media id" });
      }
    }
  });

export type ContentPackage = z.output<typeof ContentPackageSchema>;
export type ContentPackageInput = z.input<typeof ContentPackageSchema>;
