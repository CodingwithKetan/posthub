import type { UtmRender } from "../utm";
import { PLATFORM_RULES, type TextLimit } from "../platform-rules";
import { PLATFORM_INFO, type PlatformId } from "../platforms";
import { graphemeLength, measure } from "../text/length";
import { getAt } from "../content-package/pointer";
import { formatBytes } from "./media-specs";
import { packageLanguages, renderPost, type RenderOptions, type RenderedPost } from "./render";
import { templateProblem } from "./whatsapp";
import { escapeLittleText } from "./linkedin";

/**
 * Per-platform checks, run on the rendered post (what will really be sent), so appended
 * hashtags and alt-text captions are counted too.
 *   error    publishing is blocked until it's fixed
 *   warning  allowed, but probably not what you want
 *   info     what will happen (a crop, a note about the platform)
 * Messages read like "Instagram caption is 2,310/2,200 characters".
 */
export type Severity = "error" | "warning" | "info";

export type Finding = {
  platform: PlatformId;
  language: string;
  severity: Severity;
  code: string;
  message: string;
  /** Where to fix it. Absent when nothing in the package can fix it (a platform note). */
  pointer?: string;
  count?: number;
  max?: number;
};

export type AltTextPolicy = "block" | "warn";
export type CheckOptions = RenderOptions & { altPolicy: AltTextPolicy };

const n = (x: number) => x.toLocaleString("en-US");
const unit = (mode: TextLimit["mode"]) => (mode === "utf8Bytes" ? "bytes" : "characters");

/** YouTube counts tags with a comma between each, and quotes around tags that contain spaces. */
export function youtubeTagsLength(tags: string[]): number {
  if (!tags.length) return 0;
  return tags.reduce((sum, t) => sum + graphemeLength(t) + (/\s/.test(t) ? 2 : 0), 0) + (tags.length - 1);
}

export function checkPost(pkg: unknown, platform: PlatformId, opts: CheckOptions): { post: RenderedPost; findings: Finding[] } {
  const post = renderPost(pkg, platform, opts);
  const name = PLATFORM_INFO[platform].name;
  const rules = PLATFORM_RULES[platform];
  const out: Finding[] = [];
  const add = (f: Omit<Finding, "platform" | "language">) => out.push({ platform, language: post.language, ...f });

  // ---------- main text length ----------
  const limit = post.media.length > 0 && rules.mainText.withMediaLimit ? rules.mainText.withMediaLimit : rules.mainText.limit;
  const label = post.media.length > 0 && platform === "telegram" ? "caption" : rules.mainText.label.toLowerCase();
  // LinkedIn gets the text with a backslash before symbols like ( ) * _ @, and counts what it gets.
  const sent = platform === "linkedin" ? escapeLittleText(post.text) : post.text;
  const len = measure(sent, limit.mode);
  const escapes = platform === "linkedin" ? len - measure(post.text, limit.mode) : 0;
  if (len > limit.max) {
    add({
      severity: "error",
      code: "text_too_long",
      message: `${name} ${label} is ${n(len)}/${n(limit.max)} ${unit(limit.mode)}${escapes > 0 ? `, counting the ${n(escapes)} backslash${escapes === 1 ? "" : "es"} LinkedIn needs before symbols like ( ) * _ @` : ""}${post.usesFallbackText && platform !== "medium" ? ". It uses the main body; write a shorter one for " + name : ""}.`,
      pointer: post.pointers.text,
      count: len,
      max: limit.max,
    });
  } else if (limit.warnAbove && len - escapes > limit.warnAbove && limit.note) {
    const shown = len - escapes;
    add({ severity: "info", code: "text_long", message: `${limit.note}. This ${label} is ${n(shown)}.`, pointer: post.pointers.text, count: shown, max: limit.warnAbove });
  }
  if (platform === "telegram" && post.media.length > 0 && rules.mainText.limit.max > limit.max && len > limit.max) {
    // Already an error above; say what the way out is.
    add({ severity: "info", code: "telegram_caption_hint", message: `Telegram allows ${n(rules.mainText.limit.max)} characters in a text message but only ${n(limit.max)} under a photo or video.` });
  }

  // ---------- nothing to post ----------
  const needsText = platform !== "instagram" && platform !== "youtube" && platform !== "whatsapp";
  if (needsText && !post.text.trim() && post.media.length === 0) {
    add({ severity: "error", code: "empty", message: `Nothing to post on ${name}: write the body or add media.`, pointer: post.pointers.text });
  }

  // ---------- hashtags ----------
  const tagCount = post.hashtags.length;
  const [recLo, recHi] = rules.hashtags.recommended;
  if (platform === "instagram") {
    if (tagCount > rules.hashtags.max) {
      add({ severity: "error", code: "hashtags_too_many", message: `Instagram allows ${rules.hashtags.max} hashtags; this post has ${tagCount}.`, pointer: post.pointers.hashtags, count: tagCount, max: rules.hashtags.max });
    } else if (tagCount > recHi) {
      add({ severity: "warning", code: "hashtags_many", message: `${tagCount} hashtags. ${recLo}–${recHi} usually work best on Instagram.`, pointer: post.pointers.hashtags, count: tagCount, max: recHi });
    } else if (tagCount < recLo) {
      add({ severity: "info", code: "hashtags_few", message: `${tagCount === 0 ? "No hashtags" : `Only ${tagCount} hashtag${tagCount === 1 ? "" : "s"}`}. ${recLo}–${recHi} usually help people find the post.`, pointer: post.pointers.hashtags });
    }
  } else if (platform === "youtube") {
    if (tagCount > 15) {
      add({ severity: "error", code: "hashtags_too_many", message: `YouTube ignores every hashtag in a description with more than 15; this one has ${tagCount}.`, pointer: post.pointers.text, count: tagCount, max: 15 });
    } else if (tagCount !== 3) {
      add({ severity: "info", code: "hashtags_youtube", message: `${tagCount} hashtag${tagCount === 1 ? "" : "s"} in the description. Three is the usual choice; YouTube shows them above the title.`, pointer: post.pointers.text });
    }
  } else if (platform !== "medium" && tagCount > rules.hashtags.max) {
    add({ severity: "warning", code: "hashtags_many", message: `${tagCount} hashtags on ${name}. Up to ${rules.hashtags.max} is plenty; more looks like spam.`, pointer: post.pointers.text, count: tagCount, max: rules.hashtags.max });
  }

  // ---------- platform specifics ----------
  if (platform === "instagram") {
    if (post.media.length === 0) add({ severity: "error", code: "media_required", message: "Instagram needs at least one photo or video." });
    if (post.format === "carousel" && post.media.length > 20) add({ severity: "error", code: "media_too_many", message: `An Instagram carousel holds up to 20 items; this post has ${post.media.length}.` });
    if (post.format === "story" && post.media.length > 1) add({ severity: "error", code: "media_too_many", message: "A Story is one photo or video. Remove the others, or post as a carousel." });
    if (post.format === "story" && post.text.trim()) add({ severity: "info", code: "story_caption", message: "Stories don't show captions; the text isn't posted." });
    if (/https?:\/\/\S+/.test(post.text)) add({ severity: "warning", code: "link_not_clickable", message: "Links in Instagram captions aren't clickable. Say “link in bio” instead.", pointer: post.pointers.text });
  }
  if (platform === "facebook") {
    const videos = post.media.filter((m) => m.type === "video").length;
    if (videos > 1) add({ severity: "error", code: "media_one_video", message: `A Facebook post takes one video; this one has ${videos}. Post them separately.` });
    else if (videos === 1 && post.media.length > 1) {
      add({ severity: "warning", code: "media_video_only", message: "Facebook can’t mix a video with photos in one post. Only the video is posted; the photos are left out." });
    }
  }
  if (platform === "linkedin") {
    const videos = post.media.filter((m) => m.type === "video").length;
    const images = post.media.filter((m) => m.type === "image").length;
    if (videos > 1) add({ severity: "error", code: "media_one_video", message: `A LinkedIn post takes one video; this one has ${videos}. Post them separately.` });
    else if (videos === 1 && images > 0) {
      add({ severity: "warning", code: "media_video_only", message: `LinkedIn can’t mix a video with images in one post. Only the video is posted; ${images === 1 ? "the image is" : `the ${images} images are`} left out.` });
    }
    if (!videos && images > 20) add({ severity: "error", code: "media_too_many", message: `A LinkedIn post holds up to 20 images; this one has ${images}.` });
    if (post.format === "link") {
      add({ severity: "info", code: "linkedin_link_card", message: "LinkedIn shows a card for the link with the page’s title, description and image. PostHub reads them from the page when posting." });
    }
  }
  if (platform === "telegram" && post.media.length > 10) {
    add({ severity: "error", code: "media_too_many", message: `A Telegram album holds up to 10 items; this post has ${post.media.length}.` });
  }
  if (platform === "whatsapp") checkWhatsApp(post, opts, add);
  if (platform === "medium") {
    if (!post.title) add({ severity: "error", code: "title_missing", message: "Medium needs a title.", pointer: post.pointers.title });
    else if (graphemeLength(post.title) > rules.title!.max) {
      const tl = graphemeLength(post.title);
      add({ severity: "error", code: "title_too_long", message: `Medium title is ${n(tl)}/${n(rules.title!.max)} characters.`, pointer: post.pointers.title, count: tl, max: rules.title!.max });
    }
    if (!post.text.trim()) add({ severity: "error", code: "body_missing", message: "Medium needs a story body.", pointer: post.pointers.text });
    if (post.media.some((m) => m.type === "video")) add({ severity: "info", code: "video_unsupported", message: "Medium can't host video. Videos are left out; add a link to them in the text instead." });
    const max = rules.tags!.maxCount;
    const maxLen = rules.tags!.maxLength!;
    if (post.tags.length > max) add({ severity: "error", code: "tags_too_many", message: `Medium takes up to ${max} tags; this story has ${post.tags.length}.`, pointer: post.pointers.tags, count: post.tags.length, max });
    for (const t of post.tags) {
      const l = graphemeLength(t);
      if (l > maxLen) add({ severity: "error", code: "tag_too_long", message: `Medium tag “${t}” is ${l}/${maxLen} characters.`, pointer: post.pointers.tags, count: l, max: maxLen });
    }
  }
  if (platform === "youtube") {
    const videos = post.media.filter((m) => m.type === "video");
    if (videos.length === 0) add({ severity: "error", code: "media_required", message: "YouTube needs a video." });
    if (videos.length > 1) add({ severity: "warning", code: "media_one_video", message: `One video per YouTube post; only the first of ${videos.length} is uploaded.` });
    const title = rules.title!;
    const tl = measure(post.title, title.mode);
    if (!post.title) add({ severity: "error", code: "title_missing", message: "YouTube needs a title.", pointer: post.pointers.title });
    else if (tl > title.max) add({ severity: "error", code: "title_too_long", message: `YouTube title is ${n(tl)}/${n(title.max)} characters.`, pointer: post.pointers.title, count: tl, max: title.max });
    else if (title.warnAbove && tl > title.warnAbove) add({ severity: "warning", code: "title_long", message: `YouTube title is ${tl} characters; past ${title.warnAbove} it gets cut off in search and on phones.`, pointer: post.pointers.title, count: tl, max: title.warnAbove });
    if (/[<>]/.test(post.title)) add({ severity: "error", code: "invalid_chars", message: "YouTube titles can't contain < or >.", pointer: post.pointers.title });
    if (/[<>]/.test(post.text)) add({ severity: "error", code: "invalid_chars", message: "YouTube descriptions can't contain < or >.", pointer: post.pointers.text });
    const total = youtubeTagsLength(post.tags);
    if (total > 500) add({ severity: "error", code: "tags_total", message: `YouTube tags are ${total}/500 characters together (commas, and quotes around tags with spaces, count too).`, pointer: post.pointers.tags, count: total, max: 500 });
    if (post.tags.some((t) => /[<>,]/.test(t))) add({ severity: "error", code: "invalid_chars", message: "YouTube tags can't contain commas, < or >.", pointer: post.pointers.tags });
    const primary = String(getAt(pkg, "/seo/primaryKeyword") ?? "").trim().toLowerCase();
    if (primary && post.tags.length && post.tags[0]!.trim().toLowerCase() !== primary) {
      add({ severity: "warning", code: "primary_keyword_first", message: `Put the primary keyword “${primary}” first in the YouTube tags.`, pointer: post.pointers.tags });
    }
    if (getAt(pkg, "/disclosure/aiGenerated") === true) add({ severity: "info", code: "ai_label", message: "Will be marked as altered or synthetic content on YouTube." });

    // Thumbnail
    const thumbPtr = "/platformOverrides/youtube/thumbnailAssetId";
    const th = post.thumbnail;
    if (th?.missing) add({ severity: "error", code: "thumbnail_missing", message: "The chosen YouTube thumbnail is no longer in this post. Pick another image, or use a frame from the video.", pointer: thumbPtr });
    else if (th?.plan && !th.plan.ok) add({ severity: "error", code: `thumbnail_${th.plan.code}`, message: `YouTube thumbnail: ${th.plan.message}`, pointer: thumbPtr });
    else if (th?.plan?.ok) for (const note of th.plan.notes) add({ severity: "info", code: "thumbnail_change", message: `YouTube thumbnail: ${note}` });
    const otherImages = post.media.filter((m) => m.type === "image" && m.assetId !== th?.assetId).length;
    if (otherImages) {
      add({ severity: "info", code: "images_not_posted", message: `YouTube takes only the video. ${otherImages === 1 ? "The photo isn’t" : `${otherImages} photos aren’t`} posted there${th ? "" : "; one can be the video’s thumbnail"}.` });
    }

    // Captions
    const caps = post.captions ?? [];
    const seenCap = new Set<string>();
    for (const c of caps) {
      const k = `${c.language.toLowerCase()}|${c.name.toLowerCase()}`;
      if (seenCap.has(k)) add({ severity: "error", code: "captions_duplicate", message: `Two caption files are both ${c.language}${c.name ? ` “${c.name}”` : ""}. YouTube keeps one track per language and name.` });
      seenCap.add(k);
    }
    if (caps.length) add({ severity: "info", code: "captions_added", message: `${caps.length} caption file${caps.length === 1 ? "" : "s"} (${caps.map((c) => c.language).join(", ")}) will be added after the upload.` });

    // Chapters
    const chapters = (getAt(pkg, "/platformOverrides/youtube/chapters") ?? []) as Array<{ startSec: number; title: string }>;
    if (Array.isArray(chapters) && chapters.length) {
      const starts = chapters.map((c) => c.startSec).sort((a, b) => a - b);
      const dur = videos[0]?.durationSec ?? 0;
      const problem =
        starts[0] !== 0
          ? "the first must start at 0:00"
          : chapters.length < 3
            ? "there must be at least 3"
            : starts.some((t, i) => i > 0 && t - starts[i - 1]! < 10)
              ? "each must be at least 10 seconds long"
              : dur && starts.some((t) => t >= dur)
                ? "one starts after the video ends"
                : null;
      if (problem) add({ severity: "warning", code: "chapters_ignored", message: `YouTube won’t show these chapters: ${problem}.`, pointer: "/platformOverrides/youtube/chapters" });
    }

    // What YouTube will make of the video
    const v = videos[0];
    if (post.settings.short === true) add({ severity: "info", code: "youtube_short", message: "Vertical and 3 minutes or shorter: YouTube shows it as a Short." });
    if (v?.durationSec && v.durationSec > 15 * 60) {
      add({ severity: "info", code: "youtube_long", message: "Videos over 15 minutes need a verified YouTube channel (phone verification in YouTube Studio)." });
    }
  }
  if ((platform === "facebook" || platform === "instagram") && getAt(pkg, "/disclosure/aiGenerated") === true) {
    add({ severity: "info", code: "ai_label_reminder", message: `${name} applies its own “AI info” label; the API has no field for it. Mention it in the text if your policy requires.` });
  }

  // ---------- media ----------
  const shown = new Set<string>();
  for (const [i, m] of post.media.entries()) {
    const which = post.media.length > 1 ? `${m.type === "video" ? "Video" : "Image"} ${i + 1}` : m.type === "video" ? "The video" : "The image";
    if (!m.target) {
      if (platform === "youtube" && m.type === "image") continue; // said once above (thumbnail or not posted)
      if (platform === "medium" && m.type === "video") continue; // said once above
      if (platform === "whatsapp") continue; // said once in the WhatsApp checks
      if (platform === "linkedin") continue; // said once above (images next to a video)
      add({ severity: "warning", code: "media_unsupported", message: `${which} can't be posted on ${name} and is left out.` });
      continue;
    }
    if (m.plan && !m.plan.ok) add({ severity: "error", code: `media_${m.plan.code}`, message: `${which}: ${m.plan.message}` });
    if (m.plan?.ok) {
      for (const note of m.plan.notes) {
        const key = `${note}`;
        if (shown.has(key) && post.media.length > 1) continue;
        shown.add(key);
        add({ severity: "info", code: "media_change", message: `${which} for ${name}: ${note}` });
      }
    }
    // Alt text: the platform has a place for it, and it's missing.
    if (m.type === "image" && !m.decorative && !m.altText && (m.alt === "field" || m.alt === "markdown")) {
      add({
        severity: opts.altPolicy === "block" ? "error" : "warning",
        code: "alt_missing",
        message: `${which} has no alt text, and ${name} shows it to people using screen readers.`,
        pointer: m.altPointer,
      });
    }
  }
  if (platform === "instagram" && (post.format === "reel" || post.format === "story") && post.media.some((m) => m.type === "image" && m.altText)) {
    add({ severity: "info", code: "alt_not_sent", message: `Instagram doesn't take alt text for ${post.format === "reel" ? "Reels" : "Stories"}; it isn't sent.` });
  }
  if (platform === "telegram" && post.media.some((m) => m.type === "image" && m.altText && m.alt === "unsupported")) {
    add({ severity: "info", code: "alt_caption_option", message: `${name} has no alt-text field. Turn on “Add image descriptions to the caption” to include them.` });
  }
  return { post, findings: out };
}

const WA_TEMPLATE = "/platformOverrides/whatsapp/template";

function checkWhatsApp(post: RenderedPost, opts: CheckOptions, add: (f: Omit<Finding, "platform" | "language">) => void) {
  const wa = post.whatsapp!;
  if (!wa.listIds.length) add({ severity: "error", code: "whatsapp_no_lists", message: "Pick who receives it on WhatsApp: at least one contact list.", pointer: "/platformOverrides/whatsapp/listIds" });
  if (!wa.template) {
    add({ severity: "error", code: "whatsapp_no_template", message: "Pick a WhatsApp template. Messages to contacts can only be approved templates.", pointer: WA_TEMPLATE });
    return;
  }
  const def = wa.def;
  if (!def) {
    // null: the account was checked and has no such template. undefined: not looked up (no account yet).
    if (opts.whatsappTemplate === null) {
      add({ severity: "error", code: "whatsapp_template_missing", message: `This number has no template “${wa.template.name}” (${wa.template.language}). Refresh its templates, or pick another.`, pointer: WA_TEMPLATE });
    }
    return;
  }
  const problem = templateProblem(def);
  if (problem) add({ severity: "error", code: "whatsapp_template_unusable", message: problem, pointer: WA_TEMPLATE });

  for (const p of wa.params) {
    const where = p.component === "button" ? p.label : p.component === "header" ? `Header variable {{${p.key}}}` : `Variable {{${p.key}}}`;
    if (!p.source) add({ severity: "error", code: "whatsapp_variable_unmapped", message: `${where} has nothing to fill it. Pick a field, a fixed text or the contact’s name.`, pointer: WA_TEMPLATE });
    else if (p.source === "contact" && !p.fallback) add({ severity: "error", code: "whatsapp_fallback_missing", message: `${where} uses the contact’s name. Add a fallback (like “there”) for contacts without one.`, pointer: WA_TEMPLATE });
    else if (!p.value) add({ severity: "error", code: "whatsapp_variable_empty", message: `${where} would be empty${p.pointer ? `: the field it takes is empty` : ""}. WhatsApp refuses empty variables.`, pointer: p.pointer ?? WA_TEMPLATE });
    else if (p.cleaned) add({ severity: "info", code: "whatsapp_variable_cleaned", message: `${where}: line breaks are sent as spaces. WhatsApp doesn’t allow them inside a variable.`, pointer: p.pointer ?? WA_TEMPLATE });
  }
  const headerLen = graphemeLength(wa.headerText);
  if (headerLen > 60) add({ severity: "error", code: "whatsapp_header_too_long", message: `WhatsApp header is ${headerLen}/60 characters.`, pointer: WA_TEMPLATE, count: headerLen, max: 60 });
  for (const b of wa.buttons) {
    if (b.url && b.url.length > 2000) add({ severity: "error", code: "whatsapp_url_too_long", message: `The link of “${b.text}” is ${n(b.url.length)}/2,000 characters.`, pointer: WA_TEMPLATE });
  }

  const hf = def.header?.format;
  const media = post.media.find((m) => m.id === wa.headerMediaId);
  if ((hf === "IMAGE" || hf === "VIDEO") && !media) {
    add({ severity: "error", code: "whatsapp_header_media_missing", message: `Template “${def.name}” starts with ${hf === "IMAGE" ? "an image" : "a video"}. Add one to the post.` });
  }
  const left = post.media.filter((m) => m.id !== wa.headerMediaId).length;
  if (left) {
    add({
      severity: "info",
      code: "whatsapp_media_left_out",
      message: hf === "IMAGE" || hf === "VIDEO" ? `Only the first ${hf === "IMAGE" ? "image" : "video"} goes with the template; ${left === 1 ? "the other item isn’t" : `${left} other items aren’t`} sent.` : `This template has no image or video header, so the post’s media isn’t sent.`,
    });
  }
  if (def.category === "MARKETING" || def.category === "UTILITY") {
    add({ severity: "info", code: "whatsapp_pricing", message: `A ${def.category.toLowerCase()} template: Meta charges for each message delivered, at its rate for the recipient’s country.` });
  }
}

/** Every chosen platform, in every language the package has. */
export function checkDraft(pkg: unknown, platforms: PlatformId[], opts: Omit<CheckOptions, "language" | "utm"> & { utm?: (platform: PlatformId) => UtmRender | null }): Finding[] {
  const { all } = packageLanguages(pkg);
  const out: Finding[] = [];
  const seen = new Set<string>();
  // The same finding in every language (a missing photo, a crop) is reported once, for the primary language.
  for (const language of all) {
    for (const p of platforms) {
      for (const f of checkPost(pkg, p, { ...opts, utm: opts.utm?.(p) ?? null, language }).findings) {
        const key = `${f.platform}|${f.code}|${f.pointer ?? ""}|${f.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(f);
      }
    }
  }
  return out;
}

export const blocking = (fs: Finding[]) => fs.filter((f) => f.severity === "error");

/** Convenience for the UI: formats limits as "2,310/2,200 characters". */
export const describeLimit = (count: number, max: number, mode: TextLimit["mode"]) => `${n(count)}/${n(max)} ${unit(mode)}`;
export { formatBytes };
