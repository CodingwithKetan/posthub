import mongoose, { Schema, type Model, type Types } from "mongoose";
import { METRICS, PLATFORMS, STAT_STATUSES, type Metrics, type PlatformId, type StatStatus } from "@posthub/core";

const define = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);

/**
 * One published post on one account (one PublishJob): its latest numbers from the platform, and
 * when to read them again (see nextStatFetch in core). Created when the job is published.
 */
export interface IPostStat {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  postId: Types.ObjectId;
  publishJobId: Types.ObjectId;
  accountId: Types.ObjectId;
  platform: PlatformId;
  /** The platform's id for the post (PublishJob.result.externalId). */
  externalId: string;
  /** "story" for Instagram Stories (their numbers last 24 hours). */
  kind: "post" | "story";
  /** What the publish result said beyond the id (Telegram message ids, a Facebook video's link). */
  ref: { url: string | null; extra: Record<string, unknown> };
  publishedAt: Date;
  metrics: Metrics;
  status: StatStatus;
  /** What's missing and why, in words ("Reconnect for views"). */
  note: string | null;
  fetches: number;
  fetchedAt: Date | null;
  /** Null: no more reads planned. */
  nextFetchAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const MetricsSchema = new Schema<Metrics>(Object.fromEntries(METRICS.map((m) => [m, { type: Number, default: null }])), { _id: false });
const PostStatSchema = new Schema<IPostStat>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    postId: { type: Schema.Types.ObjectId, ref: "Post", required: true },
    publishJobId: { type: Schema.Types.ObjectId, ref: "PublishJob", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    platform: { type: String, enum: PLATFORMS, required: true },
    externalId: { type: String, default: "" },
    kind: { type: String, enum: ["post", "story"], default: "post" },
    ref: { type: Schema.Types.Mixed, default: () => ({ url: null, extra: {} }) },
    publishedAt: { type: Date, required: true },
    metrics: { type: MetricsSchema, default: () => ({}) },
    status: { type: String, enum: STAT_STATUSES, default: "pending" },
    note: { type: String, default: null },
    fetches: { type: Number, default: 0 },
    fetchedAt: { type: Date, default: null },
    nextFetchAt: { type: Date, default: null },
  },
  { timestamps: true, minimize: false },
);
PostStatSchema.index({ publishJobId: 1 }, { unique: true });
PostStatSchema.index({ nextFetchAt: 1 }); // the stats sweeper
PostStatSchema.index({ workspaceId: 1, publishedAt: -1 });
PostStatSchema.index({ workspaceId: 1, postId: 1 });
PostStatSchema.index({ accountId: 1, publishedAt: -1 });
export const PostStat = define("PostStat", PostStatSchema);

/** An account's follower (subscriber, member) count, once a day. `day` is the workspace's local date. */
export interface IAccountStat {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  accountId: Types.ObjectId;
  platform: PlatformId;
  day: string;
  followers: number;
  at: Date;
}
const AccountStatSchema = new Schema<IAccountStat>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    platform: { type: String, enum: PLATFORMS, required: true },
    day: { type: String, required: true },
    followers: { type: Number, required: true },
    at: { type: Date, required: true },
  },
  { minimize: false },
);
AccountStatSchema.index({ accountId: 1, day: 1 }, { unique: true });
AccountStatSchema.index({ workspaceId: 1, day: 1 });
export const AccountStat = define("AccountStat", AccountStatSchema);

/**
 * A PostHub short link (<base>/l/<code>): one per link per published post per account, so clicks
 * are told apart by account. Kept after the account is disconnected: the post still links here.
 */
export interface IShortLink {
  _id: Types.ObjectId;
  code: string;
  workspaceId: Types.ObjectId;
  postId: Types.ObjectId;
  publishJobId: Types.ObjectId;
  accountId: Types.ObjectId;
  platform: PlatformId;
  url: string;
  /** The workspace's time zone when the link was made: clicks are counted by its local day. */
  timezone: string;
  clicks: number;
  lastClickAt: Date | null;
  createdAt: Date;
}
const ShortLinkSchema = new Schema<IShortLink>(
  {
    code: { type: String, required: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    postId: { type: Schema.Types.ObjectId, ref: "Post", required: true },
    publishJobId: { type: Schema.Types.ObjectId, ref: "PublishJob", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    platform: { type: String, enum: PLATFORMS, required: true },
    url: { type: String, required: true },
    timezone: { type: String, default: "UTC" },
    clicks: { type: Number, default: 0 },
    lastClickAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
ShortLinkSchema.index({ code: 1 }, { unique: true });
ShortLinkSchema.index({ publishJobId: 1, url: 1 }, { unique: true });
ShortLinkSchema.index({ workspaceId: 1, postId: 1 });
export const ShortLink = define("ShortLink", ShortLinkSchema);

/** Clicks on one short link on one local day, for clicks over time. No IPs or user agents are kept. */
export interface ILinkClickDay {
  _id: Types.ObjectId;
  linkId: Types.ObjectId;
  workspaceId: Types.ObjectId;
  postId: Types.ObjectId;
  accountId: Types.ObjectId;
  platform: PlatformId;
  day: string;
  count: number;
}
const LinkClickDaySchema = new Schema<ILinkClickDay>({
  linkId: { type: Schema.Types.ObjectId, ref: "ShortLink", required: true },
  workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
  postId: { type: Schema.Types.ObjectId, ref: "Post", required: true },
  accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
  platform: { type: String, enum: PLATFORMS, required: true },
  day: { type: String, required: true },
  count: { type: Number, default: 0 },
});
LinkClickDaySchema.index({ linkId: 1, day: 1 }, { unique: true });
LinkClickDaySchema.index({ workspaceId: 1, day: 1 });
export const LinkClickDay = define("LinkClickDay", LinkClickDaySchema);
