import { describe, expect, it } from "vitest";
import { checkPost, escapeLittleText, linkedinPostUrl, renderPost, requiredVariants, tagText, type CheckOptions } from "../index";

const IMG = (n: number) => `${String(n).padStart(8, "1")}-1111-4111-8111-111111111111`;
const VID = "33333333-3333-4333-8333-333333333333";
const ASSET = "aaaaaaaaaaaaaaaaaaaaaaaa";

const image = (n: number, extra: Record<string, unknown> = {}) => ({
  id: IMG(n),
  assetId: ASSET,
  type: "image",
  mimeType: "image/jpeg",
  width: 1200,
  height: 800,
  altText: `Photo ${n}`,
  decorative: false,
  order: n,
  ...extra,
});
const video = { id: VID, assetId: ASSET, type: "video", mimeType: "video/mp4", width: 1920, height: 1080, durationSec: 40, order: 0 };

const pkg = (over: { body?: string; media?: unknown[]; text?: string; link?: string; title?: string } = {}) => ({
  schemaVersion: 1,
  core: { topic: "Monsoon menu", language: "en", tone: "", audience: "", ...(over.link ? { canonicalUrl: over.link } : {}) },
  text: { title: over.title ?? "Monsoon menu", subtitle: "", shortSummary: "", body: over.body ?? "Hot chai is back.", callToAction: "" },
  seo: { metaDescription: "", slug: "", primaryKeyword: "", keywords: [] },
  taxonomy: { tags: [], hashtags: [], category: "", topics: [] },
  media: over.media ?? [],
  disclosure: { aiGenerated: false, sponsored: false, madeForKids: false },
  platformOverrides: over.text !== undefined ? { linkedin: { text: over.text } } : {},
  localizations: {},
  provenance: {},
});

const opts: CheckOptions = { altPolicy: "warn" };
const codes = (p: unknown) => checkPost(p, "linkedin", opts).findings.map((f) => f.code);

describe("escapeLittleText", () => {
  it("escapes every reserved character with a backslash", () => {
    expect(escapeLittleText("a|b{c}d@e[f]g(h)i<j>k\\l*m_n~o")).toBe("a\\|b\\{c\\}d\\@e\\[f\\]g\\(h\\)i\\<j\\>k\\\\l\\*m\\_n\\~o");
  });
  it("keeps hashtags as hashtags, and escapes a # that isn't one", () => {
    expect(escapeLittleText("Chai #Monsoon #चाय time")).toBe("Chai #Monsoon #चाय time");
    expect(escapeLittleText("C# and room #12 and a#b")).toBe("C\\# and room \\#12 and a\\#b");
    expect(escapeLittleText("#chai_time")).toBe("#chai\\_time");
  });
  it("leaves plain text, emoji and Hindi alone", () => {
    expect(escapeLittleText("Ginger chai ☕ अदरक वाली चाय, ₹40.")).toBe("Ginger chai ☕ अदरक वाली चाय, ₹40.");
  });
  it("escapes UTM underscores in links (LinkedIn shows them unescaped)", () => {
    const tagged = tagText("Menu: https://kulhad.in/menu", { domains: ["kulhad.in"], source: "linkedin", medium: "social" }, "monsoon");
    expect(escapeLittleText(tagged)).toContain("utm\\_source=linkedin");
  });
  it("builds the post's address from its URN", () => {
    expect(linkedinPostUrl("urn:li:share:7001")).toBe("https://www.linkedin.com/feed/update/urn:li:share:7001/");
  });
});

describe("LinkedIn rendering", () => {
  it("picks the format from the media and the link", () => {
    expect(renderPost(pkg(), "linkedin").format).toBe("text");
    expect(renderPost(pkg({ link: "https://kulhad.in/menu" }), "linkedin").format).toBe("link");
    expect(renderPost(pkg({ media: [image(1)] }), "linkedin").format).toBe("image");
    expect(renderPost(pkg({ media: [image(1), image(2)] }), "linkedin").format).toBe("multi_image");
    expect(renderPost(pkg({ media: [image(1), video] }), "linkedin").format).toBe("video");
  });
  it("uses its own text, else the body as plain text, with the account's signature and hashtags", () => {
    expect(renderPost(pkg({ body: "**Hot** chai is back." }), "linkedin").text).toBe("Hot chai is back.");
    const p = renderPost(pkg({ text: "Written for LinkedIn." }), "linkedin", { account: { signature: "— Kulhad Café", hashtags: ["Chai"] } });
    expect(p.text).toBe("Written for LinkedIn.\n\n— Kulhad Café\n\n#Chai");
    expect(p.usesFallbackText).toBe(false);
    expect(p.pointers.text).toBe("/platformOverrides/linkedin/text");
  });
  it("posts only the video when there are images too, and sends alt text for images", () => {
    const v = renderPost(pkg({ media: [image(1), video] }), "linkedin");
    expect(v.media.find((m) => m.type === "image")?.target).toBeNull();
    expect(v.media.find((m) => m.type === "video")?.target).toBe("linkedin.video");
    const i = renderPost(pkg({ media: [image(1)] }), "linkedin");
    expect(i.media[0]).toMatchObject({ target: "linkedin.image", alt: "field", altText: "Photo 1" });
  });
  it("asks for LinkedIn copies of the media", () => {
    expect(requiredVariants(pkg({ media: [image(1)] }), ["linkedin"])).toEqual([{ assetId: ASSET, variant: "linkedin.image" }]);
  });
});

describe("LinkedIn checks", () => {
  it("counts the text as sent, with its escapes", () => {
    const ok = "a".repeat(3000);
    expect(codes(pkg({ text: ok }))).not.toContain("text_too_long");
    const parens = `${"a".repeat(2990)}(${"b".repeat(8)})`; // 3,000 shown, 3,002 sent
    const f = checkPost(pkg({ text: parens }), "linkedin", opts).findings.find((x) => x.code === "text_too_long");
    expect(f?.message).toContain("3,002/3,000");
    expect(f?.message).toContain("2 backslashes");
  });
  it("notes when the text is cut behind “…more”, counting what people see", () => {
    const f = checkPost(pkg({ text: `${"word ".repeat(50)}(x)` }), "linkedin", opts).findings.find((x) => x.code === "text_long");
    expect(f?.count).toBe(253);
  });
  it("refuses a second video and more than 20 images; warns when images sit next to a video", () => {
    expect(codes(pkg({ media: [video, { ...video, id: "44444444-4444-4444-8444-444444444444", order: 1 }] }))).toContain("media_one_video");
    expect(codes(pkg({ media: Array.from({ length: 21 }, (_, i) => image(i + 1)) }))).toContain("media_too_many");
    const mixed = codes(pkg({ media: [image(1), image(2), video] }));
    expect(mixed).toContain("media_video_only");
    expect(mixed).not.toContain("media_unsupported");
  });
  it("needs something to post, says how link cards are made, and wants alt text", () => {
    expect(codes(pkg({ body: "" }))).toContain("empty");
    expect(codes(pkg({ link: "https://kulhad.in/menu" }))).toContain("linkedin_link_card");
    expect(codes(pkg({ media: [image(1, { altText: "" })] }))).toContain("alt_missing");
  });
});
