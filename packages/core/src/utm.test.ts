import { describe, expect, it } from "vitest";
import { renderPost, tagText, tagUrl, UtmSettingsInput, UTM_DEFAULTS, utmCampaign, utmFor, type UtmRender, type WhatsAppTemplateDef } from "./index";

const utm: UtmRender = { domains: ["kulhadcafe.in"], source: "telegram", medium: "social", content: "kulhadcafe" };
const Q = "utm_source=telegram&utm_medium=social&utm_campaign=chai&utm_content=kulhadcafe";

describe("tagUrl", () => {
  it("tags own domains and their subdomains, keeping query and fragment", () => {
    expect(tagUrl("https://kulhadcafe.in/menu", utm, "chai")).toBe(`https://kulhadcafe.in/menu?${Q}`);
    expect(tagUrl("https://www.kulhadcafe.in/menu?x=1#top", utm, "chai")).toBe(`https://www.kulhadcafe.in/menu?x=1&${Q}#top`);
    expect(tagUrl("https://shop.kulhadcafe.in/", utm, "chai")).toBe(`https://shop.kulhadcafe.in/?${Q}`);
  });
  it("leaves other sites, look-alikes and already-tagged links alone", () => {
    expect(tagUrl("https://example.com/a", utm, "chai")).toBe("https://example.com/a");
    expect(tagUrl("https://notkulhadcafe.in/a", utm, "chai")).toBe("https://notkulhadcafe.in/a");
    expect(tagUrl("https://kulhadcafe.in.evil.com/a", utm, "chai")).toBe("https://kulhadcafe.in.evil.com/a");
    expect(tagUrl("https://kulhadcafe.in/a?UTM_SOURCE=mail", utm, "chai")).toBe("https://kulhadcafe.in/a?UTM_SOURCE=mail");
    expect(tagUrl("mailto:hi@kulhadcafe.in", utm, "chai")).toBe("mailto:hi@kulhadcafe.in");
  });
  it("encodes values", () => {
    expect(tagUrl("https://kulhadcafe.in", { ...utm, content: undefined, source: "news letter" }, "a&b")).toBe("https://kulhadcafe.in/?utm_source=news+letter&utm_medium=social&utm_campaign=a%26b".replace("in/?", "in?"));
  });
});

describe("tagText", () => {
  it("tags links in prose without eating punctuation", () => {
    expect(tagText("Menu: https://kulhadcafe.in/menu. See you!", utm, "chai")).toBe(`Menu: https://kulhadcafe.in/menu?${Q}. See you!`);
  });
  it("tags Markdown links but not Markdown images", () => {
    const md = "[menu](https://kulhadcafe.in/menu) ![chai](https://kulhadcafe.in/m/abc?e=1&s=2)";
    expect(tagText(md, utm, "chai")).toBe(`[menu](https://kulhadcafe.in/menu?${Q}) ![chai](https://kulhadcafe.in/m/abc?e=1&s=2)`);
  });
  it("writes &amp; in HTML", () => {
    const html = '<a href="https://kulhadcafe.in/a?x=1&amp;y=2">menu</a>';
    expect(tagText(html, utm, "chai", { html: true })).toBe(`<a href="https://kulhadcafe.in/a?x=1&amp;y=2&amp;${Q.replace(/&/g, "&amp;")}">menu</a>`);
  });
});

describe("utmFor", () => {
  it("is off without domains, when disabled, or for an account that opted out", () => {
    expect(utmFor(UTM_DEFAULTS, "telegram")).toBeNull();
    expect(utmFor({ ...UTM_DEFAULTS, domains: ["a.in"], enabled: false }, "telegram")).toBeNull();
    expect(utmFor({ ...UTM_DEFAULTS, domains: ["a.in"] }, "telegram", { handle: "@x", utm: { off: true } })).toBeNull();
  });
  it("uses the platform's rule, the account's handle, and account overrides", () => {
    const s = { ...UTM_DEFAULTS, domains: ["a.in"] };
    expect(utmFor(s, "youtube", { handle: "@Kulhad Kitchen" })).toEqual({ domains: ["a.in"], source: "youtube", medium: "social", content: "kulhad-kitchen" });
    expect(utmFor({ ...s, content: "none" }, "youtube", { handle: "@k" })).toEqual({ domains: ["a.in"], source: "youtube", medium: "social" });
    expect(utmFor(s, "facebook", { handle: null, displayName: "Kulhad Café", utm: { source: "fb", medium: "", content: "page-1" } })).toEqual({ domains: ["a.in"], source: "fb", medium: "social", content: "page-1" });
  });
  it("settings input cleans domains", () => {
    const r = UtmSettingsInput.safeParse({ ...UTM_DEFAULTS, domains: ["https://www.KulhadCafe.in/menu"] });
    expect(r.success && r.data.domains).toEqual(["kulhadcafe.in"]);
    expect(UtmSettingsInput.safeParse({ ...UTM_DEFAULTS, domains: ["not a domain"] }).success).toBe(false);
  });
});

const pkg = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  core: { topic: "Chai", language: "en", tone: "", audience: "", canonicalUrl: "https://kulhadcafe.in/blog/chai", utmCampaign: "monsoon-menu" },
  text: { title: "Chai at dawn", subtitle: "", shortSummary: "", body: "Read [the menu](https://kulhadcafe.in/menu) or https://example.com/x", callToAction: "" },
  seo: { metaDescription: "", slug: "", primaryKeyword: "", keywords: [] },
  taxonomy: { tags: [], hashtags: [], category: "", topics: [] },
  media: [],
  disclosure: { aiGenerated: false, sponsored: false, madeForKids: false },
  platformOverrides: {},
  localizations: {},
  provenance: {},
  ...over,
});

describe("renderPost with UTM", () => {
  it("campaign: the post's own, then its slug, then its title", () => {
    expect(utmCampaign({ core: { utmCampaign: "x" }, seo: { slug: "y" } })).toBe("x");
    expect(utmCampaign({ seo: { slug: "y" }, text: { title: "Z z" } })).toBe("y");
    expect(utmCampaign({ text: { title: "Chai at Dawn!" } })).toBe("chai-at-dawn");
  });
  it("Telegram: HTML and text tagged, other sites not", () => {
    const r = renderPost(pkg(), "telegram", { utm });
    expect(r.html).toContain("https://kulhadcafe.in/menu?utm_source=telegram&amp;utm_medium=social&amp;utm_campaign=monsoon-menu");
    expect(r.html).toContain("https://example.com/x");
    expect(r.link).toBe("https://kulhadcafe.in/blog/chai?utm_source=telegram&utm_medium=social&utm_campaign=monsoon-menu&utm_content=kulhadcafe");
  });
  it("Medium: the body's links are tagged, the canonical link never", () => {
    const r = renderPost(pkg(), "medium", { utm: { ...utm, source: "medium" } });
    expect(r.markup).toContain("https://kulhadcafe.in/menu?utm_source=medium");
    expect(r.canonicalUrl).toBe("https://kulhadcafe.in/blog/chai");
  });
  it("without UTM settings nothing changes", () => {
    expect(renderPost(pkg(), "facebook", {}).text).toContain("https://kulhadcafe.in/menu");
    expect(renderPost(pkg(), "facebook", {}).text).not.toContain("utm_");
  });
  it("WhatsApp: URL buttons on an own domain get the query on their variable", () => {
    const def: WhatsAppTemplateDef = {
      id: "1",
      name: "t",
      language: "en",
      status: "APPROVED",
      category: "MARKETING",
      parameterFormat: "positional",
      header: null,
      body: "Hi {{1}}",
      footer: "",
      buttons: [{ type: "URL", text: "Read", url: "https://kulhadcafe.in/{{1}}" }],
      unsupported: [],
    };
    const p = pkg({
      platformOverrides: {
        whatsapp: {
          template: {
            name: "t",
            language: "en",
            variables: [
              { component: "body", key: "1", source: { kind: "literal", value: "see https://kulhadcafe.in/a" } },
              { component: "button", key: "0", source: { kind: "literal", value: "blog/chai" } },
            ],
          },
        },
      },
    });
    const r = renderPost(p, "whatsapp", { whatsappTemplate: def, utm: { ...utm, source: "whatsapp", content: undefined } });
    const btn = r.whatsapp!.params.find((x) => x.component === "button")!;
    expect(btn.value).toBe("blog/chai?utm_source=whatsapp&utm_medium=social&utm_campaign=monsoon-menu");
    expect(r.whatsapp!.buttons[0]!.url).toBe("https://kulhadcafe.in/blog/chai?utm_source=whatsapp&utm_medium=social&utm_campaign=monsoon-menu");
    expect(r.whatsapp!.body).toContain("https://kulhadcafe.in/a?utm_source=whatsapp");
  });
});
