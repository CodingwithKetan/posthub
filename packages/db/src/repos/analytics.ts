/**
 * Analytics (Phase 11): post numbers read from the platforms, daily follower counts, and clicks
 * on PostHub's short links. Every read is scoped by workspaceId, except the worker's sweeps
 * (which see every workspace) and the public short-link redirect (which knows only a code).
 */
import { randomInt } from "node:crypto";
import { Types } from "mongoose";
import {
  EMPTY_METRICS,
  METRICS,
  STATS_PLATFORMS,
  addMetrics,
  engagements,
  localParts,
  nextStatFetch,
  notFound,
  type Metrics,
  type PlatformId,
  type StatStatus,
} from "@posthub/core";
import { connectDb, isDuplicateKeyError } from "../connection";
import { Account, AccountStat, LinkClickDay, Post, PostStat, PublishJob, ShortLink, type IPostStat } from "../models";

const oid = (id: string | Types.ObjectId) => (id instanceof Types.ObjectId ? id : new Types.ObjectId(id));

/** This workspace's post, or 404 (a malformed id too). */
async function postIdIn(workspaceId: string, postId: string): Promise<Types.ObjectId> {
  if (!Types.ObjectId.isValid(postId)) throw notFound("Post");
  const found = await Post.exists({ _id: postId, workspaceId: oid(workspaceId) });
  if (!found) throw notFound("Post");
  return found._id;
}

/** Why a platform has no numbers of its own, in words. */
const NO_STATS_NOTE: Partial<Record<PlatformId, string>> = {
  medium: "Medium doesn’t share post numbers. Clicks on its links are counted.",
};

// ---------- seeding and the read schedule ----------

export type SeedJob = {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  postId: Types.ObjectId;
  accountId: Types.ObjectId;
  platform: PlatformId;
  finishedAt: Date | null;
  result: { externalId: string; url: string | null; extra?: Record<string, unknown> } | null;
};

/** A published job gets its stats record (once), with its first read planned. */
export async function seedPostStat(job: SeedJob): Promise<void> {
  await connectDb();
  const publishedAt = job.finishedAt ?? new Date();
  const externalId = job.result?.externalId ?? "";
  const extra = job.result?.extra ?? {};
  const kind = job.platform === "instagram" && extra.kind === "story" ? "story" : "post";
  const readable = STATS_PLATFORMS.includes(job.platform) && !!externalId;
  await PostStat.updateOne(
    { publishJobId: job._id },
    {
      $setOnInsert: {
        workspaceId: job.workspaceId,
        postId: job.postId,
        accountId: job.accountId,
        platform: job.platform,
        externalId,
        kind,
        ref: { url: job.result?.url ?? null, extra },
        publishedAt,
        metrics: { ...EMPTY_METRICS },
        status: readable ? "pending" : "unavailable",
        note: readable ? null : (NO_STATS_NOTE[job.platform] ?? "This post has no id to read numbers for."),
        fetches: 0,
        nextFetchAt: readable ? nextStatFetch(publishedAt, 0, kind) : null,
      },
    },
    { upsert: true },
  );
}

/** Jobs published since `since` that have no stats record yet (from before Analytics existed). */
export async function backfillPostStats(since: Date, limit = 2000): Promise<number> {
  await connectDb();
  const jobs = await PublishJob.find({ status: "published", finishedAt: { $gte: since } }, { workspaceId: 1, postId: 1, accountId: 1, platform: 1, finishedAt: 1, result: 1 })
    .sort({ finishedAt: -1 })
    .limit(limit)
    .lean();
  if (!jobs.length) return 0;
  const have = new Set((await PostStat.find({ publishJobId: { $in: jobs.map((j) => j._id) } }, { publishJobId: 1 }).lean()).map((s) => String(s.publishJobId)));
  const missing = jobs.filter((j) => !have.has(String(j._id)));
  for (const j of missing) await seedPostStat(j as SeedJob);
  return missing.length;
}

export type DueStat = { id: string; publishJobId: string; externalId: string; kind: "post" | "story"; publishedAt: Date; fetches: number; ref: IPostStat["ref"] };
export type DueAccount = { workspaceId: string; accountId: string; platform: PlatformId; stats: DueStat[] };

/**
 * Stats due for a read, grouped by account (one platform call can cover several posts). Each is
 * leased for 30 minutes: a read the queue loses is tried again then.
 */
export async function claimDueStats(now = new Date(), limit = 500): Promise<DueAccount[]> {
  await connectDb();
  const due = await PostStat.find({ nextFetchAt: { $lte: now } }, { workspaceId: 1, accountId: 1, publishJobId: 1, platform: 1, externalId: 1, kind: 1, publishedAt: 1, fetches: 1, ref: 1 })
    .sort({ nextFetchAt: 1 })
    .limit(limit)
    .lean();
  if (!due.length) return [];
  await PostStat.updateMany({ _id: { $in: due.map((d) => d._id) }, nextFetchAt: { $lte: now } }, { $set: { nextFetchAt: new Date(now.getTime() + 30 * 60_000) } });
  const byAccount = new Map<string, DueAccount>();
  for (const d of due) {
    const key = String(d.accountId);
    const g = byAccount.get(key) ?? { workspaceId: String(d.workspaceId), accountId: key, platform: d.platform, stats: [] };
    g.stats.push({ id: String(d._id), publishJobId: String(d.publishJobId), externalId: d.externalId, kind: d.kind, publishedAt: d.publishedAt, fetches: d.fetches, ref: d.ref ?? { url: null, extra: {} } });
    byAccount.set(key, g);
  }
  return [...byAccount.values()];
}

export type StatResult = { metrics: Partial<Metrics>; status: Exclude<StatStatus, "pending">; note?: string | null };

/**
 * A read's result. The next read follows the schedule; `final` stops it (the post is gone, the
 * account was disconnected). A failed read keeps the numbers from the last good one.
 */
export async function saveStatResult(statId: string, r: StatResult, now = new Date(), opts: { final?: boolean } = {}): Promise<void> {
  await connectDb();
  const s = await PostStat.findById(statId, { publishedAt: 1, fetches: 1, kind: 1, metrics: 1 }).lean();
  if (!s) return;
  const fetches = s.fetches + 1;
  const $set: Record<string, unknown> = {
    status: r.status,
    note: r.note ?? null,
    fetches,
    fetchedAt: now,
    nextFetchAt: opts.final ? null : nextStatFetch(s.publishedAt, fetches, s.kind),
  };
  if (r.status !== "error") {
    // A metric the platform didn't send this time keeps its last value.
    for (const k of METRICS) {
      const v = r.metrics[k];
      if (v !== undefined) $set[`metrics.${k}`] = v === null ? (s.metrics?.[k] ?? null) : Math.max(0, Math.round(v));
    }
  }
  await PostStat.updateOne({ _id: s._id }, { $set });
}

/** "Refresh now" on a post: its readable stats are read at the next sweep. */
export async function refreshPostStatsNow(workspaceId: string, postId: string, now = new Date()): Promise<number> {
  await connectDb();
  const r = await PostStat.updateMany({ workspaceId: oid(workspaceId), postId: await postIdIn(workspaceId, postId), platform: { $in: STATS_PLATFORMS }, externalId: { $ne: "" } }, { $set: { nextFetchAt: now } });
  return r.modifiedCount;
}

// ---------- followers ----------

export type FollowerAccount = { workspaceId: string; accountId: string; platform: PlatformId };

/** Real accounts on these platforms without a follower count for their workspace's `day(tz)`. */
export async function accountsDueFollowers(platforms: readonly PlatformId[], dayFor: (workspaceId: string) => Promise<string>, limit = 300): Promise<Array<FollowerAccount & { day: string }>> {
  await connectDb();
  const accounts = await Account.find({ platform: { $in: platforms }, "platformMeta.sample": { $ne: true }, status: { $ne: "expired" } }, { workspaceId: 1, platform: 1 }).lean();
  const out: Array<FollowerAccount & { day: string }> = [];
  const days = new Map<string, string>();
  for (const a of accounts) {
    const ws = String(a.workspaceId);
    if (!days.has(ws)) days.set(ws, await dayFor(ws));
    out.push({ workspaceId: ws, accountId: String(a._id), platform: a.platform, day: days.get(ws)! });
  }
  if (!out.length) return [];
  const counted = await AccountStat.find({ accountId: { $in: out.map((o) => oid(o.accountId)) }, day: { $in: [...new Set(out.map((o) => o.day))] } }, { accountId: 1, day: 1 }).lean();
  const have = new Set(counted.map((s) => `${s.accountId}:${s.day}`));
  return out.filter((o) => !have.has(`${o.accountId}:${o.day}`)).slice(0, limit);
}

export async function saveFollowers(a: FollowerAccount, day: string, followers: number, now = new Date()): Promise<void> {
  await connectDb();
  await AccountStat.updateOne(
    { accountId: oid(a.accountId), day },
    { $set: { followers: Math.max(0, Math.round(followers)), at: now }, $setOnInsert: { workspaceId: oid(a.workspaceId), platform: a.platform } },
    { upsert: true },
  );
}

// ---------- short links ----------

const CODE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function newShortCode(): string {
  let s = "";
  for (let i = 0; i < 7; i++) s += CODE_CHARS[randomInt(CODE_CHARS.length)];
  return s;
}

export type ShortLinkJob = { id: string; workspaceId: string; postId: string; accountId: string; platform: PlatformId; timezone: string };

/**
 * One short code per link per job. A retry of the same job gets the same codes, so what is sent
 * the second time is what was sent the first.
 */
export async function ensureShortLinks(job: ShortLinkJob, urls: string[], makeCode: () => string = newShortCode): Promise<Record<string, string>> {
  await connectDb();
  const out: Record<string, string> = {};
  for (const url of [...new Set(urls)].slice(0, 50)) {
    for (let attempt = 0; ; attempt++) {
      try {
        const doc = await ShortLink.findOneAndUpdate(
          { publishJobId: oid(job.id), url },
          { $setOnInsert: { code: makeCode(), workspaceId: oid(job.workspaceId), postId: oid(job.postId), accountId: oid(job.accountId), platform: job.platform, timezone: job.timezone, clicks: 0, lastClickAt: null } },
          { upsert: true, returnDocument: "after", projection: { code: 1 } },
        ).lean();
        out[url] = doc!.code;
        break;
      } catch (err) {
        // Two links drew the same code (or two workers raced on one link): try again.
        if (!isDuplicateKeyError(err) || attempt >= 5) throw err;
      }
    }
  }
  return out;
}

export async function findShortLink(code: string): Promise<{ id: string; url: string } | null> {
  await connectDb();
  const l = await ShortLink.findOne({ code }, { url: 1 }).lean();
  return l ? { id: String(l._id), url: l.url } : null;
}

/** One person's click (bots and link previews are filtered out before this). */
export async function recordClick(linkId: string, now = new Date()): Promise<void> {
  await connectDb();
  const l = await ShortLink.findOneAndUpdate({ _id: oid(linkId) }, { $inc: { clicks: 1 }, $set: { lastClickAt: now } }, { projection: { workspaceId: 1, postId: 1, accountId: 1, platform: 1, timezone: 1 } }).lean();
  if (!l) return;
  const day = localParts(now, l.timezone || "UTC").date;
  await LinkClickDay.updateOne(
    { linkId: l._id, day },
    { $inc: { count: 1 }, $setOnInsert: { workspaceId: l.workspaceId, postId: l.postId, accountId: l.accountId, platform: l.platform } },
    { upsert: true },
  );
}

// ---------- reading it back ----------

const metricsOf = (m: Partial<Metrics> | undefined): Metrics => ({ ...EMPTY_METRICS, ...(m ?? {}) });

export type PostStatRow = {
  accountId: string;
  platform: PlatformId;
  status: StatStatus;
  note: string | null;
  metrics: Metrics;
  engagements: number | null;
  /** Null: no counted links (none in the post, or short links were off). 0: links nobody clicked. */
  linkClicks: number | null;
  fetchedAt: string | null;
  nextFetchAt: string | null;
};

/** A post's numbers, account by account. */
export async function postStatsFor(workspaceId: string, postId: string): Promise<PostStatRow[]> {
  await connectDb();
  const ws = oid(workspaceId);
  const pid = await postIdIn(workspaceId, postId);
  const [stats, links] = await Promise.all([PostStat.find({ workspaceId: ws, postId: pid }).lean(), ShortLink.find({ workspaceId: ws, postId: pid }, { accountId: 1, clicks: 1 }).lean()]);
  const clicks = new Map<string, number>();
  for (const l of links) clicks.set(String(l.accountId), (clicks.get(String(l.accountId)) ?? 0) + l.clicks);
  return stats.map((s) => {
    const m = metricsOf(s.metrics);
    return {
      accountId: String(s.accountId),
      platform: s.platform,
      status: s.status,
      note: s.note,
      metrics: m,
      engagements: engagements(m),
      linkClicks: clicks.get(String(s.accountId)) ?? null,
      fetchedAt: s.fetchedAt?.toISOString() ?? null,
      nextFetchAt: s.nextFetchAt?.toISOString() ?? null,
    };
  });
}

export type AnalyticsFilter = {
  /** Posts published in [from, to). */
  from: Date;
  to: Date;
  /** The same period as local days, for clicks and followers ("YYYY-MM-DD", inclusive). */
  firstDay: string;
  lastDay: string;
  timezone: string;
  /** Only these accounts (a client, a platform, one account). Undefined: all. */
  accountIds?: string[];
};

export type AnalyticsTotals = { posts: number; metrics: Metrics; engagements: number | null; linkClicks: number; followers: number | null; followerChange: number | null };
export type AnalyticsDay = { day: string; posts: number; views: number | null; engagements: number | null; linkClicks: number };
export type TopPost = { postId: string; title: string; publishedAt: string; platforms: PlatformId[]; accounts: number; metrics: Metrics; engagements: number | null; linkClicks: number | null };
export type AccountRow = {
  accountId: string;
  displayName: string;
  handle: string | null;
  platform: PlatformId;
  scopes: string[];
  posts: number;
  metrics: Metrics;
  engagements: number | null;
  /** Null: no counted links (none in the post, or short links were off). 0: links nobody clicked. */
  linkClicks: number | null;
  followers: number | null;
  followerChange: number | null;
  /** Posts whose numbers are partial or missing, and why. */
  notes: string[];
};
export type Analytics = { totals: AnalyticsTotals; days: AnalyticsDay[]; topPosts: TopPost[]; accounts: AccountRow[]; byPlatform: Array<{ platform: PlatformId; posts: number; metrics: Metrics; engagements: number | null; linkClicks: number | null }> };

const addTo = <K>(map: Map<K, number>, k: K, n: number) => map.set(k, (map.get(k) ?? 0) + n);

/** Everything the analytics page and the report show, for one period and set of accounts. */
export async function analyticsFor(workspaceId: string, f: AnalyticsFilter, days: string[]): Promise<Analytics> {
  await connectDb();
  const ws = oid(workspaceId);
  const accFilter = f.accountIds ? { accountId: { $in: f.accountIds.map(oid) } } : {};
  const [stats, clickDays, accounts] = await Promise.all([
    PostStat.find({ workspaceId: ws, publishedAt: { $gte: f.from, $lt: f.to }, ...accFilter }, { postId: 1, accountId: 1, platform: 1, publishedAt: 1, metrics: 1, status: 1, note: 1 }).lean(),
    LinkClickDay.find({ workspaceId: ws, day: { $gte: f.firstDay, $lte: f.lastDay }, ...accFilter }, { linkId: 1, postId: 1, accountId: 1, platform: 1, day: 1, count: 1 }).lean(),
    Account.find({ workspaceId: ws, ...(f.accountIds ? { _id: { $in: f.accountIds.map(oid) } } : {}) }, { displayName: 1, handle: 1, platform: 1, scopes: 1, platformMeta: 1 }).lean(),
  ]);
  const postIds = [...new Set(stats.map((s) => String(s.postId)))];
  const posts = await Post.find({ _id: { $in: postIds.map(oid) }, workspaceId: ws }, { title: 1 }).lean();
  const titles = new Map(posts.map((p) => [String(p._id), p.title || "Untitled post"]));
  // Which posts, accounts and platforms had short links at all: "–" there, not a misleading 0.
  const links = await ShortLink.find({ workspaceId: ws, $or: [{ postId: { $in: postIds.map(oid) } }, { _id: { $in: [...new Set(clickDays.map((c) => String(c.linkId)))].map(oid) } }], ...accFilter }, { postId: 1, accountId: 1, platform: 1 }).lean();
  const linked = new Set(links.flatMap((l) => [`p:${l.postId}`, `a:${l.accountId}`, `pl:${l.platform}`]));
  const clicksOr = (map: Map<string, number>, key: string, tag: string) => map.get(key) ?? (linked.has(`${tag}:${key}`) ? 0 : null);

  // Clicks in the period: by day, post, account and platform.
  const clicksByDay = new Map<string, number>();
  const clicksByPost = new Map<string, number>();
  const clicksByAccount = new Map<string, number>();
  const clicksByPlatform = new Map<PlatformId, number>();
  for (const c of clickDays) {
    addTo(clicksByDay, c.day, c.count);
    addTo(clicksByPost, String(c.postId), c.count);
    addTo(clicksByAccount, String(c.accountId), c.count);
    addTo(clicksByPlatform, c.platform, c.count);
  }

  // Followers: the last count on or before the last day, and the last one before the first day
  // (or the first one in the period, for an account connected during it).
  const accIds = accounts.map((a) => a._id);
  const followerDocs = accIds.length ? await AccountStat.find({ accountId: { $in: accIds }, day: { $lte: f.lastDay } }, { accountId: 1, day: 1, followers: 1 }).sort({ day: 1 }).lean() : [];
  const followers = new Map<string, { start: number | null; end: number | null }>();
  for (const d of followerDocs) {
    const k = String(d.accountId);
    const cur = followers.get(k) ?? { start: null, end: null };
    if (d.day < f.firstDay) cur.start = d.followers;
    else if (cur.start === null) cur.start = d.followers;
    cur.end = d.followers;
    followers.set(k, cur);
  }

  const dayRows = new Map<string, AnalyticsDay>(days.map((d) => [d, { day: d, posts: 0, views: null, engagements: null, linkClicks: clicksByDay.get(d) ?? 0 }]));
  const perPost = new Map<string, TopPost>();
  const perAccount = new Map<string, { posts: number; metrics: Metrics; notes: Set<string> }>();
  const perPlatform = new Map<PlatformId, { posts: Set<string>; metrics: Metrics }>();
  // Posts are counted once however many accounts they went to (accounts count their own).
  const postsByDay = new Map<string, Set<string>>();
  let total = { ...EMPTY_METRICS };
  for (const s of stats) {
    const m = metricsOf(s.metrics);
    total = addMetrics(total, m);
    const pid = String(s.postId);
    const day = localParts(s.publishedAt, f.timezone).date;
    const dr = dayRows.get(day);
    if (dr) {
      postsByDay.set(day, (postsByDay.get(day) ?? new Set()).add(pid));
      dr.posts = postsByDay.get(day)!.size;
      if (m.views !== null) dr.views = (dr.views ?? 0) + m.views;
      const e = engagements(m);
      if (e !== null) dr.engagements = (dr.engagements ?? 0) + e;
    }
    const tp = perPost.get(pid) ?? { postId: pid, title: titles.get(pid) ?? "Untitled post", publishedAt: s.publishedAt.toISOString(), platforms: [], accounts: 0, metrics: { ...EMPTY_METRICS }, engagements: null, linkClicks: clicksOr(clicksByPost, pid, "p") };
    tp.metrics = addMetrics(tp.metrics, m);
    tp.accounts++;
    if (!tp.platforms.includes(s.platform)) tp.platforms.push(s.platform);
    if (s.publishedAt.toISOString() < tp.publishedAt) tp.publishedAt = s.publishedAt.toISOString();
    perPost.set(pid, tp);
    const aid = String(s.accountId);
    const ar = perAccount.get(aid) ?? { posts: 0, metrics: { ...EMPTY_METRICS }, notes: new Set<string>() };
    ar.posts++;
    ar.metrics = addMetrics(ar.metrics, m);
    if ((s.status === "partial" || s.status === "unavailable" || s.status === "error") && s.note) ar.notes.add(s.note);
    perAccount.set(aid, ar);
    const pl = perPlatform.get(s.platform) ?? { posts: new Set<string>(), metrics: { ...EMPTY_METRICS } };
    pl.posts.add(pid);
    pl.metrics = addMetrics(pl.metrics, m);
    perPlatform.set(s.platform, pl);
  }

  const topPosts = [...perPost.values()]
    .map((p) => ({ ...p, engagements: engagements(p.metrics) }))
    .sort((a, b) => (b.metrics.views ?? -1) - (a.metrics.views ?? -1) || (b.engagements ?? -1) - (a.engagements ?? -1) || (b.linkClicks ?? -1) - (a.linkClicks ?? -1))
    .slice(0, 10);

  let followersNow: number | null = null;
  let followerChange: number | null = null;
  const accountRows: AccountRow[] = accounts
    .filter((a) => a.platformMeta?.sample !== true || perAccount.has(String(a._id)))
    .map((a) => {
      const k = String(a._id);
      const ar = perAccount.get(k);
      const fl = followers.get(k);
      const change = fl && fl.start !== null && fl.end !== null ? fl.end - fl.start : null;
      if (fl?.end != null) followersNow = (followersNow ?? 0) + fl.end;
      if (change !== null) followerChange = (followerChange ?? 0) + change;
      const m = ar?.metrics ?? { ...EMPTY_METRICS };
      return {
        accountId: k,
        displayName: a.displayName,
        handle: a.handle ?? null,
        platform: a.platform,
        scopes: a.scopes ?? [],
        posts: ar?.posts ?? 0,
        metrics: m,
        engagements: engagements(m),
        linkClicks: clicksOr(clicksByAccount, k, "a"),
        followers: fl?.end ?? null,
        followerChange: change,
        notes: [...(ar?.notes ?? [])],
      };
    })
    .sort((a, b) => b.posts - a.posts || (b.followers ?? -1) - (a.followers ?? -1) || a.displayName.localeCompare(b.displayName));

  const linkClicks = clickDays.reduce((a, c) => a + c.count, 0);
  return {
    totals: { posts: perPost.size, metrics: total, engagements: engagements(total), linkClicks, followers: followersNow, followerChange },
    days: [...dayRows.values()],
    topPosts,
    accounts: accountRows,
    byPlatform: [...perPlatform.entries()]
      .map(([platform, v]) => ({ platform, posts: v.posts.size, metrics: v.metrics, engagements: engagements(v.metrics), linkClicks: (clicksByPlatform.get(platform) ?? (linked.has(`pl:${platform}`) ? 0 : null)) }))
      .sort((a, b) => b.posts - a.posts),
  };
}

/** One account's follower counts, oldest first (for its page). */
export async function followerSeries(workspaceId: string, accountId: string, sinceDay: string): Promise<Array<{ day: string; followers: number }>> {
  await connectDb();
  const docs = await AccountStat.find({ workspaceId: oid(workspaceId), accountId: oid(accountId), day: { $gte: sinceDay } }, { day: 1, followers: 1 }).sort({ day: 1 }).lean();
  return docs.map((d) => ({ day: d.day, followers: d.followers }));
}

/** The worker's view of one stat (tests and the post page's refresh). */
export async function getPostStat(statId: string) {
  await connectDb();
  const s = await PostStat.findById(statId).lean();
  if (!s) throw notFound("Stat");
  return s;
}

/** What a stats reader may know about an account (never its tokens). Null: it was disconnected. */
export async function statsAccount(workspaceId: string, accountId: string) {
  await connectDb();
  const a = await Account.findOne({ _id: oid(accountId), workspaceId: oid(workspaceId) }, { encryptedTokens: 0 }).lean();
  if (!a) return null;
  return {
    id: String(a._id),
    platform: a.platform,
    externalId: a.externalId,
    displayName: a.displayName,
    handle: a.handle ?? null,
    status: a.status,
    scopes: [...(a.scopes ?? [])],
    platformMeta: (a.platformMeta ?? {}) as Record<string, unknown>,
    defaultLanguage: a.defaultLanguage ?? null,
    defaultHashtags: [...(a.defaultHashtags ?? [])],
    defaultSignature: a.defaultSignature ?? "",
  };
}

/** Every stat still being read for an account: the account was disconnected, so they stop. */
export async function stopStatsFor(accountId: string, note: string): Promise<void> {
  await connectDb();
  await PostStat.updateMany({ accountId: oid(accountId), nextFetchAt: { $ne: null } }, { $set: { nextFetchAt: null, note } });
}

