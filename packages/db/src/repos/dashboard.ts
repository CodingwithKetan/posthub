/**
 * Read models for the calendar, the approvals queue and the dashboard. Everything here is derived
 * from posts and jobs (the source of truth); nothing is stored separately.
 */
import { Types } from "mongoose";
import { HANDOFF_CODE, postStatusFrom, type AccountStatus, type JobStatus, type PlatformId, type PostStatus } from "@posthub/core";
import { connectDb } from "../connection";
import { Account, Post, PublishJob, UsageLog, User } from "../models";

const wsId = (id: string) => new Types.ObjectId(id);

// ---------- calendar ----------

export type CalendarAccount = { id: string; displayName: string; platform: PlatformId; status: JobStatus };
export type CalendarItem = {
  postId: string;
  title: string;
  status: PostStatus;
  /** When the first of its accounts (in range) goes out, or went out. */
  at: string;
  platforms: PlatformId[];
  accounts: CalendarAccount[];
  /** Whether it can still be moved (it has accounts that haven't started). */
  movable: boolean;
  timezone: string;
};

const MOVABLE: JobStatus[] = ["scheduled", "awaiting_approval"];
const SENT: JobStatus[] = ["published", "failed", "needs_verification"];

/**
 * Posts with an account going out (or gone out) in [from, to). The time shown is when the platform
 * makes it public (YouTube's own schedule) or when it was sent, else when it's planned.
 */
export async function calendarItems(workspaceId: string, from: Date, to: Date): Promise<CalendarItem[]> {
  await connectDb();
  const jobs = await PublishJob.find(
    { workspaceId: wsId(workspaceId), status: { $ne: "canceled" }, $or: [{ runAt: { $gte: from, $lt: to } }, { publishAt: { $gte: from, $lt: to } }, { finishedAt: { $gte: from, $lt: to } }] },
    { postId: 1, accountId: 1, platform: 1, status: 1, runAt: 1, publishAt: 1, finishedAt: 1, attempts: 1 },
  )
    .limit(5000)
    .lean();
  const when = (j: (typeof jobs)[number]) => (SENT.includes(j.status) && j.finishedAt ? j.finishedAt : (j.publishAt ?? j.runAt));
  const byPost = new Map<string, typeof jobs>();
  for (const j of jobs) {
    const t = when(j);
    if (t < from || t >= to) continue;
    const k = String(j.postId);
    byPost.set(k, [...(byPost.get(k) ?? []), j]);
  }
  if (!byPost.size) return [];
  const postIds = [...byPost.keys()].map((id) => new Types.ObjectId(id));
  const [posts, allJobs] = await Promise.all([
    Post.find({ _id: { $in: postIds }, workspaceId }, { title: 1, timezone: 1, package: 1 }).lean(),
    PublishJob.find({ postId: { $in: postIds } }, { postId: 1, status: 1, attempts: 1 }).lean(),
  ]);
  const accIds = [...new Set(jobs.map((j) => String(j.accountId)))];
  const accounts = await Account.find({ _id: { $in: accIds } }, { displayName: 1 }).lean();
  const names = new Map(accounts.map((a) => [String(a._id), a.displayName]));
  const statusesOf = new Map<string, JobStatus[]>();
  const movableOf = new Set<string>();
  for (const j of allJobs) {
    const k = String(j.postId);
    statusesOf.set(k, [...(statusesOf.get(k) ?? []), j.status]);
    if (MOVABLE.includes(j.status) && (j.attempts ?? 0) === 0) movableOf.add(k);
  }
  const out: CalendarItem[] = [];
  for (const p of posts) {
    const k = String(p._id);
    const js = byPost.get(k)!;
    const at = js.reduce((m, j) => (when(j) < m ? when(j) : m), when(js[0]!));
    out.push({
      postId: k,
      title: p.title || ((p.package as { text?: { title?: string } })?.text?.title ?? "") || "Untitled post",
      status: postStatusFrom(statusesOf.get(k) ?? []),
      at: at.toISOString(),
      platforms: [...new Set(js.map((j) => j.platform))],
      accounts: js.map((j) => ({ id: String(j.accountId), displayName: names.get(String(j.accountId)) ?? "Removed account", platform: j.platform, status: j.status })),
      movable: movableOf.has(k),
      timezone: p.timezone,
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// ---------- approvals ----------

/** Posts waiting for approval, soonest first, with who submitted each. */
export async function approvalQueue(workspaceId: string, limit = 50): Promise<Array<{ postId: string; submittedBy: string; submittedAt: string }>> {
  await connectDb();
  const posts = await Post.find({ workspaceId, status: "pending_approval" }, { createdBy: 1, createdAt: 1 }).sort({ nextRunAt: 1, createdAt: 1 }).limit(limit).lean();
  const users = await User.find({ _id: { $in: posts.map((p) => p.createdBy) } }, { name: 1, email: 1 }).lean();
  const names = new Map(users.map((u) => [String(u._id), u.name || u.email]));
  return posts.map((p) => ({ postId: String(p._id), submittedBy: names.get(String(p.createdBy)) ?? "Someone who left", submittedAt: p.createdAt.toISOString() }));
}

export async function countPendingApprovals(workspaceId: string): Promise<number> {
  await connectDb();
  return Post.countDocuments({ workspaceId, status: "pending_approval" });
}

// ---------- dashboard ----------

export type NeedsYou = {
  failed: Array<{ postId: string; title: string; failed: number; at: string }>;
  checkNeeded: Array<{ postId: string; title: string; count: number; at: string }>;
  yourTurn: Array<{ postId: string; title: string; count: number; at: string }>;
  reconnect: Array<{ id: string; displayName: string; platform: PlatformId; status: AccountStatus; reason: string | null }>;
  approvals: number;
};

/** What a person has to act on: failures, checks, hand-offs, accounts, approvals. */
export async function needsYou(workspaceId: string): Promise<NeedsYou> {
  await connectDb();
  const ws = wsId(workspaceId);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [failedRows, verifyRows, accounts, approvals] = await Promise.all([
    // Failed jobs not retried since (a retry in another post supersedes them).
    PublishJob.aggregate<{ _id: Types.ObjectId; n: number; at: Date }>([
      { $match: { workspaceId: ws, status: "failed", supersededBy: null, finishedAt: { $gte: since } } },
      { $group: { _id: "$postId", n: { $sum: 1 }, at: { $max: "$finishedAt" } } },
      { $sort: { at: -1 } },
      { $limit: 500 },
    ]),
    PublishJob.aggregate<{ _id: { post: Types.ObjectId; handoff: boolean }; n: number; at: Date }>([
      { $match: { workspaceId: ws, status: "needs_verification" } },
      { $group: { _id: { post: "$postId", handoff: { $eq: ["$lastError.code", HANDOFF_CODE] } }, n: { $sum: 1 }, at: { $max: "$updatedAt" } } },
      { $sort: { at: -1 } },
      { $limit: 500 },
    ]),
    Account.find({ workspaceId, status: { $in: ["expired", "error", "expiring"] }, isSample: { $ne: true } }, { displayName: 1, platform: 1, status: 1, statusReason: 1 }).lean(),
    Post.countDocuments({ workspaceId, status: "pending_approval" }),
  ]);
  const ids = [...failedRows.map((r) => r._id), ...verifyRows.map((r) => r._id.post)];
  const posts = await Post.find({ _id: { $in: ids } }, { title: 1 }).lean();
  const title = new Map(posts.map((p) => [String(p._id), p.title || "Untitled post"]));
  const row = (id: Types.ObjectId, n: number, at: Date) => ({ postId: String(id), title: title.get(String(id)) ?? "Untitled post", at: at.toISOString(), n });
  return {
    failed: failedRows.filter((r) => title.has(String(r._id))).map((r) => {
      const x = row(r._id, r.n, r.at);
      return { postId: x.postId, title: x.title, at: x.at, failed: x.n };
    }),
    checkNeeded: verifyRows.filter((r) => !r._id.handoff).map((r) => {
      const x = row(r._id.post, r.n, r.at);
      return { postId: x.postId, title: x.title, at: x.at, count: x.n };
    }),
    yourTurn: verifyRows.filter((r) => r._id.handoff).map((r) => {
      const x = row(r._id.post, r.n, r.at);
      return { postId: x.postId, title: x.title, at: x.at, count: x.n };
    }),
    reconnect: accounts
      .sort((a, b) => (a.status === "expiring" ? 1 : 0) - (b.status === "expiring" ? 1 : 0))
      .map((a) => ({ id: String(a._id), displayName: a.displayName, platform: a.platform, status: a.status, reason: a.statusReason ?? null })),
    approvals,
  };
}

export type ResultRow = { published: number; failed: number; check: number; canceled: number };
export type Results = {
  since: string;
  total: ResultRow;
  byPlatform: Array<{ platform: PlatformId } & ResultRow>;
  byAccount: Array<{ accountId: string; displayName: string; platform: PlatformId } & ResultRow>;
};

/** How publishing went in the last N days, per platform and account (from the jobs, not the platforms). */
export async function publishResults(workspaceId: string, days = 30): Promise<Results> {
  await connectDb();
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await PublishJob.aggregate<{ _id: { account: Types.ObjectId; platform: PlatformId; status: JobStatus }; n: number }>([
    { $match: { workspaceId: wsId(workspaceId), status: { $in: ["published", "failed", "needs_verification", "canceled"] }, finishedAt: { $gte: since } } },
    { $group: { _id: { account: "$accountId", platform: "$platform", status: "$status" }, n: { $sum: 1 } } },
  ]);
  const key: Partial<Record<JobStatus, keyof ResultRow>> = { published: "published", failed: "failed", needs_verification: "check", canceled: "canceled" };
  const empty = (): ResultRow => ({ published: 0, failed: 0, check: 0, canceled: 0 });
  const total = empty();
  const byPlatform = new Map<PlatformId, ResultRow>();
  const byAccount = new Map<string, ResultRow & { platform: PlatformId }>();
  for (const r of rows) {
    const k = key[r._id.status];
    if (!k) continue;
    total[k] += r.n;
    const p = byPlatform.get(r._id.platform) ?? empty();
    p[k] += r.n;
    byPlatform.set(r._id.platform, p);
    const a = byAccount.get(String(r._id.account)) ?? { ...empty(), platform: r._id.platform };
    a[k] += r.n;
    byAccount.set(String(r._id.account), a);
  }
  const accounts = await Account.find({ _id: { $in: [...byAccount.keys()] } }, { displayName: 1 }).lean();
  const names = new Map(accounts.map((a) => [String(a._id), a.displayName]));
  const sent = (r: ResultRow) => r.published + r.failed + r.check;
  return {
    since: since.toISOString(),
    total,
    byPlatform: [...byPlatform.entries()].map(([platform, r]) => ({ platform, ...r })).sort((a, b) => sent(b) - sent(a)),
    byAccount: [...byAccount.entries()]
      .map(([accountId, r]) => ({ accountId, displayName: names.get(accountId) ?? "Removed account", ...r }))
      .sort((a, b) => sent(b) - sent(a)),
  };
}

/** AI spend since a moment (the start of the month). Null cost: some calls had no known price. */
export async function aiSpendSince(workspaceId: string, since: Date): Promise<{ calls: number; costUsd: number; unpriced: number }> {
  await connectDb();
  const [r] = await UsageLog.aggregate<{ calls: number; cost: number; unpriced: number }>([
    { $match: { workspaceId: wsId(workspaceId), createdAt: { $gte: since } } },
    {
      $group: {
        _id: null,
        calls: { $sum: 1 },
        cost: { $sum: { $ifNull: ["$costUsd", 0] } },
        unpriced: { $sum: { $cond: [{ $and: [{ $eq: ["$costUsd", null] }, { $gt: [{ $add: ["$inputTokens", "$outputTokens"] }, 0] }] }, 1, 0] } },
      },
    },
  ]);
  return { calls: r?.calls ?? 0, costUsd: r?.cost ?? 0, unpriced: r?.unpriced ?? 0 };
}
