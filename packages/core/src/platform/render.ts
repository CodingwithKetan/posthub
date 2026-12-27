import { getAt } from "../content-package/pointer";
import type { PlatformId } from "../platforms";
import { convertMarkdown, escapeTelegram, telegramVisibleText } from "./markdown";
import { cleanParam, fillTemplateText, templateSlots, type WhatsAppSlot, type WhatsAppTemplateDef } from "./whatsapp";
import { mapUrls, tagText, tagUrl, utmCampaign, type UtmRender } from "../utm";
import {
  instagramCarouselAspect,
  planImage,
  planVideo,
  targetFor,
  variantKey,
  type ImageFormat,
  type ImagePlan,
  type MediaTargetKey,
  type PlanProblem,
  type VideoFacts,
  type VideoPlan,
} from "./media-specs";

/**
 * renderPost: the package as one platform will receive it, in one language. This is the
 * single place that decides fallbacks (platform field → main field), where hashtags go, how
 * Markdown becomes the platform's markup, and which alt text is sent. The composer's previews,
 * the validators and (from Phase 4) the adapters' transform() all call it, so what is checked
 * and previewed is exactly what gets posted.
 *
 * Works on a draft-shaped package (plain JSON, possibly half-written), so it never throws on
 * missing fields.
 */
type Json = Record<string, unknown>;

export type AssetFacts = {
  sizeBytes?: number;
  format?: ImageFormat;
  video?: Partial<VideoFacts>;
};

export type RenderOptions = {
  /** Language to render. Defaults to the package's primary language. */
  language?: string;
  /** Real file facts by assetId (size, codec), when the caller has them. Improves media plans. */
  assets?: Record<string, AssetFacts | undefined>;
  /** URL for an image in Medium's Markdown. Defaults to a placeholder that the adapter swaps for a signed URL. */
  mediumImageUrl?: (assetId: string, variant: string) => string;
  /**
   * The account being posted to: its signature and default hashtags are added to the text
   * (Facebook, Instagram, Telegram, WhatsApp), so checks count what is really sent.
   */
  account?: { signature?: string; hashtags?: string[] };
  /** WhatsApp: the definition of the template the post picked (from the account's synced templates). */
  whatsappTemplate?: WhatsAppTemplateDef | null;
  /** WhatsApp: the name put into "contact name" variables. Defaults to each variable's fallback. */
  whatsappContactName?: string;
  /** UTM parameters for links to the workspace's own domains (see utm.ts). Null/absent: none. */
  utm?: UtmRender | null;
  /**
   * Short links: called with each link a reader can follow (after UTM tags), returns what goes out
   * instead (a PostHub short link that counts clicks). Null/absent: links go out as they are.
   */
  shortLink?: ((url: string) => string) | null;
};

export type RenderedWhatsAppParam = WhatsAppSlot & {
  value: string;
  source: "field" | "literal" | "contact" | null;
  /** The field it reads, for "jump to field". */
  pointer?: string;
  /** Contact variables: the text used when a contact has no name. */
  fallback?: string;
  /** Line breaks or long runs of spaces were replaced (WhatsApp refuses them). */
  cleaned: boolean;
};

export type RenderedWhatsApp = {
  /** What the post picked. Null when no template is chosen yet. */
  template: { name: string; language: string } | null;
  /** The picked template's definition, when the caller had it. */
  def: WhatsAppTemplateDef | null;
  headerText: string;
  body: string;
  footer: string;
  buttons: Array<{ type: string; text: string; url?: string }>;
  params: RenderedWhatsAppParam[];
  /** The post's media item sent as the template's image or video header. */
  headerMediaId: string | null;
  listIds: string[];
};

export type RenderedMedia = {
  id: string;
  assetId: string;
  type: "image" | "video" | "document";
  width: number;
  height: number;
  durationSec?: number;
  /** Platform target, or null when the platform can't take this item. */
  target: MediaTargetKey | null;
  variant: string | null;
  plan: ImagePlan | VideoPlan | PlanProblem | null;
  altText: string;
  decorative: boolean;
  /** Where this item's alt text is edited. */
  altPointer: string;
  /** How the alt text reaches the platform. */
  alt: "field" | "markdown" | "caption" | "unsupported" | "not_applicable";
};

export type RenderedPost = {
  platform: PlatformId;
  language: string;
  primary: boolean;
  format: string;
  title: string;
  subtitle: string;
  /** What a reader sees, without markup. Length limits count this. */
  text: string;
  /** Telegram: the HTML parse-mode payload. */
  html?: string;
  /** WhatsApp: text with WhatsApp's *bold* markup. Medium: the story's Markdown. */
  markup?: string;
  firstComment?: string;
  /** Every hashtag in the post (caption and first comment), without '#'. */
  hashtags: string[];
  tags: string[];
  link: string | null;
  canonicalUrl: string | null;
  media: RenderedMedia[];
  /** Where to edit each part, for findings and "jump to field". */
  pointers: { text: string; title?: string; subtitle?: string; tags?: string; hashtags?: string };
  /** True when the main text is the main version's body (no platform-specific text written). */
  usesFallbackText: boolean;
  settings: Record<string, unknown>;
  /** YouTube: the custom thumbnail, when one is chosen. */
  thumbnail?: RenderedThumbnail | null;
  /** YouTube: caption files for the video, one per language. */
  captions?: RenderedCaption[];
  /** WhatsApp: the template filled in. */
  whatsapp?: RenderedWhatsApp;
};

export type RenderedThumbnail = {
  assetId: string;
  variant: string;
  plan: ImagePlan | PlanProblem | null;
  /** The chosen image isn't one of the post's images (removed since), so it can't be used. */
  missing: boolean;
};
export type RenderedCaption = { assetId: string; format: "srt" | "vtt"; language: string; name: string };

const str = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);

/** Hashtags written inside a text. Counts what the platform will turn into tags. */
export function hashtagsIn(text: string): string[] {
  return [...text.matchAll(/(?:^|[^\p{L}\p{M}\p{N}_&#/])#([\p{L}\p{M}\p{N}_]*[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*)/gu)].map((m) => m[1]!);
}

const uniqCI = (xs: string[]) => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = x.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

export function packageLanguages(pkg: unknown): { primary: string; all: string[] } {
  const primary = str(getAt(pkg, "/core/language")) || "en";
  const locs = (getAt(pkg, "/localizations") ?? {}) as Json;
  return { primary, all: [primary, ...Object.keys(locs).filter((l) => l !== primary)] };
}

/**
 * The post as one platform gets it. UTM parameters are added last, to every link a reader can
 * follow (text, HTML, Markdown, the link preview, the first comment, WhatsApp variables and URL
 * buttons), so length checks, previews and what is sent all see the same final links.
 */
export function renderPost(pkg: unknown, platform: PlatformId, opts: RenderOptions = {}): RenderedPost {
  const base = renderPostBase(pkg, platform, opts);
  const post = opts.utm ? withUtm(base, opts.utm, utmCampaign(pkg as Parameters<typeof utmCampaign>[0])) : base;
  return opts.shortLink ? withShortLinks(post, opts.shortLink) : post;
}

/**
 * Links a reader follows become short links: the text, HTML, Markdown, the link preview, the
 * first comment and WhatsApp variables. Not WhatsApp URL buttons (their address is fixed in the
 * template), Markdown images, or Medium's canonical link.
 */
function withShortLinks(post: RenderedPost, fn: (url: string) => string): RenderedPost {
  const ok = (u: string) => (/^https?:\/\//i.test(u) ? fn(u) : u);
  const t = (s: string) => mapUrls(s, ok);
  const out: RenderedPost = {
    ...post,
    text: t(post.text),
    ...(post.html !== undefined ? { html: mapUrls(post.html, ok, { html: true }) } : {}),
    ...(post.markup !== undefined ? { markup: t(post.markup) } : {}),
    ...(post.firstComment !== undefined ? { firstComment: t(post.firstComment) } : {}),
    link: post.link ? ok(post.link) : post.link,
  };
  const wa = post.whatsapp;
  if (wa) {
    const params = wa.params.map((p) => (p.component === "button" ? { ...p } : { ...p, value: t(p.value) }));
    out.whatsapp = { ...wa, params, headerText: t(wa.headerText), body: t(wa.body) };
  }
  return out;
}

function withUtm(post: RenderedPost, utm: UtmRender, campaign: string): RenderedPost {
  const t = (s: string) => tagText(s, utm, campaign);
  const out: RenderedPost = {
    ...post,
    text: t(post.text),
    ...(post.html !== undefined ? { html: tagText(post.html, utm, campaign, { html: true }) } : {}),
    ...(post.markup !== undefined ? { markup: t(post.markup) } : {}),
    ...(post.firstComment !== undefined ? { firstComment: t(post.firstComment) } : {}),
    link: post.link ? tagUrl(post.link, utm, campaign) : post.link,
    // canonicalUrl stays as it is: it names the original for search engines.
  };
  const wa = post.whatsapp;
  if (wa) {
    const params = wa.params.map((p) => (p.component === "button" ? { ...p } : { ...p, value: t(p.value) }));
    const buttons = wa.buttons.map((b, i) => {
      const p = params.find((x) => x.component === "button" && x.key === String(i));
      if (!b.url || !p?.value) return b;
      // A URL button's variable is the end of its link: add the UTM query to that end.
      const tagged = tagUrl(b.url, utm, campaign);
      if (tagged === b.url || !tagged.startsWith(b.url)) return b;
      p.value = `${p.value}${tagged.slice(b.url.length)}`;
      return { ...b, url: tagged };
    });
    out.whatsapp = { ...wa, params, buttons, headerText: t(wa.headerText), body: t(wa.body) };
    out.title = post.title ? t(post.title) : post.title;
  }
  return out;
}

function renderPostBase(pkg: unknown, platform: PlatformId, opts: RenderOptions = {}): RenderedPost {
  const { primary } = packageLanguages(pkg);
  const language = opts.language ?? primary;
  const isPrimary = language === primary;
  const loc = `/localizations/${language}`;

  /** Localized value → main value. Empty strings and empty lists count as "not written". */
  const pick = (ptr: string): unknown => {
    if (!isPrimary) {
      const v = getAt(pkg, `${loc}${ptr}`);
      if ((typeof v === "string" && v.trim() !== "") || (Array.isArray(v) && v.length > 0) || typeof v === "boolean") return v;
    }
    return getAt(pkg, ptr);
  };
  const ov = (field: string) => pick(`/platformOverrides/${platform}/${field}`);
  const ovPtr = (field: string) => `${isPrimary ? "" : loc}/platformOverrides/${platform}/${field}`;
  const mainHashtags = () => {
    if (!isPrimary) {
      const h = list(getAt(pkg, `${loc}/hashtags`));
      if (h.length) return h;
    }
    return list(getAt(pkg, "/taxonomy/hashtags"));
  };
  const setting = (field: string) => getAt(pkg, `/platformOverrides/${platform}/${field}`);

  const body = str(pick("/text/body"));
  const canonicalUrl = str(getAt(pkg, "/core/canonicalUrl")) || null;

  // ---------- media ----------
  const items = ((getAt(pkg, "/media") ?? []) as Json[])
    .filter((m) => m && typeof m === "object")
    .slice()
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  const imgCount = items.filter((m) => m.type === "image").length;
  const vidCount = items.filter((m) => m.type === "video").length;
  const igFormat = str(getAt(pkg, "/platformOverrides/instagram/format"));

  let format: string;
  switch (platform) {
    case "facebook":
      format = vidCount ? "video" : imgCount > 1 ? "album" : imgCount === 1 ? "photo" : canonicalUrl ? "link" : "text";
      break;
    case "instagram":
      format = igFormat === "story" ? "story" : items.length > 1 ? "carousel" : vidCount ? "reel" : imgCount ? "feed" : "none";
      break;
    case "telegram":
      format = items.length > 1 ? "album" : vidCount ? "video" : imgCount ? "photo" : "text";
      break;
    case "linkedin":
      // One video, or 1–20 images, or a link card, or text. A video can't be mixed with images.
      format = vidCount ? "video" : imgCount > 1 ? "multi_image" : imgCount === 1 ? "image" : canonicalUrl ? "link" : "text";
      break;
    case "whatsapp": {
      // The template decides: media goes only into an image or video header.
      const hf = opts.whatsappTemplate?.header?.format;
      format = hf === "IMAGE" ? "image" : hf === "VIDEO" ? "video" : "text";
      break;
    }
    case "medium":
      format = "story";
      break;
    case "youtube":
      format = vidCount ? "video" : "none";
      break;
  }

  const firstImage = items.find((m) => m.type === "image");
  const carouselAspect =
    platform === "instagram" && format === "carousel" && firstImage ? instagramCarouselAspect({ width: Number(firstImage.width) || 1, height: Number(firstImage.height) || 1 }) : undefined;

  // WhatsApp sends one item, as the template's header: the first image (or video) of the post.
  const waHeader = platform === "whatsapp" && (format === "image" || format === "video") ? items.find((m) => m.type === format) : undefined;

  // LinkedIn posts one video on its own: images next to a video are left out.
  const linkedinVideo = platform === "linkedin" && format === "video" ? items.find((m) => m.type === "video") : undefined;

  const media: RenderedMedia[] = items.map((m) => {
    const id = str(m.id);
    const assetId = str(m.assetId);
    const type = (m.type as RenderedMedia["type"]) ?? "image";
    const width = Number(m.width) || 0;
    const height = Number(m.height) || 0;
    const target = (platform === "whatsapp" && m !== waHeader) || (linkedinVideo && m !== linkedinVideo) ? null : targetFor(platform, type, format);
    // A localized alt text is optional; the main one is what must exist, so that's where fixes go.
    const altPointer = `/media/${id}/altText`;
    const localAlt = isPrimary ? "" : str(getAt(pkg, `${loc}/media/${id}/altText`));
    const altText = (localAlt || str(m.altText)).trim();
    const facts = opts.assets?.[assetId];
    let plan: RenderedMedia["plan"] = null;
    let variant: string | null = null;
    if (target && width && height) {
      if (type === "image") {
        const aspect = carouselAspect;
        const fmt: ImageFormat = facts?.format ?? mimeFormat(str(m.mimeType));
        plan = planImage(target, { width, height, format: fmt, sizeBytes: facts?.sizeBytes ?? 0 }, { aspect, focal: m.focalPoint as { x: number; y: number } | undefined });
        variant = variantKey(target, aspect === undefined ? {} : { aspect });
      } else if (type === "video") {
        const v = facts?.video ?? {};
        plan = planVideo(target, {
          width,
          height,
          durationSec: Number(m.durationSec) || v.durationSec || 0,
          sizeBytes: facts?.sizeBytes ?? 0,
          fps: v.fps ?? 30,
          videoCodec: v.videoCodec ?? "h264",
          audioCodec: v.audioCodec === undefined ? "aac" : v.audioCodec,
          container: v.container ?? "mp4",
          bitrateKbps: v.bitrateKbps ?? 0,
        });
        variant = variantKey(target);
      }
    }
    let alt: RenderedMedia["alt"] = "not_applicable";
    if (type === "image") {
      if (platform === "facebook" || platform === "linkedin") alt = "field";
      else if (platform === "instagram") alt = format === "story" ? "unsupported" : "field";
      else if (platform === "medium") alt = "markdown";
      else if (platform === "telegram") alt = setting("appendAltTextToCaption") === true ? "caption" : "unsupported";
      else if (platform === "whatsapp") alt = "unsupported";
    }
    return {
      id,
      assetId,
      type,
      width,
      height,
      ...(type === "video" ? { durationSec: Number(m.durationSec) || undefined } : {}),
      target,
      variant,
      plan,
      altText,
      decorative: m.decorative === true,
      altPointer,
      alt,
    };
  });

  const altLines = () => {
    const withAlt = media.filter((m) => m.alt === "caption" && m.altText && !m.decorative);
    if (!withAlt.length) return [];
    return withAlt.map((m, i) => (withAlt.length === 1 ? `Image: ${m.altText}` : `Image ${i + 1}: ${m.altText}`));
  };

  // Per-account additions: the signature, then default hashtags the text doesn't already have.
  const signature = (opts.account?.signature ?? "").trim();
  const accountTags = uniqCI((opts.account?.hashtags ?? []).map((t) => t.trim().replace(/^#+/, "")).filter(Boolean));
  const accountLines = (text: string, opts2: { tags?: boolean } = {}): string[] => {
    const have = new Set(hashtagsIn(`${text}\n${signature}`).map((h) => h.toLowerCase()));
    const tags = opts2.tags === false ? [] : accountTags.filter((t) => !have.has(t.toLowerCase()));
    return [signature, tags.map((t) => `#${t}`).join(" ")].filter(Boolean);
  };
  const withLines = (text: string, lines: string[]) => [text, ...lines].filter((x) => x.trim()).join("\n\n");

  const base: Omit<RenderedPost, "text" | "pointers" | "usesFallbackText" | "hashtags"> = {
    platform,
    language,
    primary: isPrimary,
    format,
    title: "",
    subtitle: "",
    tags: [],
    link: null,
    canonicalUrl,
    media,
    settings: {},
  };

  switch (platform) {
    case "facebook": {
      const own = str(ov("message"));
      const main = (own.trim() ? own : convertMarkdown(body, "plain")).trim();
      const text = withLines(main, accountLines(main));
      return { ...base, text, hashtags: uniqCI(hashtagsIn(text)), link: format === "link" ? canonicalUrl : null, pointers: { text: ovPtr("message") }, usesFallbackText: !own.trim() };
    }
    case "instagram": {
      const own = str(ov("caption"));
      const caption = withLines((own.trim() ? own : convertMarkdown(body, "plain")).trim(), accountLines("", { tags: false }));
      const ownTags = list(ov("hashtags"));
      const tagList = [...(ownTags.length ? ownTags : mainHashtags()), ...accountTags];
      const inline = hashtagsIn(caption).map((h) => h.toLowerCase());
      const extra = uniqCI(tagList.map((t) => t.replace(/^#/, ""))).filter((t) => !inline.includes(t.toLowerCase()));
      const placement = setting("hashtagPlacement") === "first_comment" ? "first_comment" : "caption";
      const tagLine = extra.map((t) => `#${t}`).join(" ");
      const text = placement === "caption" && tagLine ? `${caption}${caption ? "\n\n" : ""}${tagLine}` : caption;
      return {
        ...base,
        text,
        firstComment: placement === "first_comment" && tagLine ? tagLine : undefined,
        hashtags: uniqCI([...hashtagsIn(caption), ...extra]),
        pointers: { text: ovPtr("caption"), hashtags: ownTags.length ? ovPtr("hashtags") : isPrimary ? "/taxonomy/hashtags" : `${loc}/hashtags` },
        usesFallbackText: !own.trim(),
        settings: { hashtagPlacement: placement, format: igFormat || null },
      };
    }
    case "linkedin": {
      const own = str(ov("text"));
      const main = (own.trim() ? own : convertMarkdown(body, "plain")).trim();
      const text = withLines(main, accountLines(main));
      return { ...base, text, hashtags: uniqCI(hashtagsIn(text)), link: format === "link" ? canonicalUrl : null, pointers: { text: ovPtr("text") }, usesFallbackText: !own.trim() };
    }
    case "telegram": {
      const own = str(ov("text"));
      let html = convertMarkdown(own.trim() ? own : body, "telegram");
      const extra = accountLines(telegramVisibleText(html));
      if (extra.length) html = `${html}${html ? "\n\n" : ""}${extra.map(escapeTelegram).join("\n\n")}`;
      const alts = altLines();
      if (alts.length) html = `${html}${html ? "\n\n" : ""}${alts.map(escapeTelegram).join("\n")}`;
      const text = telegramVisibleText(html);
      return {
        ...base,
        text,
        html,
        hashtags: uniqCI(hashtagsIn(text)),
        link: canonicalUrl,
        pointers: { text: ovPtr("text") },
        usesFallbackText: !own.trim(),
        settings: { disableLinkPreview: setting("disableLinkPreview") === true, appendAltTextToCaption: setting("appendAltTextToCaption") === true },
      };
    }
    case "whatsapp": {
      const def = opts.whatsappTemplate ?? null;
      const chosen = setting("template") as Json | undefined;
      const template = chosen && str(chosen.name) ? { name: str(chosen.name), language: str(chosen.language) } : null;
      const vars = (Array.isArray(chosen?.variables) ? chosen.variables : []) as Json[];
      const fieldValue = (ptr: string): string => {
        const v = pick(ptr);
        if (ptr === "/text/body") return convertMarkdown(str(v), "whatsapp");
        if (Array.isArray(v)) return list(v).join(", ");
        return str(v);
      };
      const params: RenderedWhatsAppParam[] = (def ? templateSlots(def) : []).map((slot) => {
        const v = vars.find((x) => x?.component === slot.component && String(x.key ?? x.index) === slot.key);
        const src = (v?.source ?? null) as Json | null;
        let raw = "";
        let source: RenderedWhatsAppParam["source"] = null;
        let pointer: string | undefined;
        let fallback: string | undefined;
        if (src?.kind === "field") {
          source = "field";
          pointer = str(src.pointer);
          raw = fieldValue(pointer);
        } else if (src?.kind === "literal") {
          source = "literal";
          raw = str(src.value);
        } else if (src?.kind === "contact") {
          source = "contact";
          fallback = str(src.fallback).trim();
          raw = opts.whatsappContactName?.trim() || fallback;
        }
        const { value, changed } = cleanParam(raw);
        return { ...slot, value, source, ...(pointer ? { pointer } : {}), ...(fallback !== undefined ? { fallback } : {}), cleaned: changed };
      });
      const valuesFor = (c: WhatsAppSlot["component"]) => Object.fromEntries(params.filter((p) => p.component === c).map((p) => [p.key, p.value || `{{${p.key}}}`]));
      const headerText = def?.header?.format === "TEXT" ? fillTemplateText(def.header.text ?? "", valuesFor("header")) : "";
      const filled = def ? fillTemplateText(def.body, valuesFor("body")) : "";
      const buttons = (def?.buttons ?? []).map((b, i) => {
        const p = params.find((x) => x.component === "button" && x.key === String(i));
        return { type: b.type, text: b.text, ...(b.url ? { url: p?.value ? b.url.replace(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g, p.value) : b.url } : {}) };
      });
      const listIds = list(setting("listIds"));
      return {
        ...base,
        title: headerText,
        text: filled,
        markup: filled,
        hashtags: uniqCI(hashtagsIn(filled)),
        link: null,
        pointers: { text: ovPtr("caption") },
        usesFallbackText: false,
        settings: { template, listIds },
        whatsapp: { template, def, headerText, body: filled, footer: def?.footer ?? "", buttons, params, headerMediaId: waHeader ? str(waHeader.id) : null, listIds },
      };
    }
    case "medium": {
      const title = (str(ov("title")) || str(pick("/text/title"))).trim();
      const subtitle = (str(ov("subtitle")) || str(pick("/text/subtitle"))).trim();
      const ownTags = list(ov("tags"));
      const tags = ownTags.length ? ownTags : list(getAt(pkg, "/taxonomy/tags"));
      const url = opts.mediumImageUrl ?? ((assetId: string, v: string) => `posthub-media://${assetId}/${v}`);
      const img = (m: RenderedMedia) => `![${m.decorative ? "" : m.altText.replace(/[[\]]/g, "")}](${url(m.assetId, m.variant ?? "medium.image")})`;
      const images = media.filter((m) => m.type === "image" && m.target);
      const parts = [title ? `# ${title}` : "", subtitle ? `### ${subtitle}` : "", images[0] ? img(images[0]) : "", body.trim(), ...images.slice(1).map(img)].filter(Boolean);
      const markup = parts.join("\n\n");
      const mediumCanonical = str(getAt(pkg, "/platformOverrides/medium/canonicalUrl")) || canonicalUrl;
      return {
        ...base,
        title,
        subtitle,
        tags,
        text: body.trim(),
        markup,
        canonicalUrl: mediumCanonical,
        hashtags: [],
        pointers: { text: isPrimary ? "/text/body" : `${loc}/text/body`, title: ovPtr("title"), subtitle: ovPtr("subtitle"), tags: ownTags.length ? ovPtr("tags") : "/taxonomy/tags" },
        usesFallbackText: true,
        settings: { license: setting("license") ?? null, publishStatus: setting("publishStatus") ?? null },
      };
    }
    case "youtube": {
      const title = (str(ov("title")) || str(pick("/text/title"))).trim();
      const own = str(ov("description"));
      let text = (own.trim() ? own : convertMarkdown(body, "plain")).trim();
      // Chapters become timestamps at the end of the description, which is how YouTube reads them.
      const chapters = (Array.isArray(setting("chapters")) ? (setting("chapters") as Json[]) : []).filter((c) => typeof c?.startSec === "number" && str(c.title).trim());
      if (chapters.length && !/(^|\n)\s*0?0:00\b/.test(text)) {
        text = `${text}${text ? "\n\n" : ""}${chapters.map((c) => `${clock(Number(c.startSec))} ${str(c.title).trim()}`).join("\n")}`;
      }
      const video = items.find((m) => m.type === "video");
      const thumbId = str(setting("thumbnailAssetId")) || str(video?.thumbnailAssetId);
      let thumbnail: RenderedThumbnail | null = null;
      if (thumbId) {
        const img = items.find((m) => m.type === "image" && m.assetId === thumbId);
        const facts = opts.assets?.[thumbId];
        thumbnail = {
          assetId: thumbId,
          variant: variantKey("youtube.thumbnail"),
          missing: !img,
          plan:
            img && Number(img.width) && Number(img.height)
              ? planImage(
                  "youtube.thumbnail",
                  { width: Number(img.width), height: Number(img.height), format: facts?.format ?? mimeFormat(str(img.mimeType)), sizeBytes: facts?.sizeBytes ?? 0 },
                  { focal: img.focalPoint as { x: number; y: number } | undefined },
                )
              : null,
        };
      }
      const rawCaptions = video?.captions;
      const captionList = (Array.isArray(rawCaptions) ? rawCaptions : rawCaptions && typeof rawCaptions === "object" ? [rawCaptions] : []) as Json[];
      const captions: RenderedCaption[] = captionList
        .filter((c) => str(c.assetId) && (c.format === "srt" || c.format === "vtt") && str(c.language))
        .map((c) => ({ assetId: str(c.assetId), format: c.format as "srt" | "vtt", language: str(c.language), name: str(c.name).trim() }));
      const vw = Number(video?.width) || 0;
      const vh = Number(video?.height) || 0;
      const short = !!video && vh >= vw && vw > 0 && (Number(video.durationSec) || 0) <= 180;
      const ownTags = list(ov("tags"));
      const tags = ownTags.length ? ownTags : list(getAt(pkg, "/taxonomy/tags"));
      return {
        ...base,
        title,
        text,
        tags,
        hashtags: uniqCI(hashtagsIn(text)),
        pointers: { text: ovPtr("description"), title: ovPtr("title"), tags: ownTags.length ? ovPtr("tags") : "/taxonomy/tags" },
        usesFallbackText: !own.trim(),
        settings: { privacyStatus: setting("privacyStatus") ?? null, short },
        thumbnail,
        captions,
      };
    }
  }
}

/** 75 → "1:15", 3725 → "1:02:05": how YouTube writes chapter times. */
function clock(sec: number): string {
  const t = Math.max(0, Math.floor(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

function mimeFormat(mime: string): ImageFormat {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return "jpeg";
}

/**
 * The platform copies a draft needs: one per (asset × variant) across the chosen platforms.
 * Items a platform can't take, or whose plan already failed (too long, wrong shape), are left out;
 * the validators report those.
 */
export function requiredVariants(pkg: unknown, platforms: PlatformId[]): Array<{ assetId: string; variant: string }> {
  const out = new Map<string, { assetId: string; variant: string }>();
  for (const p of platforms) {
    for (const m of renderPost(pkg, p).media) {
      if (!m.assetId || !m.variant || !m.plan?.ok) continue;
      out.set(`${m.assetId}|${m.variant}`, { assetId: m.assetId, variant: m.variant });
    }
    const thumb = p === "youtube" ? renderPost(pkg, p).thumbnail : null;
    if (thumb?.plan?.ok) out.set(`${thumb.assetId}|${thumb.variant}`, { assetId: thumb.assetId, variant: thumb.variant });
  }
  return [...out.values()];
}
