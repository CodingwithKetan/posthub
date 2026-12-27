/**
 * Phase 11 against a real MongoDB: a published post gets its stats record, links go out as short
 * links (the same codes on a retry), clicks are counted per link and day, numbers are read on the
 * schedule (a failed read keeps the last good numbers), and the analytics page adds it all up for
 * the period, account and client asked for.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.ENCRYPTION_KEYS ??= `k1:${randomBytes(32).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
const URI = (process.env.MONGODB_TEST_URI ?? "mongodb://localhost:27017/posthub_test?directConnection=true").replace("/posthub_test", "/posthub_test_analytics");

const db = await import("@posthub/db");
const { processPublishJob } = await import("./processor");
const { memoryThrottle } = await import("./throttle");
const { readStatsGroup, readFollowers } = await import("./stats");
type Reader = import("./telegram/stats").TelegramPostsReader;

const TOKEN = "123456789:AAH" + "x".repeat(32);
const BASE = "https://ph.example";
let ws: string;
let user: string;

/** Bot API stand-in: sends succeed with growing message ids; the member count is 1500. */
let sentBodies: Array<Record<string, unknown>> = [];
let nextId = 500;
const botApi = (async (url: string | URL, init?: RequestInit) => {
  const method = String(url).split("/").pop()!;
  if (method === "getChatMemberCount") return new Response(JSON.stringify({ ok: true, result: 1500 }));
  sentBodies.push(JSON.parse(String(init?.body ?? "{}")));
  return new Response(JSON.stringify({ ok: true, result: { message_id: nextId++, chat: {} } }));
}) as typeof fetch;
const ctx = { fetch: botApi, readMedia: async () => Buffer.from("img"), apiBase: "http://tg.test", shortLinkBase: BASE };
const deps = () => ({ ctx, throttle: memoryThrottle(), requestMedia: async () => undefined });

const pkg = (body: string) => ({ schemaVersion: 1, core: { topic: "Monsoon", language: "en" }, text: { title: "Monsoon menu", body }, media: [], platformOverrides: {}, localizations: {}, provenance: {} });

async function channel(name: string) {
  const a = await db.upsertConnectedAccount({ workspaceId: ws, actorId: user, platform: "telegram", externalId: `-100${randomBytes(4).readUInt32BE()}`, displayName: name, handle: `@${name.toLowerCase()}`, tokens: { botToken: TOKEN }, platformMeta: { chatType: "channel" } });
  return a.id;
}

async function publish(accountId: string | string[], body: string) {
  const draft = await db.createDraft(ws, user);
  const { post } = await db.createPost({
    workspaceId: ws,
    actorId: user,
    draftId: draft.id,
    requestId: randomUUID(),
    title: "Monsoon menu",
    package: pkg(body),
    platforms: ["telegram"],
    scheduledAt: null,
    timezone: "Asia/Kolkata",
    spread: false,
    needsApproval: false,
    approvedBy: null,
    jobs: [accountId].flat().map((id) => ({ accountId: id, platform: "telegram" as const, runAt: new Date(), offsetMs: 0, language: "en", notes: [] })),
  });
  const due = await db.claimDueJobs(new Date(), 50, post.id);
  for (const j of due) await processPublishJob(j.id, randomUUID(), await db.peekQueuedJob(j.id), deps());
  return post.id;
}

const statOf = (postId: string) => db.models.PostStat.findOne({ postId }).lean();

/** MTProto stand-in: views as given, per message id. */
const reader = (views: Record<number, number>): Reader => ({
  kind: "fake",
  read: async (i) => ({ messages: i.ids.filter((id) => id in views).map((id) => ({ id, views: views[id]!, forwards: 1, reactions: 4, replies: null })), session: null }),
});

beforeAll(async () => {
  await db.connectDb(URI);
  await db.models.Post.db.dropDatabase();
  await Promise.all([db.models.PostStat.syncIndexes(), db.models.ShortLink.syncIndexes(), db.models.LinkClickDay.syncIndexes(), db.models.AccountStat.syncIndexes(), db.models.PublishJob.syncIndexes()]);
  const a = await db.createUserWithWorkspace({ name: "Stats Tester", email: "stats@example.com", passwordHash: "x" });
  ws = a.workspaceId;
  user = a.userId;
});
afterAll(async () => db.disconnectDb());

describe("publishing with short links", () => {
  it("links go out as short links; the stats record is made with its first read in an hour", async () => {
    const acc = await channel("Kulhad");
    sentBodies = [];
    const postId = await publish(acc, "Menu: https://kulhadcafe.in/menu and https://example.com/x");
    const text = String(sentBodies[0]?.text ?? "");
    expect(text).toMatch(/https:\/\/ph\.example\/l\/[A-Za-z0-9]{7}/);
    expect(text).not.toContain("kulhadcafe.in/menu");
    const links = await db.models.ShortLink.find({ postId }).lean();
    expect(links.map((l) => l.url).sort()).toEqual(["https://example.com/x", "https://kulhadcafe.in/menu"]);
    expect(links.every((l) => l.timezone === "Asia/Kolkata" || l.timezone === "UTC")).toBe(true);
    const s = await statOf(postId);
    expect(s).toMatchObject({ platform: "telegram", status: "pending", fetches: 0, kind: "post" });
    expect(s!.nextFetchAt!.getTime() - s!.publishedAt.getTime()).toBe(3_600_000);
    expect(s!.ref.extra).toMatchObject({ messageIds: [expect.any(Number)] });
  });

  it("a retry of the same job reuses its codes", async () => {
    const acc = await channel("Retry");
    const draftJob = { id: new db.models.PublishJob()._id.toString(), workspaceId: ws, postId: new db.models.Post()._id.toString(), accountId: acc, platform: "telegram" as const, timezone: "UTC" };
    const a = await db.ensureShortLinks(draftJob, ["https://kulhadcafe.in/a", "https://kulhadcafe.in/b"]);
    const b = await db.ensureShortLinks(draftJob, ["https://kulhadcafe.in/b", "https://kulhadcafe.in/a"]);
    expect(b).toEqual(a);
    expect(new Set(Object.values(a)).size).toBe(2);
  });

  it("a code that's taken is drawn again", async () => {
    const acc = await channel("Collide");
    const job = { id: new db.models.PublishJob()._id.toString(), workspaceId: ws, postId: new db.models.Post()._id.toString(), accountId: acc, platform: "telegram" as const, timezone: "UTC" };
    const first = await db.ensureShortLinks(job, ["https://a.in/1"]);
    const taken = Object.values(first)[0]!;
    const codes = [taken, taken, "Zz9Zz9Z"];
    const second = await db.ensureShortLinks({ ...job, id: new db.models.PublishJob()._id.toString() }, ["https://a.in/2"], () => codes.shift()!);
    expect(Object.values(second)).toEqual(["Zz9Zz9Z"]);
  });

  it("off for the platform: links stay as they are", async () => {
    await db.updateWorkspaceSettings(ws, user, { shortLinks: { enabled: true, platforms: { telegram: false, facebook: true, instagram: false, linkedin: true, youtube: true, whatsapp: true, medium: true } } });
    const acc = await channel("Plain");
    sentBodies = [];
    await publish(acc, "Menu: https://kulhadcafe.in/menu");
    expect(String(sentBodies[0]?.text)).toContain("https://kulhadcafe.in/menu");
    await db.updateWorkspaceSettings(ws, user, { shortLinks: { enabled: true, platforms: { telegram: true, facebook: true, instagram: false, linkedin: true, youtube: true, whatsapp: true, medium: true } } });
  });
});

describe("clicks", () => {
  it("count per link and per local day; nothing about the reader is stored", async () => {
    const acc = await channel("Clicks");
    const postId = await publish(acc, "https://kulhadcafe.in/menu");
    const link = (await db.models.ShortLink.findOne({ postId }).lean())!;
    const found = await db.findShortLink(link.code);
    expect(found).toEqual({ id: String(link._id), url: "https://kulhadcafe.in/menu" });
    // 23:30 and 23:50 UTC on the 1st are the 2nd in India: one day, two clicks.
    await db.recordClick(found!.id, new Date("2026-12-01T19:00:00Z"));
    await db.recordClick(found!.id, new Date("2026-12-01T19:10:00Z"));
    await db.recordClick(found!.id, new Date("2026-12-02T20:00:00Z"));
    const days = await db.models.LinkClickDay.find({ linkId: link._id }).sort({ day: 1 }).lean();
    expect(days.map((d) => [d.day, d.count])).toEqual([
      ["2026-12-02", 2],
      ["2026-12-03", 1],
    ]);
    expect(Object.keys(days[0]!).sort()).toEqual(["__v", "_id", "accountId", "count", "day", "linkId", "platform", "postId", "workspaceId"].sort());
    expect((await db.models.ShortLink.findById(link._id).lean())!.clicks).toBe(3);
    expect(await db.findShortLink("Nope123")).toBeNull();
  });
});

describe("reading numbers", () => {
  it("due reads are leased, saved, and scheduled; a failed read keeps the last numbers", async () => {
    const acc = await channel("Reads");
    const postId = await publish(acc, "Chai is back.");
    const s0 = (await statOf(postId))!;
    const msg = (s0.ref.extra.messageIds as number[])[0]!;
    const later = new Date(s0.publishedAt.getTime() + 61 * 60_000);

    const groups = await db.claimDueStats(later);
    const g = groups.find((x) => x.accountId === acc)!;
    expect(g.stats).toHaveLength(1);
    // Leased: a second sweep doesn't hand it out again.
    expect((await db.claimDueStats(later)).find((x) => x.accountId === acc)).toBeUndefined();

    await readStatsGroup(g, { ctx, telegram: reader({ [msg]: 420 }), now: () => later });
    const s1 = (await statOf(postId))!;
    expect(s1).toMatchObject({ status: "ok", fetches: 1, metrics: { views: 420, forwards: 1, reactions: 4 } });
    expect(s1.nextFetchAt!.getTime() - s1.publishedAt.getTime()).toBe(24 * 3_600_000);

    // The next read fails: the numbers stay, the schedule moves on.
    const day = new Date(s0.publishedAt.getTime() + 25 * 3_600_000);
    const g2 = (await db.claimDueStats(day)).find((x) => x.accountId === acc)!;
    const broken: Reader = { kind: "fake", read: async () => Promise.reject(new (await import("./adapter")).PublishError("permanent", "not_in_chat", "The bot isn’t in this chat any more.")) };
    await readStatsGroup(g2, { ctx, telegram: broken, now: () => day });
    const s2 = (await statOf(postId))!;
    expect(s2).toMatchObject({ status: "error", fetches: 2, metrics: { views: 420 } });
    expect(s2.note).toMatch(/isn’t in this chat/);
    expect(s2.nextFetchAt!.getTime() - s2.publishedAt.getTime()).toBe(72 * 3_600_000);
  });

  it("a disconnected account's posts stop being read, and keep their numbers", async () => {
    const acc = await channel("Gone");
    const postId = await publish(acc, "Bye.");
    await db.models.PostStat.updateOne({ postId }, { $set: { "metrics.views": 77 } });
    await db.models.Account.deleteOne({ _id: acc });
    const s0 = (await statOf(postId))!;
    const g = (await db.claimDueStats(new Date(s0.publishedAt.getTime() + 2 * 3_600_000))).find((x) => x.accountId === acc)!;
    expect(await readStatsGroup(g, { ctx, telegram: null })).toBe("stopped");
    expect(await statOf(postId)).toMatchObject({ nextFetchAt: null, status: "unavailable", metrics: { views: 77 } });
  });

  it("follower counts: once a day per account", async () => {
    const acc = await channel("Followers");
    const n1 = await readFollowers({ ctx, telegram: null });
    expect(n1).toBeGreaterThanOrEqual(1);
    const rows = await db.models.AccountStat.find({ accountId: acc }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.followers).toBe(1500);
    await readFollowers({ ctx, telegram: null });
    expect(await db.models.AccountStat.countDocuments({ accountId: acc })).toBe(1);
  });
});

describe("analytics totals", () => {
  it("adds up posts, numbers, clicks and followers for the period, accounts and client", async () => {
    const a = await channel("TotalsA");
    const b = await channel("TotalsB");
    const p1 = await publish(a, "One https://kulhadcafe.in/1");
    const p2 = await publish(b, "Two");
    await db.models.PostStat.updateOne({ postId: p1 }, { $set: { metrics: { views: 1000, reach: 800, likes: null, comments: 5, shares: 2, saves: null, reactions: 30, forwards: 3, clicks: null }, status: "ok" } });
    await db.models.PostStat.updateOne({ postId: p2 }, { $set: { metrics: { views: 500, reach: null, likes: null, comments: 1, shares: 0, saves: null, reactions: 10, forwards: 0, clicks: null }, status: "partial", note: "Reconnect this account to see all its numbers." } });
    const link = (await db.models.ShortLink.findOne({ postId: p1 }).lean())!;
    const now = new Date();
    await db.recordClick(String(link._id), now);
    await db.recordClick(String(link._id), now);
    const today = new Date().toISOString().slice(0, 10);
    await db.saveFollowers({ workspaceId: ws, accountId: a, platform: "telegram" }, "2000-01-01", 900);
    await db.saveFollowers({ workspaceId: ws, accountId: a, platform: "telegram" }, today, 950);

    const from = new Date(Date.now() - 86_400_000);
    const to = new Date(Date.now() + 86_400_000);
    const yesterday = from.toISOString().slice(0, 10);
    const tomorrow = to.toISOString().slice(0, 10);
    const r = await db.analyticsFor(ws, { from, to, firstDay: yesterday, lastDay: tomorrow, timezone: "UTC", accountIds: [a, b] }, [yesterday, today, tomorrow]);
    expect(r.totals.posts).toBe(2);
    expect(r.totals.metrics.views).toBe(1500);
    expect(r.totals.engagements).toBe(5 + 2 + 30 + 3 + 1 + 10);
    expect(r.totals.linkClicks).toBe(2);
    // Only A has counts (B was connected after the day's count): 950 now, 900 before the period.
    expect(r.totals).toMatchObject({ followers: 950, followerChange: 50 });
    expect(r.days.find((d) => d.day === today)).toMatchObject({ posts: 2, views: 1500, linkClicks: 2 });
    expect(r.topPosts[0]).toMatchObject({ postId: p1, linkClicks: 2 });
    const rowB = r.accounts.find((x) => x.accountId === b)!;
    expect(rowB.notes).toEqual(["Reconnect this account to see all its numbers."]);
    const rowA = r.accounts.find((x) => x.accountId === a)!;
    expect(rowA).toMatchObject({ posts: 1, linkClicks: 2, followers: 950, followerChange: 50 });

    // A post that went to both accounts is one post (each account counts it once).
    await publish([a, b], "Both");
    const both = await db.analyticsFor(ws, { from, to, firstDay: yesterday, lastDay: tomorrow, timezone: "UTC", accountIds: [a, b] }, [yesterday, today, tomorrow]);
    expect(both.totals.posts).toBe(3);
    expect(both.days.find((d) => d.day === today)?.posts).toBe(3);
    expect(both.byPlatform).toMatchObject([{ platform: "telegram", posts: 3 }]);
    expect(both.accounts.find((x) => x.accountId === a)?.posts).toBe(2);

    // One account only.
    const one = await db.analyticsFor(ws, { from, to, firstDay: yesterday, lastDay: tomorrow, timezone: "UTC", accountIds: [b] }, []);
    expect(one.totals).toMatchObject({ posts: 2, linkClicks: 0 });
    // Another workspace sees none of it.
    const other = await db.createUserWithWorkspace({ name: "Other", email: `o-${randomUUID()}@example.com`, passwordHash: "x" });
    const none = await db.analyticsFor(other.workspaceId, { from, to, firstDay: yesterday, lastDay: tomorrow, timezone: "UTC" }, []);
    expect(none.totals.posts).toBe(0);
    await expect(db.postStatsFor(other.workspaceId, p1)).rejects.toMatchObject({ status: 404 });
    await expect(db.refreshPostStatsNow(other.workspaceId, p1)).rejects.toMatchObject({ status: 404 });
    await expect(db.postStatsFor(ws, "not-an-id")).rejects.toMatchObject({ status: 404 });
    // The post page's view.
    const rows = await db.postStatsFor(ws, p1);
    expect(rows[0]).toMatchObject({ accountId: a, linkClicks: 2, engagements: 40, metrics: { views: 1000 } });
  });

  it("backfill gives earlier published posts a stats record", async () => {
    const acc = await channel("Backfill");
    const postId = await publish(acc, "Old one");
    await db.models.PostStat.deleteOne({ postId });
    expect(await db.backfillPostStats(new Date(Date.now() - 86_400_000))).toBeGreaterThanOrEqual(1);
    expect(await statOf(postId)).toMatchObject({ status: "pending" });
  });
});
