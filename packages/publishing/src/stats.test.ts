/**
 * Phase 11: reading post numbers and followers back from each platform. Each reader is driven
 * against a stand-in for the platform's API that answers the way its documentation says.
 */
import { describe, expect, it } from "vitest";
import type { DueStat } from "@posthub/db";
import type { AdapterContext, LinkedInConfig, MetaConfig } from "./adapter";
import { facebookStats, instagramStats } from "./meta/stats";
import { linkedinStats } from "./linkedin/stats";
import { RECONNECT_NOTE, type StatsAccount } from "./stats/types";
import { telegramStats, type TelegramPostsReader } from "./telegram/stats";
import { youtubeStats } from "./youtube/stats";

type Route = (u: URL, init?: RequestInit) => { status?: number; json?: unknown } | undefined;

function fakeFetch(route: Route) {
  const urls: URL[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    urls.push(u);
    const a = route(u, init) ?? { status: 404, json: { error: { message: `no route ${u.pathname}`, code: 100 } } };
    return new Response(JSON.stringify(a.json ?? {}), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, urls };
}

const META: MetaConfig = { graphBase: "http://graph.test", videoBase: "http://video.test", oauthBase: "http://www.test", version: "v25.0", appId: "1", appSecret: "a".repeat(32) };
const LI: LinkedInConfig = { authBase: "http://li.test", tokenBase: "http://li.test", apiBase: "http://api.li.test", version: "202611", clientId: "c", clientSecret: "s", pages: true } as LinkedInConfig;

const ctxWith = (f: typeof fetch, extra: Partial<AdapterContext> = {}): AdapterContext => ({ fetch: f, readMedia: async () => Buffer.alloc(0), meta: META, linkedin: LI, ...extra });

const acct = (platform: StatsAccount["platform"], externalId: string, scopes: string[] = [], platformMeta: Record<string, unknown> = {}): StatsAccount => ({
  id: "a1",
  platform,
  externalId,
  displayName: "Kulhad Café",
  handle: null,
  defaultLanguage: null,
  defaultHashtags: [],
  defaultSignature: "",
  platformMeta,
  scopes,
});

const target = (externalId: string, extra: Partial<DueStat> = {}): DueStat => ({ id: `s-${externalId}`, publishJobId: "j1", externalId, kind: "post", publishedAt: new Date(), fetches: 0, ref: { url: null, extra: {} }, ...extra });
const insights = (o: Record<string, unknown>) => ({ data: Object.entries(o).map(([name, value]) => ({ name, period: "lifetime", values: [{ value }] })) });
const gErr = (code: number, message: string, sub?: number) => ({ status: 400, json: { error: { message, code, ...(sub ? { error_subcode: sub } : {}) } } });

describe("Facebook", () => {
  const SCOPES = ["pages_manage_posts", "read_insights"];
  it("post fields plus Post Insights (views replace the retired impressions)", async () => {
    const { f, urls } = fakeFetch((u) => {
      if (u.pathname === "/v25.0/111_222") return { json: { shares: { count: 4 }, reactions: { summary: { total_count: 31 } }, comments: { summary: { total_count: 6 } } } };
      if (u.pathname === "/v25.0/111_222/insights") return { json: insights({ post_media_view: 1200, post_total_media_view_unique: 800, post_clicks: 40 }) };
    });
    const r = await facebookStats.posts(acct("facebook", "111", SCOPES), { pageAccessToken: "T" }, [target("111_222")], ctxWith(f));
    expect(r.reads[0]).toMatchObject({ status: "ok", metrics: { views: 1200, reach: 800, clicks: 40, reactions: 31, comments: 6, shares: 4 } });
    expect(urls[1]!.searchParams.get("metric")).toBe("post_media_view,post_total_media_view_unique,post_clicks");
    expect(urls.some((u) => /impressions/.test(u.search))).toBe(false);
  });
  it("without read_insights: engagement only, and a reconnect note (no insights call)", async () => {
    const { f, urls } = fakeFetch((u) => (u.pathname === "/v25.0/111_222" ? { json: { reactions: { summary: { total_count: 2 } } } } : undefined));
    const r = await facebookStats.posts(acct("facebook", "111", ["pages_manage_posts"]), { pageAccessToken: "T" }, [target("111_222")], ctxWith(f));
    expect(r.reads[0]).toMatchObject({ status: "partial", note: RECONNECT_NOTE, metrics: { reactions: 2, comments: 0, shares: 0 } });
    expect(urls).toHaveLength(1);
  });
  it("videos are read from their video insights", async () => {
    const { f } = fakeFetch((u) =>
      u.pathname === "/v25.0/888/video_insights" ? { json: insights({ total_video_views: 500, total_video_reactions_by_type_total: { like: 10, love: 2 }, total_video_stories_by_action_type: { share: 3, comment: 4, like: 9 } }) } : undefined,
    );
    const r = await facebookStats.posts(acct("facebook", "111", SCOPES), { pageAccessToken: "T" }, [target("888", { ref: { url: null, extra: { kind: "video" } } })], ctxWith(f));
    expect(r.reads[0]).toMatchObject({ status: "ok", metrics: { views: 500, reactions: 12, shares: 3, comments: 4 } });
  });
  it("a deleted post stops being read; a missing permission is a note, not a broken account", async () => {
    const gone = fakeFetch(() => gErr(100, "Unsupported get request. Object with ID '111_9' does not exist", 33));
    const r1 = await facebookStats.posts(acct("facebook", "111", SCOPES), { pageAccessToken: "T" }, [target("111_9")], ctxWith(gone.f));
    expect(r1.reads[0]).toMatchObject({ status: "unavailable", final: true });
    const denied = fakeFetch((u) => (u.pathname.endsWith("/insights") ? { status: 403, json: { error: { message: "(#10) Requires read_insights permission", code: 10 } } } : { json: {} }));
    const r2 = await facebookStats.posts(acct("facebook", "111", SCOPES), { pageAccessToken: "T" }, [target("111_2")], ctxWith(denied.f));
    expect(r2.reads[0]).toMatchObject({ status: "partial", note: RECONNECT_NOTE });
  });
  it("a rejected token is the runner's business (it throws)", async () => {
    const { f } = fakeFetch(() => gErr(190, "Error validating access token"));
    await expect(facebookStats.posts(acct("facebook", "111", SCOPES), { pageAccessToken: "T" }, [target("111_2")], ctxWith(f))).rejects.toMatchObject({ code: "token_rejected" });
  });
  it("followers", async () => {
    const { f } = fakeFetch((u) => (u.pathname === "/v25.0/111" ? { json: { followers_count: 5321 } } : undefined));
    expect(await facebookStats.followers(acct("facebook", "111"), { pageAccessToken: "T" }, ctxWith(f))).toBe(5321);
  });
});

describe("Instagram", () => {
  const SCOPES = ["instagram_basic", "instagram_manage_insights"];
  it("feed posts: fields plus insights; the metric list follows the media type", async () => {
    const { f, urls } = fakeFetch((u) => {
      if (u.pathname === "/v25.0/179") return { json: { like_count: 50, comments_count: 5, media_product_type: "REELS" } };
      if (u.pathname === "/v25.0/179/insights") return { json: insights({ views: 2000, reach: 1500, likes: 52, comments: 5, saved: 9, shares: 3 }) };
    });
    const r = await instagramStats.posts(acct("instagram", "1784", SCOPES), { pageAccessToken: "T" }, [target("179")], ctxWith(f));
    expect(r.reads[0]).toMatchObject({ status: "ok", metrics: { views: 2000, reach: 1500, likes: 52, comments: 5, saves: 9, shares: 3 } });
    expect(urls[1]!.searchParams.get("metric")).toBe("views,reach,likes,comments,saved,shares");
  });
  it("Stories: their own metrics; too few viewers is a note; after 24 hours they stop", async () => {
    const few = fakeFetch((u) => (u.pathname.endsWith("/insights") ? gErr(10, "(#10) Not enough viewers for the media to show insights") : { json: { media_product_type: "STORY" } }));
    const story = target("180", { kind: "story" });
    const r1 = await instagramStats.posts(acct("instagram", "1784", SCOPES), { pageAccessToken: "T" }, [story], ctxWith(few.f));
    expect(few.urls[1]!.searchParams.get("metric")).toBe("views,reach,shares,replies");
    expect(r1.reads[0]).toMatchObject({ status: "partial" });
    expect(r1.reads[0]!.note).toMatch(/5 people/);
    const gone = fakeFetch(() => gErr(100, "Object does not exist", 33));
    const r2 = await instagramStats.posts(acct("instagram", "1784", SCOPES), { pageAccessToken: "T" }, [story], ctxWith(gone.f));
    expect(r2.reads[0]).toMatchObject({ status: "ok", final: true });
  });
  it("hidden like counts stay unknown", async () => {
    const { f } = fakeFetch((u) => (u.pathname === "/v25.0/179" ? { json: { comments_count: 1, media_product_type: "FEED" } } : undefined));
    const r = await instagramStats.posts(acct("instagram", "1784", ["instagram_basic"]), { pageAccessToken: "T" }, [target("179")], ctxWith(f));
    expect(r.reads[0]!.metrics.likes).toBeUndefined();
    expect(r.reads[0]).toMatchObject({ status: "partial", note: RECONNECT_NOTE, metrics: { comments: 1 } });
  });
});

describe("YouTube", () => {
  const spent: number[] = [];
  const quota = { today: async () => ({ units: 0, uploads: 0 }), spend: async (n: number) => void spent.push(n) };
  const google = { apiBase: "http://yt.test", clientId: "c", clientSecret: "s", dailyUnits: 10_000 } as never;
  it("statistics for up to 50 videos a call, at 1 unit; a missing video stops", async () => {
    const { f, urls } = fakeFetch((u) =>
      u.pathname === "/youtube/v3/videos" ? { json: { items: [{ id: "v1", statistics: { viewCount: "1234", likeCount: "56", commentCount: "7" } }] } } : undefined,
    );
    const r = await youtubeStats.posts(acct("youtube", "UC1"), { accessToken: "A", refreshToken: "R", accessTokenExpiresAt: "", scopes: [] }, [target("v1"), target("gone")], ctxWith(f, { google, quota }));
    expect(urls[0]!.searchParams.get("id")).toBe("v1,gone");
    expect(urls[0]!.searchParams.get("part")).toBe("statistics");
    expect(spent).toEqual([1]);
    expect(r.reads).toEqual([
      { id: "s-v1", status: "ok", metrics: { views: 1234, likes: 56, comments: 7 } },
      expect.objectContaining({ id: "s-gone", status: "unavailable", final: true }),
    ]);
  });
  it("subscribers, unless the channel hides them", async () => {
    const shown = fakeFetch(() => ({ json: { items: [{ id: "UC1", statistics: { subscriberCount: "8600", hiddenSubscriberCount: false } }] } }));
    expect(await youtubeStats.followers(acct("youtube", "UC1"), { accessToken: "A" } as never, ctxWith(shown.f, { google, quota }))).toBe(8600);
    const hidden = fakeFetch(() => ({ json: { items: [{ id: "UC1", statistics: { hiddenSubscriberCount: true } }] } }));
    expect(await youtubeStats.followers(acct("youtube", "UC1"), { accessToken: "A" } as never, ctxWith(hidden.f, { google, quota }))).toBeNull();
  });
});

describe("LinkedIn", () => {
  const tokens = { accessToken: "AQV", accessTokenExpiresAt: "", scopes: [] } as never;
  it("Company Page posts: share statistics by URN kind; a post with no activity counts as 0", async () => {
    const { f, urls } = fakeFetch((u) => {
      if (u.pathname === "/rest/organizationalEntityShareStatistics" && u.search.includes("shares=")) {
        return { json: { elements: [{ share: "urn:li:share:1", totalShareStatistics: { impressionCount: 900, uniqueImpressionsCount: 700, clickCount: 30, likeCount: -2, commentCount: 4, shareCount: 1 } }] } };
      }
      if (u.pathname === "/rest/organizationalEntityShareStatistics") return { json: { elements: [] } };
    });
    const r = await linkedinStats.posts(acct("linkedin", "1001", ["rw_organization_admin"], { kind: "organization" }), tokens, [target("urn:li:share:1"), target("urn:li:ugcPost:2")], ctxWith(f));
    expect(decodeURIComponent(urls[0]!.search)).toContain("organizationalEntity=urn:li:organization:1001&shares=List(urn:li:share:1)");
    expect(decodeURIComponent(urls[1]!.search)).toContain("ugcPosts=List(urn:li:ugcPost:2)");
    expect(r.reads[0]).toMatchObject({ status: "ok", metrics: { views: 900, reach: 700, clicks: 30, likes: 0, comments: 4, shares: 1 } });
    expect(r.reads[1]).toMatchObject({ status: "ok", metrics: { views: 0, likes: 0 } });
  });
  it("profile posts: one call per number, both answer shapes", async () => {
    const { f, urls } = fakeFetch((u) => {
      const type = u.searchParams.get("queryType");
      const wrapped = type === "COMMENT" ? { "com.linkedin.adsexternalapi.memberanalytics.v1.CreatorPostAnalyticsMetricTypeV1": "COMMENT" } : type;
      return { json: { elements: [{ count: { IMPRESSION: 400, REACTION: 12, COMMENT: 3, RESHARE: 1 }[type!] ?? 0, metricType: wrapped }] } };
    });
    const r = await linkedinStats.posts(acct("linkedin", "aSmoke01", ["r_member_postAnalytics"], { kind: "person" }), tokens, [target("urn:li:share:9")], ctxWith(f));
    expect(urls.map((u) => u.searchParams.get("queryType"))).toEqual(["IMPRESSION", "REACTION", "COMMENT", "RESHARE"]);
    expect(urls[0]!.searchParams.get("entity")).toBe("(share:urn:li:share:9)");
    expect(r.reads[0]).toMatchObject({ status: "ok", metrics: { views: 400, likes: 12, comments: 3, shares: 1 } });
  });
  it("the self-serve app gets no numbers; an old sign-in needs reconnecting", async () => {
    const none = fakeFetch(() => undefined);
    const self = await linkedinStats.posts(acct("linkedin", "m", [], { kind: "person" }), tokens, [target("urn:li:share:9")], ctxWith(none.f, { linkedin: { ...LI, pages: false } }));
    expect(self.reads[0]).toMatchObject({ status: "unavailable" });
    const old = await linkedinStats.posts(acct("linkedin", "m", ["r_basicprofile", "w_member_social"], { kind: "person" }), tokens, [target("urn:li:share:9")], ctxWith(none.f));
    expect(old.reads[0]).toMatchObject({ status: "partial", note: RECONNECT_NOTE });
    expect(none.urls).toHaveLength(0);
  });
  it("followers: Page network size; profile follower count", async () => {
    const { f } = fakeFetch((u) => (u.pathname.startsWith("/rest/networkSizes/") ? { json: { firstDegreeSize: 2190 } } : u.pathname === "/rest/memberFollowersCount" ? { json: { elements: [{ memberFollowersCount: 643 }] } } : undefined));
    expect(await linkedinStats.followers(acct("linkedin", "1001", [], { kind: "organization" }), tokens, ctxWith(f))).toBe(2190);
    expect(await linkedinStats.followers(acct("linkedin", "m", ["r_member_profileAnalytics"], { kind: "person" }), tokens, ctxWith(f))).toBe(643);
  });
});

describe("Telegram", () => {
  const reader = (messages: Array<{ id: number; views: number | null; forwards: number | null; reactions: number | null; replies: number | null }>, session: string | null = null): TelegramPostsReader & { asked: number[][] } => {
    const asked: number[][] = [];
    return { kind: "fake", asked, read: async (i) => (asked.push(i.ids), { messages: messages.filter((m) => i.ids.includes(m.id)), session }) };
  };
  const tg = (chatType: string) => acct("telegram", "-1001", [], { chatType });
  it("channel posts: views, forwards, reactions; an album counts once", async () => {
    const r = reader([
      { id: 10, views: 300, forwards: 2, reactions: 5, replies: null },
      { id: 11, views: 290, forwards: 1, reactions: 1, replies: null },
    ]);
    const out = await telegramStats(r).posts(tg("channel"), { botToken: "B" }, [target("10", { ref: { url: null, extra: { messageIds: [10, 11] } } })], ctxWith(fetch));
    expect(r.asked).toEqual([[10, 11]]);
    expect(out.reads[0]).toMatchObject({ status: "ok", metrics: { views: 300, forwards: 2, reactions: 6 } });
  });
  it("deleted messages stop; groups have no views; the session is kept", async () => {
    const out = await telegramStats(reader([{ id: 5, views: null, forwards: null, reactions: 3, replies: 2 }], "sess-2")).posts(tg("supergroup"), { botToken: "B", mtprotoSession: "sess-1" }, [target("5"), target("6")], ctxWith(fetch));
    expect(out.reads[0]).toMatchObject({ status: "partial", metrics: { views: null, reactions: 3, comments: 2 } });
    expect(out.reads[1]).toMatchObject({ status: "unavailable", final: true });
    expect(out.tokens).toEqual({ botToken: "B", mtprotoSession: "sess-2" });
  });
  it("without the app id there are no post numbers, and nothing is called", async () => {
    const out = await telegramStats(null).posts(tg("channel"), { botToken: "B" }, [target("5")], ctxWith(fetch));
    expect(out.reads[0]).toMatchObject({ status: "unavailable" });
    expect(out.reads[0]!.note).toMatch(/TELEGRAM_API_ID/);
  });
  it("followers from getChatMemberCount", async () => {
    const { f, urls } = fakeFetch(() => ({ json: { ok: true, result: 1290 } }));
    expect(await telegramStats(null).followers(tg("channel"), { botToken: "123:abc" }, ctxWith(f, { apiBase: "http://tg.test" }))).toBe(1290);
    expect(urls[0]!.pathname).toBe("/bot123:abc/getChatMemberCount");
  });
});
