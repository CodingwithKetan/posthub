import { describe, expect, it } from "vitest";
import {
  AccountGroupInput,
  AccountSettingsInput,
  ContentPackageSchema,
  PLATFORMS,
  PLATFORM_INFO,
  PostingWindow,
  ROLES,
  SignUpInput,
  can,
  graphemeLength,
  measure,
} from "./index";

const img = "3f0b6a2e-8c1d-4b7a-9e2f-1a2b3c4d5e6f";
const minimal = { schemaVersion: 1, core: { topic: "x", language: "en" }, text: {}, seo: {}, taxonomy: {}, disclosure: {} };
const issues = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  r.success ? [] : r.error!.issues.map((i) => `${i.path.join(".")}: ${i.message}`);

describe("text length", () => {
  it.each([
    ["ascii", "hello", 5, 5, 5],
    ["family emoji (ZWJ sequence)", "👩‍👩‍👧‍👦", 1, 11, 25],
    ["flag", "🇮🇳", 1, 4, 8],
    ["Devanagari cluster", "क्षि", 1, 4, 12],
    ["combining accent", "é", 1, 2, 3],
  ])("%s", (_label, s, graphemes, utf16, bytes) => {
    expect(measure(s, "graphemes")).toBe(graphemes);
    expect(measure(s, "utf16")).toBe(utf16);
    expect(measure(s, "utf8Bytes")).toBe(bytes);
  });
});

describe("ContentPackageSchema", () => {
  it("accepts a full package and fills defaults", () => {
    const r = ContentPackageSchema.safeParse({
      ...minimal,
      core: { topic: "Monsoon skincare", language: "en", canonicalUrl: "https://example.com/monsoon" },
      taxonomy: { hashtags: ["MonsoonSkincare", "स्किनकेयर"] },
      media: [
        { id: img, assetId: "65a1b2c3d4e5f6a7b8c9d0e1", mimeType: "image/jpeg", type: "image", width: 1080, height: 1350, order: 0 },
      ],
      localizations: { hi: { media: { [img]: { altText: "छाता पकड़े महिला" } } } },
      provenance: { "/text/title": { source: "ai", updatedAt: "2026-12-03T10:00:00Z" } },
    });
    expect(issues(r)).toEqual([]);
    expect(r.data!.text.title).toBe("");
    expect(r.data!.media[0]!.type === "image" && r.data!.media[0]!.decorative).toBe(false);
  });

  it("counts limits in graphemes and reports count/max", () => {
    expect(issues(ContentPackageSchema.safeParse({ ...minimal, text: { shortSummary: "👩‍👩‍👧‍👦".repeat(150) } }))).toEqual([]);
    expect(issues(ContentPackageSchema.safeParse({ ...minimal, text: { shortSummary: "👩‍👩‍👧‍👦".repeat(151) } }))).toEqual([
      "text.shortSummary: 151/150 characters",
    ]);
    expect(issues(ContentPackageSchema.safeParse({ ...minimal, seo: { metaDescription: "a".repeat(161) } }))).toEqual([
      "seo.metaDescription: 161/160 characters",
    ]);
  });

  it("rejects bad hashtags, duplicate keywords and bad language tags", () => {
    const r = ContentPackageSchema.safeParse({
      ...minimal,
      core: { topic: "x", language: "english" },
      seo: { keywords: ["Tea", "tea"] },
      taxonomy: { hashtags: ["#bad tag", "2026"] },
    });
    expect(issues(r)).toEqual([
      "core.language: BCP-47 tag, e.g. en, hi, pt-BR",
      "seo.keywords: Duplicate keyword: tea",
      "taxonomy.hashtags.0: Letters, numbers and _ only",
      "taxonomy.hashtags.1: A hashtag cannot be only digits",
    ]);
  });

  it("enforces cross-field rules", () => {
    expect(issues(ContentPackageSchema.safeParse({ ...minimal, localizations: { en: {} } }))).toEqual([
      "localizations.en: Primary language belongs in the main fields, not in localizations",
    ]);
    const media = (id: string, order: number) => ({
      id, assetId: "65a1b2c3d4e5f6a7b8c9d0e1", mimeType: "image/png", type: "image", width: 1, height: 1, order,
    });
    expect(issues(ContentPackageSchema.safeParse({ ...minimal, media: [media(img, 0), media(img, 0)] }))).toEqual([
      `media: Duplicate media id: ${img}`,
      "media: Duplicate media order: 0",
    ]);
  });

  it("requires a topic", () => {
    expect(issues(ContentPackageSchema.safeParse({ ...minimal, core: { topic: "   ", language: "en" } }))).toEqual([
      "core.topic: Topic is required",
    ]);
  });
});

describe("rbac", () => {
  it("gives owners everything and keeps sensitive actions owner-only", () => {
    for (const p of ["account:manage", "member:manage", "settings:ai", "audit:read", "workspace:manage"] as const) {
      expect(can("owner", p)).toBe(true);
      expect(can("editor", p)).toBe(false);
      expect(can("approver", p)).toBe(false);
    }
  });
  it("separates publishing from approving", () => {
    expect(can("editor", "post:publish")).toBe(true);
    expect(can("editor", "post:approve")).toBe(false);
    expect(can("approver", "post:approve")).toBe(true);
    expect(can("approver", "post:publish")).toBe(false);
  });
  it("lets every role read accounts", () => {
    for (const r of ROLES) expect(can(r, "account:read")).toBe(true);
  });
});

describe("inputs", () => {
  it("normalizes email and enforces password length", () => {
    expect(SignUpInput.parse({ name: "A", email: "  Me@Example.COM ", password: "0123456789" }).email).toBe("me@example.com");
    expect(SignUpInput.safeParse({ name: "A", email: "a@b.co", password: "short" }).success).toBe(false);
  });

  it("cleans account settings", () => {
    const r = AccountSettingsInput.parse({
      labels: ["Client A", "client a", "Hindi"],
      defaultHashtags: ["#MorningRoutine", "morningroutine"],
      timezone: "Asia/Kolkata",
    });
    expect(r.labels).toEqual(["Client A", "Hindi"]);
    expect(r.defaultHashtags).toEqual(["MorningRoutine"]);
    expect(AccountSettingsInput.safeParse({ timezone: "India/Mumbai" }).success).toBe(false);
    expect(AccountSettingsInput.safeParse({ defaultHashtags: ["two words"] }).success).toBe(false);
  });

  it("validates posting windows", () => {
    expect(PostingWindow.parse({ days: [5, 1, 1], start: "09:00", end: "18:30" }).days).toEqual([1, 5]);
    expect(PostingWindow.safeParse({ days: [1], start: "18:00", end: "09:00" }).success).toBe(false);
    expect(PostingWindow.safeParse({ days: [1], start: "9:00", end: "18:00" }).success).toBe(false);
  });

  it("dedupes group members", () => {
    const id = "65a1b2c3d4e5f6a7b8c9d0e1";
    expect(AccountGroupInput.parse({ name: "Client A", accountIds: [id, id] }).accountIds).toEqual([id]);
  });
});

describe("platforms", () => {
  it("has display info for every platform", () => {
    for (const p of PLATFORMS) expect(PLATFORM_INFO[p].constraint.length).toBeGreaterThan(10);
    expect(graphemeLength(PLATFORM_INFO.whatsapp.constraint)).toBeLessThan(120);
  });
});
