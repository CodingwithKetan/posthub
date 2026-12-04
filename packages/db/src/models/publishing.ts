import mongoose, { Schema, type Model, type Types } from "mongoose";
import { ERROR_CLASSES, JOB_STATUSES, PLATFORMS, POST_STATUSES, type ErrorClass, type JobStatus, type PlatformId, type PostStatus } from "@posthub/core";

const define = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);

/**
 * A Post is what was scheduled: a frozen copy of the draft's package, so later edits to anything
 * else can't change what goes out. Its status is a summary of its jobs' statuses (the jobs are
 * the truth; see postStatusFrom).
 */
export interface IPost {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  draftId: Types.ObjectId | null;
  title: string;
  package: Record<string, unknown>;
  platforms: PlatformId[];
  status: PostStatus;
  /** When the person asked for it (null = "now"). Each job's runAt adds its spread offset. */
  scheduledAt: Date | null;
  timezone: string;
  spread: boolean;
  /** From the browser; makes "Publish" safe to press twice. */
  requestId: string;
  approval: { required: boolean; approvedBy: Types.ObjectId | null; approvedAt: Date | null };
  /** The post whose failed accounts this one retries ("Retry with edits"). */
  retryOf: Types.ObjectId | null;
  /** Job counts by status, refreshed with the status. */
  counts: Partial<Record<JobStatus, number>>;
  /** Earliest pending job time, for sorting upcoming posts. */
  nextRunAt: Date | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const PostSchema = new Schema<IPost>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    draftId: { type: Schema.Types.ObjectId, ref: "ContentDraft", default: null },
    title: { type: String, default: "" },
    package: { type: Schema.Types.Mixed, required: true },
    platforms: [{ type: String, enum: PLATFORMS }],
    status: { type: String, enum: POST_STATUSES, required: true },
    scheduledAt: { type: Date, default: null },
    timezone: { type: String, required: true },
    spread: { type: Boolean, default: true },
    requestId: { type: String, required: true },
    approval: {
      required: { type: Boolean, default: false },
      approvedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
      approvedAt: { type: Date, default: null },
    },
    retryOf: { type: Schema.Types.ObjectId, ref: "Post", default: null },
    counts: { type: Schema.Types.Mixed, default: {} },
    nextRunAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true, minimize: false },
);
PostSchema.index({ workspaceId: 1, requestId: 1 }, { unique: true });
PostSchema.index({ workspaceId: 1, status: 1, nextRunAt: 1 });
PostSchema.index({ workspaceId: 1, createdAt: -1 });
export const Post = define("Post", PostSchema);

export const JOB_EVENTS = ["published", "retryable", "permanent", "ambiguous", "waiting", "held", "canceled", "approved", "rescheduled", "retried_by_user", "resolved_posted", "resolved_not_posted", "worker_lost"] as const;
export type JobEvent = (typeof JOB_EVENTS)[number];

export interface IJobError {
  class: ErrorClass;
  code: string;
  message: string;
  at: Date;
}
export interface IJobHistory {
  at: Date;
  attempt: number;
  event: JobEvent;
  message: string;
  ms: number | null;
  by: Types.ObjectId | null;
}

/**
 * One job per (post × account). The idempotency key is unique in the collection, so the same
 * post can never be queued twice for an account; a retry reuses the job (and key). The state
 * machine only moves forward through atomic conditional updates (see repos/publishing).
 */
export interface IPublishJob {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  postId: Types.ObjectId;
  accountId: Types.ObjectId;
  platform: PlatformId;
  idempotencyKey: string;
  status: JobStatus;
  runAt: Date;
  /** Spread offset from the post's time, kept so approval can re-plan a time that has passed. */
  offsetMs: number;
  /**
   * When the platform itself makes the post public (YouTube's scheduled publishing). The job
   * runs earlier (runAt) to upload ahead of time. Null: public as soon as it's sent.
   */
  publishAt: Date | null;
  language: string;
  attempts: number;
  maxAttempts: number;
  queuedAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  lastError: IJobError | null;
  result: { externalId: string; url: string | null; extra: Record<string, unknown> } | null;
  notes: string[];
  /**
   * What a multi-step publish has done so far (an Instagram container id, Facebook photos already
   * uploaded), kept across attempts so a retry resumes instead of starting over.
   */
  progress: Record<string, unknown>;
  history: IJobHistory[];
  supersededBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const PublishJobSchema = new Schema<IPublishJob>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    postId: { type: Schema.Types.ObjectId, ref: "Post", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    platform: { type: String, enum: PLATFORMS, required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    status: { type: String, enum: JOB_STATUSES, required: true },
    runAt: { type: Date, required: true },
    offsetMs: { type: Number, default: 0 },
    publishAt: { type: Date, default: null },
    language: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, required: true },
    queuedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    lastError: {
      type: new Schema<IJobError>({ class: { type: String, enum: ERROR_CLASSES }, code: String, message: String, at: Date }, { _id: false }),
      default: null,
    },
    result: { type: Schema.Types.Mixed, default: null },
    notes: { type: [String], default: [] },
    progress: { type: Schema.Types.Mixed, default: {} },
    history: [
      new Schema<IJobHistory>(
        {
          at: Date,
          attempt: Number,
          event: { type: String, enum: JOB_EVENTS },
          message: String,
          ms: { type: Number, default: null },
          by: { type: Schema.Types.ObjectId, ref: "User", default: null },
        },
        { _id: false },
      ),
    ],
    supersededBy: { type: Schema.Types.ObjectId, ref: "Post", default: null },
  },
  { timestamps: true, minimize: false },
);
PublishJobSchema.index({ postId: 1, accountId: 1 }, { unique: true });
PublishJobSchema.index({ status: 1, runAt: 1 }); // dispatcher
PublishJobSchema.index({ status: 1, queuedAt: 1 }); // sweeper
PublishJobSchema.index({ status: 1, startedAt: 1 }); // sweeper
PublishJobSchema.index({ accountId: 1, runAt: 1 }); // daily caps
PublishJobSchema.index({ workspaceId: 1, status: 1 });
export const PublishJob = define("PublishJob", PublishJobSchema);

/**
 * A comment on a post, for whoever writes and whoever approves it. Kept on the draft too, so the
 * conversation survives "send back" (which removes the post) and the next submit.
 */
export interface IPostComment {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  postId: Types.ObjectId | null;
  draftId: Types.ObjectId | null;
  authorId: Types.ObjectId;
  body: string;
  createdAt: Date;
}
const PostCommentSchema = new Schema<IPostComment>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    postId: { type: Schema.Types.ObjectId, ref: "Post", default: null },
    draftId: { type: Schema.Types.ObjectId, ref: "ContentDraft", default: null },
    authorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    body: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
PostCommentSchema.index({ workspaceId: 1, postId: 1, createdAt: 1 });
PostCommentSchema.index({ workspaceId: 1, draftId: 1, createdAt: 1 });
export const PostComment = define("PostComment", PostCommentSchema);
