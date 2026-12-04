import { describe, expect, it } from "vitest";
import {
  checkDraft,
  checkPost,
  convertMarkdown,
  hashtagsIn,
  instagramCarouselAspect,
  parseVariantKey,
  planImage,
  planVideo,
  renderPost,
  telegramVisibleText,
  variantKey,
  youtubeTagsLength,
  type CheckOptions,
  type VideoFacts,
} from "../index";

const IMG1 = "11111111-1111-4111-8111-111111111111";
const IMG2 = "22222222-2222-4222-8222-222222222222";
const VID = "33333333-3333-4333-8333-333333333333";
const ASSET = "aaaaaaaaaaaaaaaaaaaaaaaa";

const image = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  assetId: ASSET,
  type: "image",
  mimeType: "image/jpeg",
  width: 1080,
  height: 1080,
  altText: "A cup of ginger chai on a rainy windowsill",
  decorative: false,
  order: id === IMG1 ? 0 : 1,
  caption: "",
  title: "",
  description: "",
  ...extra,
});
const video = (extra: Record<string, unknown> = {}) => ({ id: VID, assetId: ASSET, type: "video", mimeType: "video/mp4", width: 1080, height: 1920, durationSec: 30, order: 0, caption: "", title: "", description: "", ...extra });

function pkg(over: { body?: string; title?: string; media?: unknown[]; overrides?: Record<string, unknown>; hashtags?: string[]; tags?: string[]; localizations?: Record<string, unknown>; primaryKeyword?: string; ai?: boolean } = {}) {
  return {
    schemaVersion: 1,
    core: { topic: "Monsoon menu", language: "en", tone: "", audience: "" },
    text: { title: over.title ?? "Monsoon menu", subtitle: "", shortSummary: "", body: over.body ?? "Hot chai is back.", callToAction: "" },
    seo: { metaDescription: "", slug: "", primaryKeyword: over.primaryKeyword ?? "", keywords: [] },
    taxonomy: { tags: over.tags ?? [], hashtags: over.hashtags ?? [], category: "", topics: [] },
    media: over.media ?? [],
    disclosure: { aiGenerated: over.ai ?? false, sponsored: false, madeForKids: false },
    platformOverrides: over.overrides ?? {},
    localizations: over.localizations ?? {},
    provenance: {},
  };
}
const opts = { altPolicy: "block" } satisfies CheckOptions;
const codes = (p: unknown, platform: Parameters<typeof checkPost>[1], o: CheckOptions = opts) => checkPost(p, platform, o).findings.map((f) => `${f.severity}:${f.code}`);
const find = (p: unknown, platform: Parameters<typeof checkPost>[1], code: string, o: CheckOptions = opts) => checkPost(p, platform, o).findings.find((f) => f.code === code);

describe("markdown conversion", () => {
  const md = "# Monsoon\n\n**Ginger chai** & _pakoras_ <script>x</script>\n\n- one\n- [Menu](https://example.com/menu)\n\nSee https://example.com";
  it("plain text keeps words, drops markup, writes links out", () => {
    expect(convertMarkdown(md, "plain")).toBe("Monsoon\n\nGinger chai & pakoras <script>x</script>\n\n• one\n• Menu (https://example.com/menu)\n\nSee https://example.com");
  });
  it("Telegram HTML escapes everything that isn't our own markup", () => {
    const html = convertMarkdown(md, "telegram");
    expect(html).toContain("<b>Ginger chai</b> &amp; <i>pakoras</i> &lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain('<a href="https://example.com/menu">Menu</a>');
    expect(html).not.toContain("<script>");
  });
  it("Telegram counts visible text, not tags", () => {
    expect(telegramVisibleText(convertMarkdown("**bold** & <x>", "telegram"))).toBe("bold & <x>");
  });
  it("WhatsApp uses its own markup", () => {
    expect(convertMarkdown("**Hot** _chai_ ~~old~~", "whatsapp")).toBe("*Hot* _chai_ ~old~");
  });
  it("quotes inside a link href are escaped for Telegram", () => {
    expect(convertMarkdown('[x](https://e.com/?a="b")', "telegram")).toContain('href="https://e.com/?a=&quot;b&quot;"');
  });
});

describe("hashtagsIn", () => {
  it.each([
    ["#Chai and #MonsoonMenu", ["Chai", "MonsoonMenu"]],
    ["#123 is not a tag, #2024Menu is", ["2024Menu"]],
    ["https://e.com/#section a#b", []],
    ["शुरू #चाय", ["चाय"]],
  ])("%s", (s, want) => expect(hashtagsIn(s)).toEqual(want));
});

describe("Instagram caption", () => {
  it("reports the count the way people expect: 2,310/2,200", () => {
    const f = find(pkg({ media: [image(IMG1)], overrides: { instagram: { caption: "a".repeat(2310) } } }), "instagram", "text_too_long");
    expect(f?.message).toBe("Instagram caption is 2,310/2,200 characters.");
    expect(f?.pointer).toBe("/platformOverrides/instagram/caption");
  });
  it("counts an emoji family as one character (graphemes)", () => {
    const fam = "👩‍👩‍👧‍👦";
    expect(codes(pkg({ media: [image(IMG1)], overrides: { instagram: { caption: fam.repeat(2200) } } }), "instagram")).not.toContain("error:text_too_long");
    expect(codes(pkg({ media: [image(IMG1)], overrides: { instagram: { caption: fam.repeat(2201) } } }), "instagram")).toContain("error:text_too_long");
  });
  it("counts appended hashtags towards the limit", () => {
    const p = pkg({ media: [image(IMG1)], overrides: { instagram: { caption: "a".repeat(2190), hashtags: ["MonsoonMenu"] } } });
    expect(find(p, "instagram", "text_too_long")?.count).toBe(2190 + 2 + 12);
  });
  it("puts hashtags in the first comment when asked, and then they don't count", () => {
    const p = pkg({ media: [image(IMG1)], overrides: { instagram: { caption: "a".repeat(2190), hashtags: ["MonsoonMenu"], hashtagPlacement: "first_comment" } } });
    const post = renderPost(p, "instagram");
    expect(post.firstComment).toBe("#MonsoonMenu");
    expect(post.text).toBe("a".repeat(2190));
    expect(codes(p, "instagram")).not.toContain("error:text_too_long");
  });
  it("does not repeat a hashtag already in the caption", () => {
    const post = renderPost(pkg({ media: [image(IMG1)], overrides: { instagram: { caption: "Chai time #chai", hashtags: ["Chai", "Monsoon"] } } }), "instagram");
    expect(post.text).toBe("Chai time #chai\n\n#Monsoon");
    expect(post.hashtags).toEqual(["chai", "Monsoon"]);
  });
  it("more than 30 hashtags is an error, 13 is a warning, 3 is a note", () => {
    const tags = (k: number) => Array.from({ length: k }, (_, i) => `Tag${String.fromCharCode(65 + (i % 26))}${i}`);
    expect(codes(pkg({ media: [image(IMG1)], hashtags: tags(31) }), "instagram")).toContain("error:hashtags_too_many");
    expect(codes(pkg({ media: [image(IMG1)], hashtags: tags(13) }), "instagram")).toContain("warning:hashtags_many");
    expect(codes(pkg({ media: [image(IMG1)], hashtags: tags(3) }), "instagram")).toContain("info:hashtags_few");
  });
  it("needs media, and says links aren't clickable", () => {
    expect(codes(pkg(), "instagram")).toContain("error:media_required");
    expect(codes(pkg({ media: [image(IMG1)], body: "Order at https://e.com" }), "instagram")).toContain("warning:link_not_clickable");
  });
});

describe("Telegram", () => {
  it("allows 4,096 UTF-16 units in a text message; an emoji is two", () => {
    expect(codes(pkg({ body: "😀".repeat(2048) }), "telegram")).not.toContain("error:text_too_long");
    const f = find(pkg({ body: "😀".repeat(2049) }), "telegram", "text_too_long");
    expect(f?.message).toContain("4,098/4,096 characters");
  });
  it("allows only 1,024 under a photo", () => {
    const f = find(pkg({ body: "a".repeat(1025), media: [image(IMG1)] }), "telegram", "text_too_long");
    expect(f?.message).toMatch(/^Telegram caption is 1,025\/1,024 characters/);
  });
  it("counts the visible text, not the HTML markup", () => {
    expect(codes(pkg({ body: `**${"a".repeat(1020)}**`, media: [image(IMG1)] }), "telegram")).not.toContain("error:text_too_long");
  });
  it("appends image descriptions to the caption only when turned on", () => {
    const off = renderPost(pkg({ media: [image(IMG1)] }), "telegram");
    expect(off.text).toBe("Hot chai is back.");
    const on = renderPost(pkg({ media: [image(IMG1)], overrides: { telegram: { appendAltTextToCaption: true } } }), "telegram");
    expect(on.text).toBe("Hot chai is back.\n\nImage: A cup of ginger chai on a rainy windowsill");
    expect(on.html).toContain("Image: A cup");
  });
  it("more than 5 hashtags is a warning, not an error", () => {
    expect(codes(pkg({ body: "#a1 #b1 #c1 #d1 #e1 #f1" }), "telegram")).toContain("warning:hashtags_many");
  });
});

describe("YouTube", () => {
  const yt = (o: Parameters<typeof pkg>[0] = {}) => pkg({ media: [video()], ...o });
  it("limits the description to 5,000 UTF-8 bytes", () => {
    expect(codes(yt({ overrides: { youtube: { description: "a".repeat(5000) } } }), "youtube")).not.toContain("error:text_too_long");
    expect(find(yt({ overrides: { youtube: { description: "a".repeat(4999) + "é" } } }), "youtube", "text_too_long")?.message).toBe("YouTube description is 5,001/5,000 bytes.");
  });
  it("Hindi uses 3 bytes a letter: 1,667 letters is over", () => {
    const f = find(yt({ overrides: { youtube: { description: "क".repeat(1667) } } }), "youtube", "text_too_long");
    expect(f?.count).toBe(5001);
  });
  it("an emoji is 4 bytes", () => {
    expect(find(yt({ overrides: { youtube: { description: "🙂".repeat(1251) } } }), "youtube", "text_too_long")?.count).toBe(5004);
  });
  it("warns past 60 title characters and blocks past 100", () => {
    expect(codes(yt({ title: "a".repeat(60) }), "youtube")).not.toContain("warning:title_long");
    expect(codes(yt({ title: "a".repeat(61) }), "youtube")).toContain("warning:title_long");
    expect(codes(yt({ title: "a".repeat(101) }), "youtube")).toContain("error:title_too_long");
    expect(codes(yt({ title: "🇮🇳".repeat(100) }), "youtube")).not.toContain("error:title_too_long");
  });
  it("rejects < and > in title and description", () => {
    expect(codes(yt({ title: "Chai <3" }), "youtube")).toContain("error:invalid_chars");
  });
  it("counts tags the way YouTube does: commas between, quotes around tags with spaces", () => {
    expect(youtubeTagsLength(["chai", "monsoon menu"])).toBe(4 + 1 + 12 + 2);
    const tags = Array.from({ length: 50 }, (_, i) => `tag number ${String(i).padStart(2, "0")}`); // 13 + 2 quotes each
    expect(youtubeTagsLength(tags)).toBe(50 * 15 + 49);
    expect(codes(yt({ tags }), "youtube")).toContain("error:tags_total");
  });
  it("wants the primary keyword first", () => {
    expect(codes(yt({ tags: ["tea", "masala chai"], primaryKeyword: "Masala chai" }), "youtube")).toContain("warning:primary_keyword_first");
    expect(codes(yt({ tags: ["masala chai", "tea"], primaryKeyword: "Masala chai" }), "youtube")).not.toContain("warning:primary_keyword_first");
  });
  it("needs a video; more than 15 hashtags turns them all off", () => {
    expect(codes(pkg(), "youtube")).toContain("error:media_required");
    const body = Array.from({ length: 16 }, (_, i) => `#t${String.fromCharCode(97 + i)}`).join(" ");
    expect(codes(yt({ body }), "youtube")).toContain("error:hashtags_too_many");
  });
});

describe("YouTube: thumbnail, captions, chapters, Shorts", () => {
  const CAP = "bbbbbbbbbbbbbbbbbbbbbbbb";
  const PIC = "dddddddddddddddddddddddd";
  const wide = (extra: Record<string, unknown> = {}) => video({ width: 1920, height: 1080, durationSec: 300, ...extra });
  it("a post image can be the thumbnail, cropped to 16:9; a removed one is an error", () => {
    const p = pkg({ media: [wide(), image(IMG1, { assetId: PIC, width: 1920, height: 1440 })], overrides: { youtube: { thumbnailAssetId: PIC } } });
    const r = renderPost(p, "youtube");
    expect(r.thumbnail).toMatchObject({ assetId: PIC, missing: false, variant: "youtube.thumbnail" });
    expect(r.media.map((m) => m.type)).toEqual(["video", "image"]);
    expect(codes(p, "youtube")).toContain("info:thumbnail_change");
    expect(codes(p, "youtube")).not.toContain("info:images_not_posted");
    const more = pkg({ media: [wide(), image(IMG1, { assetId: PIC, width: 1920, height: 1440 }), image(IMG2, { assetId: "eeeeeeeeeeeeeeeeeeeeeeee" })], overrides: { youtube: { thumbnailAssetId: PIC } } });
    expect(find(more, "youtube", "images_not_posted")?.message).toBe("YouTube takes only the video. The photo isn’t posted there.");
    const gone = pkg({ media: [wide()], overrides: { youtube: { thumbnailAssetId: "cccccccccccccccccccccccc" } } });
    expect(codes(gone, "youtube")).toContain("error:thumbnail_missing");
  });
  it("a thumbnail narrower than 640 px is enlarged, with a warning that it may look soft", () => {
    const p = pkg({ media: [wide(), image(IMG1, { assetId: PIC, width: 600, height: 400 })], overrides: { youtube: { thumbnailAssetId: PIC } } });
    expect(checkPost(p, "youtube", opts).findings.filter((f) => f.code === "thumbnail_change").map((f) => f.message).join(" ")).toMatch(/enlarged to 640 px/);
  });
  it("caption files: listed, and one per language and name", () => {
    const one = pkg({ media: [wide({ captions: [{ assetId: CAP, format: "srt", language: "en" }] })] });
    expect(renderPost(one, "youtube").captions).toEqual([{ assetId: CAP, format: "srt", language: "en", name: "" }]);
    expect(find(one, "youtube", "captions_added")?.message).toMatch(/1 caption file \(en\)/);
    const two = pkg({ media: [wide({ captions: [{ assetId: CAP, format: "srt", language: "en" }, { assetId: CAP, format: "vtt", language: "en" }] })] });
    expect(codes(two, "youtube")).toContain("error:captions_duplicate");
  });
  it("chapters become timestamps in the description, when YouTube would show them", () => {
    const chapters = [{ startSec: 0, title: "Intro" }, { startSec: 45, title: "Brewing" }, { startSec: 150, title: "Tasting" }];
    const p = pkg({ media: [wide()], overrides: { youtube: { chapters } } });
    expect(renderPost(p, "youtube").text).toBe("Hot chai is back.\n\n0:00 Intro\n0:45 Brewing\n2:30 Tasting");
    expect(codes(p, "youtube")).not.toContain("warning:chapters_ignored");
    const late = pkg({ media: [wide()], overrides: { youtube: { chapters: [{ startSec: 5, title: "A" }, { startSec: 45, title: "B" }, { startSec: 90, title: "C" }] } } });
    expect(codes(late, "youtube")).toContain("warning:chapters_ignored");
    const two = pkg({ media: [wide()], overrides: { youtube: { chapters: chapters.slice(0, 2) } } });
    expect(codes(two, "youtube")).toContain("warning:chapters_ignored");
  });
  it("vertical and up to 3 minutes is a Short; over 15 minutes needs a verified channel", () => {
    const short = pkg({ media: [video({ durationSec: 170 })] });
    expect(renderPost(short, "youtube").settings.short).toBe(true);
    expect(codes(short, "youtube")).toContain("info:youtube_short");
    expect(codes(pkg({ media: [video({ durationSec: 200 })] }), "youtube")).not.toContain("info:youtube_short");
    expect(codes(pkg({ media: [wide({ durationSec: 16 * 60 })] }), "youtube")).toContain("info:youtube_long");
  });
});

describe("Medium", () => {
  it("allows 5 tags of 25 characters", () => {
    expect(codes(pkg({ tags: ["a", "b", "c", "d", "e", "f"] }), "medium")).toContain("error:tags_too_many");
    expect(find(pkg({ tags: ["x".repeat(26)] }), "medium", "tag_too_long")?.message).toContain("26/25");
  });
  it("puts alt text in the Markdown image syntax", () => {
    const post = renderPost(pkg({ media: [image(IMG1, { altText: "Chai [hot]" })] }), "medium", { mediumImageUrl: (a, v) => `https://cdn/${a}/${v}` });
    expect(post.markup).toBe(`# Monsoon menu\n\n![Chai hot](https://cdn/${ASSET}/medium.image)\n\nHot chai is back.`);
  });
});

describe("alt text policy", () => {
  const noAlt = pkg({ media: [image(IMG1, { altText: "" })] });
  it("blocks on platforms with an alt field when the workspace says block", () => {
    expect(codes(noAlt, "facebook")).toContain("error:alt_missing");
    expect(codes(noAlt, "instagram")).toContain("error:alt_missing");
    expect(codes(noAlt, "medium")).toContain("error:alt_missing");
    expect(find(noAlt, "facebook", "alt_missing")?.pointer).toBe(`/media/${IMG1}/altText`);
  });
  it("only warns when the workspace says warn", () => {
    expect(codes(noAlt, "facebook", { altPolicy: "warn" })).toContain("warning:alt_missing");
  });
  it("doesn't ask on platforms without alt text, or for decorative images", () => {
    expect(codes(noAlt, "telegram")).not.toContain("error:alt_missing");
    expect(codes(noAlt, "whatsapp")).not.toContain("error:alt_missing");
    expect(codes(pkg({ media: [image(IMG1, { altText: "", decorative: true })] }), "facebook")).not.toContain("error:alt_missing");
  });
  it("Instagram Stories don't take alt text: no block, a note instead", () => {
    const p = pkg({ media: [image(IMG1)], overrides: { instagram: { format: "story" } } });
    expect(codes(p, "instagram")).toContain("info:alt_not_sent");
    expect(codes(pkg({ media: [image(IMG1, { altText: "" })], overrides: { instagram: { format: "story" } } }), "instagram")).not.toContain("error:alt_missing");
  });
});

describe("languages", () => {
  it("uses the localized platform text and falls back to the main one", () => {
    const p = pkg({ media: [image(IMG1)], overrides: { instagram: { caption: "English caption" } }, localizations: { hi: { platformOverrides: { instagram: { caption: "हिंदी कैप्शन" } } } } });
    expect(renderPost(p, "instagram", { language: "hi" }).text).toBe("हिंदी कैप्शन");
    expect(renderPost(p, "facebook", { language: "hi" }).text).toBe("Hot chai is back.");
  });
  it("reports a too-long localized text at the localized field", () => {
    const p = pkg({ media: [image(IMG1)], localizations: { hi: { platformOverrides: { instagram: { caption: "क".repeat(2201) } } } } });
    const f = checkDraft(p, ["instagram"], opts).find((x) => x.code === "text_too_long");
    expect(f).toMatchObject({ language: "hi", pointer: "/localizations/hi/platformOverrides/instagram/caption" });
  });
  it("reports language-independent findings once", () => {
    const p = pkg({ localizations: { hi: { text: { body: "नमस्ते" } } } });
    expect(checkDraft(p, ["instagram"], opts).filter((f) => f.code === "media_required")).toHaveLength(1);
  });
});

describe("image plans", () => {
  const jpeg = (width: number, height: number, sizeBytes = 500_000) => ({ width, height, format: "jpeg" as const, sizeBytes });
  it("crops a tall 9:16 photo to 4:5 for the Instagram feed, centred", () => {
    const p = planImage("instagram.image", jpeg(1080, 1920));
    expect(p.ok && p.crop).toEqual({ left: 0, top: 285, width: 1080, height: 1350 });
    expect(p.ok && p.notes[0]).toBe("Cropped from 9:16 to 4:5.");
  });
  it("crops a 3:1 panorama to 1.91:1 and keeps the focal point in view", () => {
    const p = planImage("instagram.image", jpeg(3000, 1000), { focal: { x: 0.9, y: 0.5 } });
    expect(p.ok && p.crop).toEqual({ left: 1090, top: 0, width: 1910, height: 1000 });
    expect(p.ok && [p.width, p.height]).toEqual([1440, 754]);
  });
  it("leaves a fitting JPEG alone", () => {
    const p = planImage("instagram.image", jpeg(1080, 1080));
    expect(p.ok && p.reencode).toBe(false);
  });
  it("converts PNG to JPEG for Instagram but keeps it for Telegram", () => {
    const png = { width: 800, height: 800, format: "png" as const, sizeBytes: 100_000 };
    expect(planImage("instagram.image", png)).toMatchObject({ format: "jpeg", reencode: true });
    expect(planImage("telegram.photo", png)).toMatchObject({ format: "png", reencode: false });
  });
  it("re-encodes when the file is over the size limit", () => {
    expect(planImage("whatsapp.image", jpeg(2000, 1500, 6 * 1024 * 1024))).toMatchObject({ reencode: true });
  });
  it("refuses shapes Telegram can't show", () => {
    expect(planImage("telegram.photo", jpeg(4200, 200))).toMatchObject({ ok: false, code: "unsupported_shape" });
  });
  it("crops a carousel to its first image's shape", () => {
    expect(instagramCarouselAspect({ width: 1080, height: 1920 })).toBeCloseTo(0.8);
    const post = renderPost(pkg({ media: [image(IMG1, { width: 1080, height: 1350 }), image(IMG2, { width: 1600, height: 900 })] }), "instagram");
    expect(post.format).toBe("carousel");
    expect(post.media[1]!.variant).toBe("instagram.image@0.8000");
    expect(parseVariantKey("instagram.image@0.8000")).toEqual({ target: "instagram.image", aspect: 0.8 });
    expect(parseVariantKey("../../etc")).toBeNull();
    expect(variantKey("telegram.photo")).toBe("telegram.photo");
  });
});

describe("video plans", () => {
  const facts = (o: Partial<VideoFacts> = {}): VideoFacts => ({ width: 1080, height: 1920, durationSec: 30, sizeBytes: 20_000_000, fps: 30, videoCodec: "h264", audioCodec: "aac", container: "mp4", bitrateKbps: 5000, ...o });
  it("passes a compatible Reel through without re-encoding", () => {
    expect(planVideo("instagram.reel", facts())).toMatchObject({ ok: true, transcode: false });
  });
  it("re-encodes HEVC and WebM", () => {
    expect(planVideo("instagram.reel", facts({ videoCodec: "hevc" }))).toMatchObject({ transcode: true });
    expect(planVideo("telegram.video", facts({ videoCodec: "vp9", audioCodec: "opus", container: "webm" }))).toMatchObject({ transcode: true });
  });
  it("fits a 2-minute video into WhatsApp's 16 MB by lowering the bitrate", () => {
    const p = planVideo("whatsapp.video", facts({ durationSec: 120, sizeBytes: 80_000_000 }));
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.transcode).toBe(true);
      expect(((p.videoKbps + p.audioKbps) * 1000 * 120) / 8).toBeLessThan(16 * 1024 * 1024);
      expect(Math.max(p.width, p.height)).toBeLessThanOrEqual(1280);
    }
  });
  it("says how long a video may be when it can't fit", () => {
    const p = planVideo("whatsapp.video", facts({ durationSec: 600 }));
    expect(p).toMatchObject({ ok: false, code: "too_large" });
    expect(!p.ok && p.message).toMatch(/Trim it to under 5 min 11 s/);
  });
  it("Reels must be 3 s to 15 min; Stories up to 60 s", () => {
    expect(planVideo("instagram.reel", facts({ durationSec: 2 }))).toMatchObject({ ok: false, code: "too_short" });
    expect(planVideo("instagram.story_video", facts({ durationSec: 61 }))).toMatchObject({ ok: false, code: "too_long" });
  });
  it("notes when a Reel isn't 9:16", () => {
    const p = planVideo("instagram.reel", facts({ width: 1920, height: 1080 }));
    expect(p.ok && p.notes.some((x) => x.startsWith("Not 9:16"))).toBe(true);
  });
  it("YouTube takes anything: metadata stripped, never re-encoded", () => {
    expect(planVideo("youtube.video", facts({ videoCodec: "prores", container: "mov", bitrateKbps: 150_000 }))).toMatchObject({ ok: true, transcode: false });
  });
});
