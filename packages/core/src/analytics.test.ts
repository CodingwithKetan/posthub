import { describe, expect, it } from "vitest";
import {
  AnalyticsQuery,
  EMPTY_METRICS,
  SHORT_LINK_DEFAULTS,
  addMetrics,
  daysBetween,
  engagements,
  isBotUserAgent,
  monthDays,
  nextStatFetch,
  previousMonth,
  renderPost,
  shortLinksOn,
  statsNeedReconnect,
  urlsIn,
  type UtmRender,
  type WhatsAppTemplateDef,
} from "./index";

const H = 3_600_000;
const at = new Date("2026-12-01T10:00:00Z");

describe("metrics", () => {
  it("engagements add what people did; unknown stays unknown", () => {
    expect(engagements(EMPTY_METRICS)).toBeNull();
    expect(engagements({ ...EMPTY_METRICS, views: 900 })).toBeNull();
    expect(engagements({ ...EMPTY_METRICS, likes: 10, comments: 2, shares: 1, saves: 3, reactions: 4, forwards: 5, clicks: 99 })).toBe(25);
  });
  it("adding keeps null only where both are null", () => {
    const m = addMetrics({ ...EMPTY_METRICS, views: 5 }, { ...EMPTY_METRICS, views: 7, likes: 1 });
    expect(m.views).toBe(12);
    expect(m.likes).toBe(1);
    expect(m.comments).toBeNull();
  });
});

describe("nextStatFetch", () => {
  it("posts: 1 hour, 1 day, 3 days, 7 days, 30 days, then stop", () => {
    const steps = [0, 1, 2, 3, 4].map((n) => (nextStatFetch(at, n)!.getTime() - at.getTime()) / H);
    expect(steps).toEqual([1, 24, 72, 168, 720]);
    expect(nextStatFetch(at, 5)).toBeNull();
  });
  it("Stories: 1 and 20 hours (their numbers go after 24)", () => {
    expect((nextStatFetch(at, 0, "story")!.getTime() - at.getTime()) / H).toBe(1);
    expect((nextStatFetch(at, 1, "story")!.getTime() - at.getTime()) / H).toBe(20);
    expect(nextStatFetch(at, 2, "story")).toBeNull();
  });
});

describe("short links settings", () => {
  it("on by default except Instagram (caption links can't be tapped)", () => {
    expect(shortLinksOn(undefined, "telegram")).toBe(true);
    expect(shortLinksOn(undefined, "instagram")).toBe(false);
    expect(shortLinksOn({ ...SHORT_LINK_DEFAULTS, enabled: false }, "telegram")).toBe(false);
    expect(shortLinksOn({ ...SHORT_LINK_DEFAULTS, platforms: { ...SHORT_LINK_DEFAULTS.platforms, linkedin: false } }, "linkedin")).toBe(false);
  });
});

describe("isBotUserAgent", () => {
  it("link previews and crawlers aren't people", () => {
    for (const ua of [
      "TelegramBot (like TwitterBot)",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)",
      "WhatsApp/2.23.20.0",
      "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "curl/8.4.0",
      "python-requests/2.31",
      "",
      null,
    ]) {
      expect(isBotUserAgent(ua), String(ua)).toBe(true);
    }
  });
  it("phones and desktop browsers are", () => {
    expect(isBotUserAgent("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")).toBe(false);
    expect(isBotUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe(false);
  });
});

describe("statsNeedReconnect", () => {
  it("only when the recorded rights lack the stats permission", () => {
    expect(statsNeedReconnect("facebook", ["pages_manage_posts"])).toBe(true);
    expect(statsNeedReconnect("facebook", ["pages_manage_posts", "read_insights"])).toBe(false);
    expect(statsNeedReconnect("instagram", ["instagram_basic"])).toBe(true);
    expect(statsNeedReconnect("facebook", [])).toBe(false);
    expect(statsNeedReconnect("linkedin", ["openid", "w_member_social"], "person")).toBe(false); // self-serve app: can't get them anyway
    expect(statsNeedReconnect("linkedin", ["r_basicprofile", "w_member_social"], "person")).toBe(true);
    expect(statsNeedReconnect("telegram", ["x"])).toBe(false);
  });
});

describe("analytics periods", () => {
  it("months and days", () => {
    expect(monthDays("2026-02")).toEqual(["2026-02-01", "2026-02-28"]);
    expect(monthDays("2028-02")).toEqual(["2028-02-01", "2028-02-29"]);
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(daysBetween("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });
  it("the query defaults to 30 days and refuses junk", () => {
    expect(AnalyticsQuery.parse({}).period).toBe("30d");
    expect(AnalyticsQuery.safeParse({ period: "1y" }).success).toBe(false);
    expect(AnalyticsQuery.safeParse({ accountId: "nope" }).success).toBe(false);
  });
});

// ---------- short links in rendering ----------

const pkg = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  core: { topic: "Chai", language: "en", tone: "", audience: "", canonicalUrl: "https://kulhadcafe.in/blog/chai", utmCampaign: "monsoon-menu" },
  text: { title: "Chai at dawn", subtitle: "", shortSummary: "", body: "Read [the menu](https://kulhadcafe.in/menu) or https://example.com/x. ![chai](https://kulhadcafe.in/m/abc?e=1&s=2)", callToAction: "" },
  seo: { metaDescription: "", slug: "", primaryKeyword: "", keywords: [] },
  taxonomy: { tags: [], hashtags: [], category: "", topics: [] },
  media: [],
  disclosure: { aiGenerated: false, sponsored: false, madeForKids: false },
  platformOverrides: {},
  localizations: {},
  provenance: {},
  ...over,
});

/** A short-link function that records what it was asked for. */
function shortener() {
  const seen: string[] = [];
  const fn = (u: string) => {
    if (!seen.includes(u)) seen.push(u);
    return `https://ph.example/l/${String(seen.indexOf(u)).padStart(7, "0")}`;
  };
  return { seen, fn };
}

describe("renderPost with short links", () => {
  it("Telegram: links in the text and the preview link become short links (after UTM tagging)", () => {
    const s = shortener();
    const utm: UtmRender = { domains: ["kulhadcafe.in"], source: "telegram", medium: "social" };
    const r = renderPost(pkg(), "telegram", { utm, shortLink: s.fn });
    expect(s.seen.some((u) => u.startsWith("https://kulhadcafe.in/menu?utm_source=telegram"))).toBe(true);
    expect(s.seen).toContain("https://example.com/x");
    expect(r.html).toMatch(/href="https:\/\/ph\.example\/l\/\d{7}"/);
    expect(r.html).not.toContain("example.com/x");
    expect(r.link).toMatch(/^https:\/\/ph\.example\/l\//);
  });
  it("Medium: Markdown images and the canonical link are never shortened", () => {
    const s = shortener();
    const r = renderPost(pkg(), "medium", { shortLink: s.fn });
    expect(r.markup).toContain("![chai](https://kulhadcafe.in/m/abc?e=1&s=2)");
    expect(r.canonicalUrl).toBe("https://kulhadcafe.in/blog/chai");
    expect(s.seen).not.toContain("https://kulhadcafe.in/m/abc?e=1&s=2");
  });
  it("only http(s) links", () => {
    const s = shortener();
    renderPost(pkg({ text: { ...pkg().text, body: "Mail hi@kulhadcafe.in or call tel:+919800000000. https://kulhadcafe.in" } }), "facebook", { shortLink: s.fn });
    // The text's link, and the link preview (the post's canonical page).
    expect(s.seen.sort()).toEqual(["https://kulhadcafe.in", "https://kulhadcafe.in/blog/chai"]);
  });
  it("WhatsApp: variables are shortened, URL buttons (fixed in the template) are not", () => {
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
    const s = shortener();
    const r = renderPost(p, "whatsapp", { whatsappTemplate: def, shortLink: s.fn });
    expect(r.whatsapp!.params.find((x) => x.component === "body")!.value).toBe("see https://ph.example/l/0000000");
    expect(r.whatsapp!.params.find((x) => x.component === "button")!.value).toBe("blog/chai");
    expect(r.whatsapp!.buttons[0]!.url).toBe("https://kulhadcafe.in/blog/chai");
    expect(s.seen).toEqual(["https://kulhadcafe.in/a"]);
  });
  it("urlsIn lists links in prose, Markdown and HTML", () => {
    expect(urlsIn("a https://x.in/a, b [c](https://y.in/b) ![i](https://z.in/i.png)")).toEqual(["https://x.in/a", "https://y.in/b"]);
    expect(urlsIn('<a href="https://x.in/?a=1&amp;b=2">x</a>', { html: true })).toEqual(["https://x.in/?a=1&b=2"]);
  });
});
