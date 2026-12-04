import mongoose, { Schema, type Model, type Types } from "mongoose";

const define = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);

/**
 * A sign-in that came back from a platform (Meta, LinkedIn) and is waiting for the person to pick which
 * accounts to add. The choices are plain; the tokens are sealed. Deleted by a TTL index after
 * 15 minutes, or as soon as it's used.
 */
export interface IPendingConnection {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  userId: Types.ObjectId;
  provider: "meta" | "linkedin";
  /** What can be added, without any token. */
  choices: Array<Record<string, unknown>>;
  sealed: string;
  expiresAt: Date;
  createdAt: Date;
}
const PendingConnectionSchema = new Schema<IPendingConnection>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    provider: { type: String, enum: ["meta", "linkedin"], required: true },
    choices: { type: Schema.Types.Mixed, default: [] },
    sealed: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
PendingConnectionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const PendingConnection = define("PendingConnection", PendingConnectionSchema);

/**
 * API quota spent per provider per quota day (YouTube: one Google project, Pacific days). Counted
 * as calls are made, so the app knows what's left before Google says no.
 */
export interface IQuotaUsage {
  _id: Types.ObjectId;
  provider: "youtube";
  day: string;
  units: number;
  uploads: number;
  updatedAt: Date;
}
const QuotaUsageSchema = new Schema<IQuotaUsage>(
  {
    provider: { type: String, enum: ["youtube"], required: true },
    day: { type: String, required: true },
    units: { type: Number, default: 0 },
    uploads: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: false, updatedAt: true } },
);
QuotaUsageSchema.index({ provider: 1, day: 1 }, { unique: true });
export const QuotaUsage = define("QuotaUsage", QuotaUsageSchema);
