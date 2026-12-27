/**
 * Posts and publish jobs. The database is the source of truth (an outbox): the queue only wakes
 * the worker up. Every state change is one conditional update ("move from X to Y only if it is
 * still X"), so two workers, a sweeper and a person clicking can't both act on the same job.
 *
 *   scheduled/retrying ──claimDueJobs──▶ queued ──startJob──▶ publishing ──finishJob──▶ published
 *                                                                        ├─ retryable ─▶ retrying
 *                                                                        ├─ permanent ─▶ failed
 *                                                                        └─ ambiguous ─▶ needs_verification
 */
import { Types, type ClientSession } from "mongoose";
import {
  HANDOFF_CODE,
  MAX_PUBLISH_ATTEMPTS,
  conflict,
  invalid,
  notFound,
  postStatusFrom,
  type ErrorClass,
  type JobStatus,
  type PlatformId,
  type PostStatus,
} from "@posthub/core";
import { connectDb, isDuplicateKeyError, withTransaction } from "../connection";
import { toDraftDTO, type DraftDTO } from "../dto-ai";
import { toJobDTO, toPostDTO, toPostSummaryDTO, type PostDTO, type PostSummaryDTO, type PublishJobDTO } from "../dto-publishing";
import { Account, ContentDraft, Post, PublishJob, type IJobHistory, type IPublishJob, type JobEvent } from "../models";
import { seedPostStat } from "./analytics";
import { recordAudit } from "./audit";
import { whatsappJobStats, type WhatsAppJobStats } from "./contacts";

const oid = (id: string, what: string) => {
  if (!Types.ObjectId.isValid(id)) throw notFound(what);
  return new Types.ObjectId(id);
};

const event = (e: { event: JobEvent; attempt: number; message?: string; ms?: number | null; by?: string | null; at?: Date }): IJobHistory => ({
  at: e.at ?? new Date(),
  attempt: e.attempt,
  event: e.event,
  message: e.message ?? "",
  ms: e.ms ?? null,
  by: e.by ? new Types.ObjectId(e.by) : null,
});

/** Keep the last 50 history entries per job. */
const pushHistory = (h: IJobHistory) => ({ history: { $each: [h], $slice: -50 } });

// ---------- creating ----------

export type PlannedJob = { accountId: string; platform: PlatformId; runAt: Date; offsetMs: number; publishAt?: Date | null; language: string; notes: string[] };

export const idempotencyKeyFor = (postId: string, accountId: string) => `post_${postId}_acct_${accountId}`;

/**
 * Turn a draft into a post with one job per account, in one transaction. The draft is claimed
 * (draft.postId) in the same transaction, so it can't be scheduled twice; the same requestId
 * returns the post already made, so a double click or a retried request is harmless.
 */
export async function createPost(input: {
  workspaceId: string;
  actorId: string;
  draftId: string;
  requestId: string;
  title: string;
  package: Record<string, unknown>;
  platforms: PlatformId[];
  scheduledAt: Date | null;
  timezone: string;
  spread: boolean;
  needsApproval: boolean;
  /** The person scheduling can approve: their scheduling is the approval. */
  approvedBy: string | null;
  jobs: PlannedJob[];
}): Promise<{ post: PostSummaryDTO; created: boolean }> {
  await connectDb();
  const ws = new Types.ObjectId(input.workspaceId);
  const existing = await Post.findOne({ workspaceId: ws, requestId: input.requestId }).lean();
  if (existing) return { post: toPostSummaryDTO(existing), created: false };
  if (!input.jobs.length) throw invalid("Pick at least one account");

  try {
    const post = await withTransaction(async (session) => {
      const postId = new Types.ObjectId();
      const draft = await ContentDraft.findOneAndUpdate(
        { _id: oid(input.draftId, "Draft"), workspaceId: ws, postId: null },
        { $set: { postId, returnedNote: null } },
        { session, returnDocument: "before" },
      ).lean();
      if (!draft) {
        const any = await ContentDraft.exists({ _id: input.draftId, workspaceId: ws }).session(session);
        if (!any) throw notFound("Draft");
        throw conflict("This draft has already been scheduled");
      }
      const now = new Date();
      const status: JobStatus = input.needsApproval ? "awaiting_approval" : "scheduled";
      const jobs = input.jobs.map((j) => ({
        _id: new Types.ObjectId(),
        workspaceId: ws,
        postId,
        accountId: new Types.ObjectId(j.accountId),
        platform: j.platform,
        idempotencyKey: idempotencyKeyFor(String(postId), j.accountId),
        status,
        runAt: j.runAt,
        offsetMs: j.offsetMs,
        publishAt: j.publishAt ?? null,
        language: j.language,
        attempts: 0,
        maxAttempts: MAX_PUBLISH_ATTEMPTS,
        notes: j.notes,
        history: [event({ event: input.needsApproval ? "held" : "approved", attempt: 0, message: input.needsApproval ? "Waiting for approval." : "Scheduled.", by: input.actorId, at: now })],
      }));
      const counts = { [status]: jobs.length };
      const [created] = await Post.create(
        [
          {
            _id: postId,
            workspaceId: ws,
            draftId: draft._id,
            title: input.title,
            package: input.package,
            platforms: input.platforms,
            status: postStatusFrom(jobs.map((j) => j.status)),
            scheduledAt: input.scheduledAt,
            timezone: input.timezone,
            spread: input.spread,
            requestId: input.requestId,
            approval: { required: input.needsApproval || input.approvedBy !== null, approvedBy: input.approvedBy, approvedAt: input.approvedBy ? now : null },
            retryOf: draft.retryOf?.postId ?? null,
            counts,
            nextRunAt: jobs.reduce<Date | null>((m, j) => (!m || j.runAt < m ? j.runAt : m), null),
            createdBy: input.actorId,
          },
        ],
        { session },
      );
      await PublishJob.insertMany(jobs, { session });
      // "Retry with edits": the failed jobs this post replaces point at it.
      if (draft.retryOf) {
        await PublishJob.updateMany(
          { postId: draft.retryOf.postId, accountId: { $in: input.jobs.map((j) => new Types.ObjectId(j.accountId)) }, status: { $in: ["failed", "needs_verification"] } },
          { $set: { supersededBy: postId } },
          { session },
        );
      }
      await recordAudit(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: input.needsApproval ? "post.submit" : "post.schedule",
          targetType: "post",
          targetId: String(postId),
          meta: { accounts: input.jobs.length, platforms: input.platforms, scheduledAt: input.scheduledAt?.toISOString() ?? "now" },
        },
        session,
      );
      return created!.toObject();
    });
    return { post: toPostSummaryDTO(post), created: true };
  } catch (err) {
    // Two identical requests raced: the loser returns the winner's post.
    if (isDuplicateKeyError(err)) {
      const again = await Post.findOne({ workspaceId: ws, requestId: input.requestId }).lean();
      if (again) return { post: toPostSummaryDTO(again), created: false };
    }
    throw err;
  }
}

// ---------- status ----------

/** Recompute a post's status, counts and next run time from its jobs. */
export async function refreshPostStatus(postId: string | Types.ObjectId, session?: ClientSession): Promise<PostStatus | null> {
  const jobs = await PublishJob.find({ postId }, { status: 1, runAt: 1 }, session ? { session } : {}).lean();
  if (!jobs.length) return null;
  const counts: Partial<Record<JobStatus, number>> = {};
  for (const j of jobs) counts[j.status] = (counts[j.status] ?? 0) + 1;
  const status = postStatusFrom(jobs.map((j) => j.status));
  const pending = jobs.filter((j) => j.status === "scheduled" || j.status === "retrying" || j.status === "awaiting_approval");
  const nextRunAt = pending.reduce<Date | null>((m, j) => (!m || j.runAt < m ? j.runAt : m), null);
  await Post.updateOne({ _id: postId }, { $set: { status, counts, nextRunAt } }, session ? { session } : {});
  return status;
}

// ---------- reading ----------

export const POST_TABS = {
  upcoming: ["pending_approval", "scheduled", "publishing"],
  attention: ["failed", "partially_published", "needs_verification"],
  published: ["published"],
  all: null,
} as const satisfies Record<string, readonly PostStatus[] | null>;
export type PostTab = keyof typeof POST_TABS;

export async function listPosts(workspaceId: string, tab: PostTab = "all", limit = 100): Promise<PostSummaryDTO[]> {
  await connectDb();
  const statuses = POST_TABS[tab];
  const q: Record<string, unknown> = { workspaceId };
  if (statuses) q.status = { $in: statuses };
  const sort: Record<string, 1 | -1> = tab === "upcoming" ? { nextRunAt: 1, createdAt: -1 } : { updatedAt: -1 };
  const docs = await Post.find(q).select("-package").sort(sort).limit(limit).lean();
  return docs.map((d) => toPostSummaryDTO(d as never));
}

export async function countPostsByTab(workspaceId: string): Promise<Record<Exclude<PostTab, "all">, number>> {
  await connectDb();
  const rows = await Post.aggregate<{ _id: PostStatus; n: number }>([{ $match: { workspaceId: new Types.ObjectId(workspaceId) } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
  const by = Object.fromEntries(rows.map((r) => [r._id, r.n])) as Partial<Record<PostStatus, number>>;
  const sum = (xs: readonly PostStatus[]) => xs.reduce((n, s) => n + (by[s] ?? 0), 0);
  return { upcoming: sum(POST_TABS.upcoming), attention: sum(POST_TABS.attention), published: sum(POST_TABS.published) };
}

export async function getPostIdByRequestId(workspaceId: string, requestId: string): Promise<string | null> {
  await connectDb();
  const p = await Post.findOne({ workspaceId, requestId }, { _id: 1 }).lean();
  return p ? String(p._id) : null;
}

export async function getPost(workspaceId: string, postId: string): Promise<{ post: PostDTO; jobs: PublishJobDTO[]; whatsapp: Record<string, WhatsAppJobStats> }> {
  await connectDb();
  const post = await Post.findOne({ _id: oid(postId, "Post"), workspaceId }).lean();
  if (!post) throw notFound("Post");
  const jobs = await PublishJob.find({ postId: post._id }).sort({ runAt: 1 }).lean();
  const accounts = await Account.find({ _id: { $in: jobs.map((j) => j.accountId) }, workspaceId }, { displayName: 1, handle: 1, status: 1, timezone: 1 }).lean();
  const byId = new Map(accounts.map((a) => [String(a._id), a]));
  // The stored status is refreshed just after each job changes; derive it from the jobs read here
  // so the page never shows a post as "publishing" next to accounts that are all done.
  const dto = toPostDTO(post);
  const counts: Partial<Record<JobStatus, number>> = {};
  for (const j of jobs) counts[j.status] = (counts[j.status] ?? 0) + 1;
  return {
    post: { ...dto, status: postStatusFrom(jobs.map((j) => j.status)), counts },
    jobs: jobs.map((j) => toJobDTO(j, byId.get(String(j.accountId)) ?? null)),
    // Per-recipient counts for WhatsApp jobs (sent, delivered, read, failed…).
    whatsapp: await whatsappJobStats(jobs.filter((j) => j.platform === "whatsapp").map((j) => String(j._id))),
  };
}

/** A job waiting for a person to post it by hand, with what they need to do it. */
export async function getHandoffJob(workspaceId: string, jobId: string): Promise<{ jobId: string; postId: string; platform: PlatformId; language: string; pkg: Record<string, unknown>; account: { id: string; displayName: string; handle: string | null; platformMeta: Record<string, unknown> } | null }> {
  await connectDb();
  const j = await jobFor(workspaceId, jobId);
  if (j.status !== "needs_verification" || j.lastError?.code !== HANDOFF_CODE) throw conflict("This account isn’t waiting for you to post it");
  const post = await Post.findOne({ _id: j.postId, workspaceId }, { package: 1 }).lean();
  if (!post) throw notFound("Post");
  const a = await Account.findOne({ _id: j.accountId, workspaceId }, { displayName: 1, handle: 1, platformMeta: 1 }).lean();
  return {
    jobId: String(j._id),
    postId: String(j.postId),
    platform: j.platform,
    language: j.language,
    pkg: post.package,
    account: a ? { id: String(a._id), displayName: a.displayName, handle: a.handle ?? null, platformMeta: (a.platformMeta ?? {}) as Record<string, unknown> } : null,
  };
}

/**
 * Jobs already planned for an account in [start, end): what a daily limit counts. When moving a
 * post, its own jobs are left out (they're the ones moving).
 */
export async function countAccountJobsBetween(accountId: string, start: Date, end: Date, excludePostId?: string): Promise<number> {
  await connectDb();
  return PublishJob.countDocuments({
    accountId,
    runAt: { $gte: start, $lt: end },
    status: { $nin: ["canceled", "failed"] },
    ...(excludePostId ? { postId: { $ne: new Types.ObjectId(excludePostId) } } : {}),
  });
}

// ---------- moving a post (calendar) ----------

/** Jobs that can still move: nothing sent, nothing started. */
export const MOVABLE: JobStatus[] = ["scheduled", "awaiting_approval"];

export type MovableJob = { id: string; accountId: string; platform: PlatformId; offsetMs: number; runAt: Date; status: JobStatus };

/** A post and the jobs of it that can still be moved. */
export async function getMovableJobs(workspaceId: string, postId: string): Promise<{ post: PostDTO; jobs: MovableJob[] }> {
  await connectDb();
  const post = await Post.findOne({ _id: oid(postId, "Post"), workspaceId }).lean();
  if (!post) throw notFound("Post");
  const jobs = await PublishJob.find({ postId: post._id, status: { $in: MOVABLE }, attempts: 0 }, { accountId: 1, platform: 1, offsetMs: 1, runAt: 1, status: 1 }).lean();
  return {
    post: toPostDTO(post),
    jobs: jobs.map((j) => ({ id: String(j._id), accountId: String(j.accountId), platform: j.platform, offsetMs: j.offsetMs ?? 0, runAt: j.runAt, status: j.status })),
  };
}

export type MovedJob = { jobId: string; runAt: Date; publishAt: Date | null; notes: string[] };

/**
 * Move a post's pending jobs to new times, all or nothing: if any job started (or changed) in the
 * meantime, nothing moves. Jobs that were already sent stay where they were.
 */
export async function moveJobs(workspaceId: string, actorId: string, postId: string, scheduledAt: Date, timezone: string, moves: MovedJob[]): Promise<void> {
  await connectDb();
  const pid = oid(postId, "Post");
  let from: Date | null = null;
  await withTransaction(async (session) => {
    const post = await Post.findOne({ _id: pid, workspaceId }, { scheduledAt: 1 }, { session }).lean();
    if (!post) throw notFound("Post");
    from = post.scheduledAt;
    for (const m of moves) {
      const r = await PublishJob.updateOne(
        { _id: oid(m.jobId, "Publish job"), postId: pid, status: { $in: MOVABLE }, attempts: 0 },
        {
          $set: { runAt: m.runAt, publishAt: m.publishAt, notes: m.notes },
          $push: pushHistory(event({ event: "rescheduled", attempt: 0, message: `Moved to ${scheduledAt.toISOString()}.`, by: actorId })),
        },
        { session },
      );
      if (r.matchedCount === 0) throw conflict("Part of this post started going out while you moved it. Nothing was moved");
    }
    await Post.updateOne({ _id: pid }, { $set: { scheduledAt, timezone } }, { session });
    await recordAudit(
      { workspaceId, actorId, action: "post.reschedule", targetType: "post", targetId: postId, meta: { from: from ? (from as Date).toISOString() : null, to: scheduledAt.toISOString(), jobs: moves.length } },
      session,
    );
  });
  await refreshPostStatus(pid);
}

export async function getPostIdForJob(workspaceId: string, jobId: string): Promise<string> {
  await connectDb();
  const j = await PublishJob.findOne({ _id: oid(jobId, "Publish job"), workspaceId }, { postId: 1 }).lean();
  if (!j) throw notFound("Publish job");
  return String(j.postId);
}

// ---------- people acting on posts ----------

async function jobFor(workspaceId: string, jobId: string) {
  const j = await PublishJob.findOne({ _id: oid(jobId, "Publish job"), workspaceId }).lean();
  if (!j) throw notFound("Publish job");
  return j;
}

/** Approve a post waiting for approval. A time that passed while it waited becomes "now" (plus its spread). */
export async function approvePost(workspaceId: string, actorId: string, postId: string, now = new Date()): Promise<void> {
  await connectDb();
  const post = await Post.findOne({ _id: oid(postId, "Post"), workspaceId }).lean();
  if (!post) throw notFound("Post");
  const jobs = await PublishJob.find({ postId: post._id, status: "awaiting_approval" }).lean();
  if (!jobs.length) throw conflict("This post isn't waiting for approval");
  for (const j of jobs) {
    const runAt = j.runAt < now ? new Date(now.getTime() + j.offsetMs) : j.runAt;
    await PublishJob.updateOne(
      { _id: j._id, status: "awaiting_approval" },
      { $set: { status: "scheduled", runAt }, $push: pushHistory(event({ event: "approved", attempt: j.attempts, message: "Approved.", by: actorId })) },
    );
  }
  await Post.updateOne({ _id: post._id }, { $set: { "approval.approvedBy": new Types.ObjectId(actorId), "approval.approvedAt": now } });
  await refreshPostStatus(post._id);
  await recordAudit({ workspaceId, actorId, action: "post.approve", targetType: "post", targetId: postId });
}

/**
 * Take a post back to its draft (to edit it, or an approver sending it back). Only while nothing
 * has been sent: jobs are canceled first, then if none had started the post is removed and the
 * draft reappears. If some had started, those keep going and the rest stay canceled.
 */
export async function sendBackToDraft(workspaceId: string, actorId: string, postId: string, note = ""): Promise<{ draftId: string | null; removed: boolean }> {
  await connectDb();
  const post = await Post.findOne({ _id: oid(postId, "Post"), workspaceId }).lean();
  if (!post) throw notFound("Post");
  await PublishJob.updateMany(
    { postId: post._id, status: { $in: ["awaiting_approval", "scheduled"] }, attempts: 0 },
    { $set: { status: "canceled", finishedAt: new Date() }, $push: pushHistory(event({ event: "canceled", attempt: 0, message: "Taken back to drafts.", by: actorId })) },
  );
  const started = await PublishJob.exists({ postId: post._id, $or: [{ status: { $ne: "canceled" } }, { attempts: { $gt: 0 } }] });
  if (started) {
    await refreshPostStatus(post._id);
    throw conflict("Some accounts have already started publishing, so this post can't go back to drafts. The ones that hadn't started are canceled");
  }
  await withTransaction(async (session) => {
    await PublishJob.deleteMany({ postId: post._id }, { session });
    await Post.deleteOne({ _id: post._id }, { session });
    if (post.draftId) {
      await ContentDraft.updateOne(
        { _id: post.draftId, workspaceId },
        { $set: { postId: null, returnedNote: note ? { note, by: new Types.ObjectId(actorId), at: new Date() } : null } },
        { session },
      );
    }
    await recordAudit({ workspaceId, actorId, action: note ? "post.send_back" : "post.unschedule", targetType: "post", targetId: postId, meta: { draftId: post.draftId ? String(post.draftId) : null } }, session);
  });
  return { draftId: post.draftId ? String(post.draftId) : null, removed: true };
}

const CANCELABLE: JobStatus[] = ["awaiting_approval", "scheduled", "queued", "retrying"];

export async function cancelJob(workspaceId: string, actorId: string, jobId: string): Promise<void> {
  await connectDb();
  const j = await jobFor(workspaceId, jobId);
  // A hand-off waiting for a person (Medium without a token) can be dropped too: "I won't post it there".
  const handoff = j.status === "needs_verification" && j.lastError?.code === HANDOFF_CODE;
  const r = await PublishJob.updateOne(
    handoff ? { _id: j._id, status: "needs_verification", "lastError.code": HANDOFF_CODE } : { _id: j._id, status: { $in: CANCELABLE } },
    { $set: { status: "canceled", finishedAt: new Date() }, $push: pushHistory(event({ event: "canceled", attempt: j.attempts, message: handoff ? "Not posted there; canceled." : "Canceled.", by: actorId })) },
  );
  if (r.modifiedCount === 0) throw conflict("This account is already publishing or done, so it can't be canceled");
  await refreshPostStatus(j.postId);
  await recordAudit({ workspaceId, actorId, action: "job.cancel", targetType: "publish_job", targetId: jobId, meta: { postId: String(j.postId) } });
}

export async function cancelPost(workspaceId: string, actorId: string, postId: string): Promise<number> {
  await connectDb();
  const post = await Post.findOne({ _id: oid(postId, "Post"), workspaceId }).lean();
  if (!post) throw notFound("Post");
  const r = await PublishJob.updateMany(
    { postId: post._id, status: { $in: CANCELABLE } },
    { $set: { status: "canceled", finishedAt: new Date() }, $push: pushHistory(event({ event: "canceled", attempt: 0, message: "Canceled.", by: actorId })) },
  );
  await refreshPostStatus(post._id);
  await recordAudit({ workspaceId, actorId, action: "post.cancel", targetType: "post", targetId: postId, meta: { canceled: r.modifiedCount } });
  return r.modifiedCount;
}

/** "Retry": a failed job (or one a person confirmed wasn't posted) goes again now, same idempotency key. */
async function rerun(workspaceId: string, actorId: string, j: IPublishJob, from: JobStatus, ev: JobEvent, message: string, now: Date): Promise<boolean> {
  const r = await PublishJob.updateOne(
    { _id: j._id, status: from, supersededBy: null },
    {
      $set: { status: "scheduled", runAt: now, attempts: 0, lastError: null, finishedAt: null, startedAt: null, queuedAt: null },
      $push: pushHistory(event({ event: ev, attempt: j.attempts, message, by: actorId })),
    },
  );
  return r.modifiedCount === 1;
}

export async function retryJob(workspaceId: string, actorId: string, jobId: string, now = new Date()): Promise<void> {
  await connectDb();
  const j = await jobFor(workspaceId, jobId);
  if (j.supersededBy) throw conflict("This account was already retried in another post");
  if (!(await rerun(workspaceId, actorId, j, "failed", "retried_by_user", "Retried by hand.", now))) throw conflict("Only a failed account can be retried");
  await refreshPostStatus(j.postId);
  await recordAudit({ workspaceId, actorId, action: "job.retry", targetType: "publish_job", targetId: jobId, meta: { postId: String(j.postId) } });
}

export async function retryFailedJobs(workspaceId: string, actorId: string, postId: string, now = new Date()): Promise<number> {
  await connectDb();
  const post = await Post.findOne({ _id: oid(postId, "Post"), workspaceId }).lean();
  if (!post) throw notFound("Post");
  const failed = await PublishJob.find({ postId: post._id, status: "failed", supersededBy: null }).lean();
  let n = 0;
  for (const j of failed) if (await rerun(workspaceId, actorId, j, "failed", "retried_by_user", "Retried by hand.", now)) n++;
  await refreshPostStatus(post._id);
  if (n) await recordAudit({ workspaceId, actorId, action: "post.retry_failed", targetType: "post", targetId: postId, meta: { jobs: n } });
  return n;
}

/**
 * A person settles a job we couldn't confirm: it was posted (optionally with its link), or it
 * wasn't and should go again. We never decide this ourselves: guessing wrong double-posts.
 */
export async function resolveJob(workspaceId: string, actorId: string, jobId: string, outcome: "posted" | "not_posted", url?: string, now = new Date()): Promise<void> {
  await connectDb();
  const j = await jobFor(workspaceId, jobId);
  if (outcome === "posted") {
    const r = await PublishJob.updateOne(
      { _id: j._id, status: "needs_verification" },
      {
        $set: { status: "published", finishedAt: now, result: { externalId: "", url: url ?? null, extra: { confirmedByPerson: true } } },
        $push: pushHistory(event({ event: "resolved_posted", attempt: j.attempts, message: "Confirmed as posted.", by: actorId })),
      },
    );
    if (r.modifiedCount === 0) throw conflict("This account isn't waiting for a check");
    await seedStats(j._id);
  } else if (!(await rerun(workspaceId, actorId, j, "needs_verification", "resolved_not_posted", "Confirmed as not posted; sending again.", now))) {
    throw conflict("This account isn't waiting for a check");
  }
  await refreshPostStatus(j.postId);
  await recordAudit({ workspaceId, actorId, action: `job.resolve_${outcome}`, targetType: "publish_job", targetId: jobId, meta: { postId: String(j.postId) } });
}

/** "Retry with edits": a new draft holding the post's content, for the accounts that failed. */
export async function draftFromFailedJobs(workspaceId: string, actorId: string, postId: string): Promise<DraftDTO> {
  await connectDb();
  const post = await Post.findOne({ _id: oid(postId, "Post"), workspaceId }).lean();
  if (!post) throw notFound("Post");
  const failed = await PublishJob.find({ postId: post._id, status: { $in: ["failed", "needs_verification"] }, supersededBy: null }).lean();
  if (!failed.length) throw conflict("No failed accounts to retry");
  const platforms = [...new Set(failed.map((j) => j.platform))];
  const pkg = post.package;
  const [doc] = await ContentDraft.create([
    {
      workspaceId,
      title: post.title,
      package: pkg,
      platforms,
      valid: true,
      issues: [],
      retryOf: { postId: post._id, accountIds: failed.map((j) => j.accountId) },
      createdBy: actorId,
      updatedBy: actorId,
    },
  ]);
  await recordAudit({ workspaceId, actorId, action: "post.retry_with_edits", targetType: "post", targetId: postId, meta: { draftId: String(doc!._id), accounts: failed.length } });
  return toDraftDTO(doc!.toObject());
}

// ---------- the worker ----------

/**
 * Move due jobs to "queued" and return them for the queue. Atomic per job, so two dispatchers
 * never hand out the same one.
 */
export async function claimDueJobs(now = new Date(), limit = 50, postId?: string): Promise<Array<{ id: string; attempts: number }>> {
  await connectDb();
  const out: Array<{ id: string; attempts: number }> = [];
  const posts = new Set<string>();
  for (let i = 0; i < limit; i++) {
    const j = await PublishJob.findOneAndUpdate(
      { status: { $in: ["scheduled", "retrying"] }, runAt: { $lte: now }, ...(postId ? { postId: new Types.ObjectId(postId) } : {}) },
      { $set: { status: "queued", queuedAt: now } },
      { sort: { runAt: 1 }, returnDocument: "after", projection: { _id: 1, attempts: 1, postId: 1 } },
    ).lean();
    if (!j) break;
    out.push({ id: String(j._id), attempts: j.attempts });
    posts.add(String(j.postId));
  }
  for (const p of posts) await refreshPostStatus(p);
  return out;
}

/** Which account a queued job is for, without claiming it (for the per-account throttle). */
export async function peekQueuedJob(jobId: string): Promise<{ accountId: string; platform: PlatformId } | null> {
  await connectDb();
  if (!Types.ObjectId.isValid(jobId)) return null;
  const j = await PublishJob.findOne({ _id: jobId, status: "queued" }, { accountId: 1, platform: 1 }).lean();
  return j ? { accountId: String(j.accountId), platform: j.platform } : null;
}

export type ClaimedJob = Pick<IPublishJob, "_id" | "workspaceId" | "postId" | "accountId" | "platform" | "idempotencyKey" | "language" | "attempts" | "maxAttempts" | "progress" | "publishAt">;

/** Record a step of a multi-step publish (merged into what's there). Only while publishing. */
export async function saveJobProgress(jobId: string, patch: Record<string, unknown>): Promise<void> {
  await connectDb();
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`progress.${k}`, v]));
  if (!Object.keys(set).length) return;
  const r = await PublishJob.updateOne({ _id: oid(jobId, "Publish job"), status: "publishing" }, { $set: set });
  if (r.matchedCount === 0) throw conflict("Job is not publishing");
}

/** queued → publishing, counting the attempt. Null if someone canceled it or another worker took it. */
export async function startJob(jobId: string, now = new Date()): Promise<ClaimedJob | null> {
  await connectDb();
  const j = await PublishJob.findOneAndUpdate(
    { _id: oid(jobId, "Publish job"), status: "queued" },
    { $set: { status: "publishing", startedAt: now }, $inc: { attempts: 1 } },
    { returnDocument: "after", projection: { history: 0, notes: 0 } },
  ).lean();
  if (!j) return null;
  await refreshPostStatus(j.postId);
  return j;
}

export type JobOutcome =
  | { kind: "published"; externalId: string; url: string | null; extra?: Record<string, unknown>; ms: number; notes?: string[] }
  | { kind: "error"; class: ErrorClass; code: string; message: string; ms: number; retryAfterMs?: number; countsAsAttempt?: boolean };

/**
 * publishing → published / retrying / failed / needs_verification. `backoff` gives the delay for
 * a retryable error when the platform didn't say how long to wait.
 */
export async function finishJob(jobId: string, outcome: JobOutcome, backoff: (attempt: number) => number, now = new Date()): Promise<JobStatus> {
  await connectDb();
  const j = await PublishJob.findOne({ _id: jobId, status: "publishing" }).lean();
  if (!j) throw conflict("Job is not publishing");
  let set: Record<string, unknown>;
  let next: JobStatus;
  let ev: JobEvent;
  let message: string;
  let attempts = j.attempts;
  if (outcome.kind === "published") {
    next = "published";
    ev = "published";
    message = [outcome.url ? `Published: ${outcome.url}` : "Published.", ...(outcome.notes ?? [])].join(" ");
    set = { status: next, finishedAt: now, lastError: null, result: { externalId: outcome.externalId, url: outcome.url, extra: outcome.extra ?? {} } };
    // Something that went out but not quite as planned (a first comment that failed) stays visible.
    if (outcome.notes?.length) set.notes = [...(j.notes ?? []), ...outcome.notes];
  } else {
    const error = { class: outcome.class, code: outcome.code, message: outcome.message, at: now };
    if (outcome.countsAsAttempt === false) attempts = Math.max(0, attempts - 1);
    message = outcome.message;
    if (outcome.class === "retryable" && attempts < j.maxAttempts) {
      next = "retrying";
      ev = outcome.countsAsAttempt === false ? "waiting" : "retryable";
      set = { status: next, attempts, lastError: error, runAt: new Date(now.getTime() + (outcome.retryAfterMs ?? backoff(attempts))), queuedAt: null };
    } else if (outcome.class === "ambiguous") {
      next = "needs_verification";
      ev = "ambiguous";
      set = { status: next, attempts, lastError: error, finishedAt: now };
    } else {
      next = "failed";
      ev = "permanent";
      if (outcome.class === "retryable") message = `${outcome.message} Gave up after ${attempts} attempts.`;
      set = { status: next, attempts, lastError: { ...error, message }, finishedAt: now };
    }
  }
  const r = await PublishJob.updateOne({ _id: j._id, status: "publishing" }, { $set: set, $push: pushHistory(event({ event: ev, attempt: j.attempts, message, ms: outcome.ms, at: now })) });
  if (r.modifiedCount === 0) throw conflict("Job is not publishing");
  await refreshPostStatus(j.postId);
  if (next === "published") await seedStats(j._id);
  return next;
}

/**
 * The published job's stats record. A failure here must not undo the publish: the worker's
 * backfill makes any record that is missing.
 */
async function seedStats(jobId: Types.ObjectId): Promise<void> {
  try {
    const j = await PublishJob.findById(jobId, { workspaceId: 1, postId: 1, accountId: 1, platform: 1, finishedAt: 1, result: 1 }).lean();
    if (j) await seedPostStat(j as never);
  } catch {
    // Left for the backfill.
  }
}

/** Give a queued job back without trying it (the account is busy, or its media is still being made). */
export async function deferJob(jobId: string, until: Date, reason: string): Promise<boolean> {
  await connectDb();
  const j = await PublishJob.findOneAndUpdate(
    { _id: oid(jobId, "Publish job"), status: "queued" },
    { $set: { status: "retrying", runAt: until, queuedAt: null } },
    { projection: { postId: 1, attempts: 1 } },
  ).lean();
  if (!j) return false;
  if (reason) await PublishJob.updateOne({ _id: j._id }, { $push: pushHistory(event({ event: "waiting", attempt: j.attempts, message: reason })) });
  await refreshPostStatus(j.postId);
  return true;
}

/**
 * Jobs the queue lost or a worker died on.
 *   queued for over `queuedBefore`  → returned to be queued again (never started, so safe).
 *   publishing since `startedBefore` → needs_verification: the request may have gone out.
 */
export async function sweepStuckJobs(queuedBefore: Date, startedBefore: Date, now = new Date()): Promise<{ requeue: Array<{ id: string; attempts: number }>; lost: number }> {
  await connectDb();
  const queued = await PublishJob.find({ status: "queued", queuedAt: { $lt: queuedBefore } }, { _id: 1, attempts: 1 }).limit(200).lean();
  if (queued.length) await PublishJob.updateMany({ _id: { $in: queued.map((q) => q._id) }, status: "queued" }, { $set: { queuedAt: now } });
  const dead = await PublishJob.find({ status: "publishing", startedAt: { $lt: startedBefore } }, { _id: 1, attempts: 1, postId: 1 }).limit(200).lean();
  let lost = 0;
  for (const d of dead) {
    const r = await PublishJob.updateOne(
      { _id: d._id, status: "publishing" },
      {
        $set: { status: "needs_verification", finishedAt: now, lastError: { class: "ambiguous", code: "worker_lost", message: "The worker stopped while sending. Check the account to see whether it was posted.", at: now } },
        $push: pushHistory(event({ event: "worker_lost", attempt: d.attempts, message: "The worker stopped while sending." })),
      },
    );
    if (r.modifiedCount) {
      lost++;
      await refreshPostStatus(d.postId);
    }
  }
  return { requeue: queued.map((q) => ({ id: String(q._id), attempts: q.attempts })), lost };
}

/** For the worker: the post's frozen package and the account (with settings) a job publishes to. */
export async function loadJobContext(job: ClaimedJob) {
  await connectDb();
  const [post, account] = await Promise.all([
    Post.findOne({ _id: job.postId, workspaceId: job.workspaceId }, { package: 1, timezone: 1 }).lean(),
    Account.findOne({ _id: job.accountId, workspaceId: job.workspaceId }).lean(),
  ]);
  return { post, account };
}

/** A job found the account broken (bad token, bot removed): flag it so the UI says "Reconnect". */
export async function markAccountProblem(accountId: string | Types.ObjectId, reason: string): Promise<void> {
  await connectDb();
  await Account.updateOne({ _id: accountId }, { $set: { status: "error", statusReason: reason } });
}

/** Result of a health check. */
export async function setAccountHealth(accountId: string | Types.ObjectId, ok: boolean, reason: string | null, now = new Date()): Promise<void> {
  await connectDb();
  await Account.updateOne(
    { _id: accountId },
    ok ? { $set: { status: "active", statusReason: null, lastVerifiedAt: now } } : { $set: { status: "error", statusReason: reason, lastVerifiedAt: now } },
  );
}

/** Accounts a health check should look at: real (not sample) accounts on the given platforms. */
export async function accountsForHealthCheck(platforms: PlatformId[], checkedBefore: Date, limit = 500): Promise<Array<{ id: string; workspaceId: string; platform: PlatformId }>> {
  await connectDb();
  const docs = await Account.find(
    { platform: { $in: platforms }, "platformMeta.sample": { $ne: true }, $or: [{ lastVerifiedAt: null }, { lastVerifiedAt: { $lt: checkedBefore } }] },
    { workspaceId: 1, platform: 1 },
  )
    .sort({ lastVerifiedAt: 1 })
    .limit(limit)
    .lean();
  return docs.map((d) => ({ id: String(d._id), workspaceId: String(d.workspaceId), platform: d.platform }));
}
