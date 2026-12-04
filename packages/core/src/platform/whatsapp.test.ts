import { describe, expect, it } from "vitest";
import { checkPost, cleanParam, ContentPackageSchema, markdownToHtml, formatPhone, normalizePhone, renderPost, templateProblem, templateSlots, type CheckOptions, type WhatsAppTemplateDef } from "../index";

const IMG = "11111111-1111-4111-8111-111111111111";
const LIST = "bbbbbbbbbbbbbbbbbbbbbbbb";

const def = (over: Partial<WhatsAppTemplateDef> = {}): WhatsAppTemplateDef => ({
  id: "t1",
  name: "new_post",
  language: "en_US",
  status: "APPROVED",
  category: "MARKETING",
  parameterFormat: "positional",
  header: { format: "IMAGE" },
  body: "Hi {{1}}, new on the menu: {{2}}. {{3}}",
  footer: "Reply STOP to unsubscribe",
  buttons: [{ type: "URL", text: "Read more", url: "https://kulhad.example/{{1}}" }, { type: "QUICK_REPLY", text: "Stop promotions" }],
  unsupported: [],
  ...over,
});

const image = { id: IMG, assetId: "aaaaaaaaaaaaaaaaaaaaaaaa", type: "image", mimeType: "image/jpeg", width: 1080, height: 1080, altText: "Chai", decorative: false, order: 0, caption: "", title: "", description: "" };

const pkg = (wa: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  core: { topic: "Monsoon", language: "en", tone: "", audience: "" },
  text: { title: "Ginger chai is back", subtitle: "", shortSummary: "Hot chai and pakoras\nall week", body: "Long body", callToAction: "" },
  seo: { metaDescription: "", slug: "", primaryKeyword: "", keywords: [] },
  taxonomy: { tags: [], hashtags: [], category: "", topics: [] },
  media: [image],
  disclosure: { aiGenerated: false, sponsored: false, madeForKids: false },
  platformOverrides: {
    whatsapp: {
      listIds: [LIST],
      template: {
        name: "new_post",
        language: "en_US",
        variables: [
          { component: "body", key: "1", source: { kind: "contact", field: "name", fallback: "there" } },
          { component: "body", key: "2", source: { kind: "field", pointer: "/text/title" } },
          { component: "body", key: "3", source: { kind: "field", pointer: "/text/shortSummary" } },
          { component: "button", key: "0", source: { kind: "literal", value: "monsoon" } },
        ],
      },
      ...wa,
    },
  },
  localizations: {},
  provenance: {},
  ...extra,
});
const opts = (d: WhatsAppTemplateDef | null | undefined = def()): CheckOptions => ({ altPolicy: "block", whatsappTemplate: d });
const codes = (p: unknown, o = opts()) => checkPost(p, "whatsapp", o).findings.map((f) => `${f.severity}:${f.code}`);

describe("WhatsApp templates", () => {
  it("finds the variables of header, body and URL buttons", () => {
    expect(templateSlots(def({ header: { format: "TEXT", text: "News for {{1}}" } })).map((s) => `${s.component}:${s.key}`)).toEqual(["header:1", "body:1", "body:2", "body:3", "button:0"]);
    expect(templateSlots(def({ parameterFormat: "named", body: "Hi {{first_name}}, {{dish}}" })).map((s) => s.key)).toEqual(["first_name", "dish", "0"]);
  });

  it("fills the template from fields, fixed text and the contact's name", () => {
    const wa = renderPost(pkg(), "whatsapp", { whatsappTemplate: def(), whatsappContactName: "Asha" }).whatsapp!;
    expect(wa.body).toBe("Hi Asha, new on the menu: Ginger chai is back. Hot chai and pakoras all week");
    expect(wa.buttons[0]).toMatchObject({ url: "https://kulhad.example/monsoon" });
    expect(wa.headerMediaId).toBe(IMG);
    expect(wa.params.find((p) => p.key === "3")?.cleaned).toBe(true);
    // Without a name, the fallback.
    expect(renderPost(pkg(), "whatsapp", { whatsappTemplate: def() }).text).toMatch(/^Hi there,/);
  });

  it("reads old drafts that numbered variables", () => {
    const parsed = ContentPackageSchema.parse(pkg({ template: { name: "new_post", language: "en_US", variables: [{ component: "body", index: 2, source: { kind: "literal", value: "x" } }] } }));
    expect(parsed.platformOverrides.whatsapp?.template?.variables[0]).toMatchObject({ key: "2" });
  });

  it("a complete post passes, with notes on cleaned text and pricing", () => {
    const c = codes(pkg());
    expect(c.filter((x) => x.startsWith("error"))).toEqual([]);
    expect(c).toContain("info:whatsapp_variable_cleaned");
    expect(c).toContain("info:whatsapp_pricing");
  });

  it("blocks without a template or lists, and for unknown templates", () => {
    expect(codes(pkg({ template: undefined }))).toContain("error:whatsapp_no_template");
    expect(codes(pkg({ listIds: [] }))).toContain("error:whatsapp_no_lists");
    expect(codes(pkg(), opts(null))).toContain("error:whatsapp_template_missing");
    expect(codes(pkg(), opts(undefined))).not.toContain("error:whatsapp_template_missing");
  });

  it("blocks unmapped, empty and nameless variables", () => {
    const vars = (v: unknown[]) => pkg({ template: { name: "new_post", language: "en_US", variables: v } });
    expect(codes(vars([]))).toContain("error:whatsapp_variable_unmapped");
    const empty = vars([
      { component: "body", key: "1", source: { kind: "contact", field: "name", fallback: "" } },
      { component: "body", key: "2", source: { kind: "field", pointer: "/text/callToAction" } },
      { component: "body", key: "3", source: { kind: "literal", value: "x" } },
      { component: "button", key: "0", source: { kind: "literal", value: "x" } },
    ]);
    expect(codes(empty)).toEqual(expect.arrayContaining(["error:whatsapp_fallback_missing", "error:whatsapp_variable_empty"]));
  });

  it("blocks templates PostHub can't send", () => {
    expect(codes(pkg(), opts(def({ status: "PENDING" })))).toContain("error:whatsapp_template_unusable");
    expect(templateProblem(def({ category: "AUTHENTICATION" }))).toMatch(/one-time-password/);
    expect(templateProblem(def({ header: { format: "DOCUMENT" } }))).toMatch(/document header/);
    expect(templateProblem(def({ buttons: [{ type: "COPY_CODE", text: "Copy" }] }))).toMatch(/copy code button/);
  });

  it("needs an image when the template starts with one; leaves other media out", () => {
    expect(codes(pkg({}, { media: [] }))).toContain("error:whatsapp_header_media_missing");
    expect(codes(pkg(), opts(def({ header: null })))).toContain("info:whatsapp_media_left_out");
  });

  it("counts the filled body against 1,024 characters", () => {
    const long = pkg({ template: { name: "new_post", language: "en_US", variables: [{ component: "body", key: "1", source: { kind: "literal", value: "x".repeat(1100) } }] } });
    expect(codes(long, opts(def({ body: "{{1}}", buttons: [] })))).toContain("error:text_too_long");
  });

  it("cleans variable text the way WhatsApp requires", () => {
    expect(cleanParam("a\nb\t c      d")).toEqual({ value: "a b c d", changed: true });
    expect(cleanParam("fine")).toEqual({ value: "fine", changed: false });
  });

  it("normalizes phone numbers to E.164", () => {
    expect(normalizePhone("+91 98200-00001")).toBe("+919820000001");
    expect(normalizePhone("0044 (20) 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("98200 00001")).toBeNull();
    expect(normalizePhone("+0123456789")).toBeNull();
  });
});

describe("Medium export", () => {
  it("turns Markdown into HTML with raw HTML escaped and bad links dropped", () => {
    const html = markdownToHtml("# Hi\n\n**Bold** <script>x</script> [ok](https://a.example) [bad](javascript:alert(1))\n\n![Chai](https://img.example/c.jpg)");
    expect(html).toContain("<h1>Hi</h1>");
    expect(html).toContain("<strong>Bold</strong>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('<a href="https://a.example">ok</a>');
    expect(html).not.toContain("javascript:");
    expect(html).toContain('<img src="https://img.example/c.jpg" alt="Chai">');
  });

  it("blocks titles over 100 characters", () => {
    const p = { ...pkg(), text: { title: "T".repeat(101), subtitle: "", shortSummary: "", body: "Body", callToAction: "" } };
    expect(checkPost(p, "medium", { altPolicy: "warn" }).findings.map((f) => f.code)).toContain("title_too_long");
  });
});

describe("formatPhone", () => {
  it("groups by country", () => {
    expect(formatPhone("+15550000002")).toBe("+1 555 000 0002");
    expect(formatPhone("+919820000001")).toBe("+91 98200 00001");
    expect(formatPhone("+447700900123")).toBe("+44 770 090 0123");
    expect(formatPhone("+971501234567")).toBe("+971 501 234 567");
    expect(formatPhone("not a phone")).toBe("not a phone");
  });
});
