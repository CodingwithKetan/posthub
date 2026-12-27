import mongoose, { Schema, type Model, type Types } from "mongoose";
import { ACCOUNT_STATUSES, PLATFORMS, ROLES, SHORT_LINK_DEFAULTS, UTM_DEFAULTS, type AccountStatus, type AccountUtm, type PlatformId, type Role, type ShortLinkSettings, type UtmSettings } from "@posthub/core";

/**
 * Every tenant-owned collection carries workspaceId (access boundary) and createdBy (attribution).
 * Repositories always filter by workspaceId; models never get queried directly from route code.
 */

const define = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);

// ---------- User ----------
export interface IUser {
  _id: Types.ObjectId;
  email: string;
  /** Optional sign-in name, as an alternative to the email address. */
  username?: string;
  name: string;
  passwordHash?: string;
  disabledAt: Date | null;
  lastSignInAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const UserSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    username: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, select: false },
    disabledAt: { type: Date, default: null },
    lastSignInAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { transform: (_doc, ret: Record<string, unknown>) => (delete ret.passwordHash, ret) },
  },
);
export const User = define("User", UserSchema);

// ---------- Workspace ----------
export type AiTaskChoice = { connectionId: string; model: string; effort?: "low" | "medium" | "high" } | null;
export interface IWorkspaceAiSettings {
  /** Default connection + model per task type (copywriting, vision, image, transcription). */
  tasks: Partial<Record<"copywriting" | "vision" | "image" | "transcription", AiTaskChoice>>;
  moderation: boolean;
  bannedClaims: string[];
}

export interface IWorkspace {
  _id: Types.ObjectId;
  name: string;
  settings: {
    timezone: string;
    requireApproval: boolean;
    /** AI-written fields must be read and accepted before publishing. */
    requireAiReview: boolean;
    /** UTM parameters for links to the workspace's own domains (shape: UtmSettings in core). */
    utm: UtmSettings;
    /** PostHub short links that count clicks (shape: ShortLinkSettings in core). */
    shortLinks: ShortLinkSettings;
    altTextPolicy: "block" | "warn";
    /** Remove location and camera details from uploads before they are stored. */
    stripMediaMetadata: boolean;
    jitterMinutes: { min: number; max: number };
    ai: IWorkspaceAiSettings;
  };
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const WorkspaceSchema = new Schema<IWorkspace>(
  {
    name: { type: String, required: true, trim: true },
    settings: {
      timezone: { type: String, default: "Asia/Kolkata" },
      requireApproval: { type: Boolean, default: true },
      requireAiReview: { type: Boolean, default: true },
      utm: { type: Schema.Types.Mixed, default: () => structuredClone(UTM_DEFAULTS) },
      shortLinks: { type: Schema.Types.Mixed, default: () => structuredClone(SHORT_LINK_DEFAULTS) },
      altTextPolicy: { type: String, enum: ["block", "warn"], default: "block" },
      stripMediaMetadata: { type: Boolean, default: true },
      jitterMinutes: {
        min: { type: Number, default: 1 },
        max: { type: Number, default: 10 },
      },
      ai: {
        tasks: { type: Schema.Types.Mixed, default: {} },
        moderation: { type: Boolean, default: true },
        bannedClaims: { type: [String], default: [] },
      },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);
export const Workspace = define("Workspace", WorkspaceSchema);

// ---------- Membership ----------
export interface IMembership {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  userId: Types.ObjectId;
  role: Role;
  createdAt: Date;
}
const MembershipSchema = new Schema<IMembership>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    role: { type: String, enum: ROLES, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
MembershipSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });
export const Membership = define("Membership", MembershipSchema);

// ---------- Account ----------
export interface IPostingWindow {
  days: number[];
  start: string;
  end: string;
}
export interface IAccount {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  createdBy: Types.ObjectId;
  platform: PlatformId;
  displayName: string;
  externalId: string; // Page id, IG user id, chat id, channel id, phone number id…
  handle: string | null;
  avatarUrl: string | null;
  labels: string[];
  /** AES-256-GCM blob (see @posthub/crypto). select:false and stripped from toJSON. */
  encryptedTokens?: string;
  tokenExpiresAt: Date | null;
  scopes: string[];
  status: AccountStatus;
  statusReason: string | null;
  lastVerifiedAt: Date | null;
  /** Non-secret platform details (e.g. linked Page id for Instagram). Never tokens. */
  platformMeta: Record<string, unknown>;
  defaultLanguage: string | null;
  defaultTags: string[];
  defaultHashtags: string[];
  defaultSignature: string;
  timezone: string | null;
  postingWindows: IPostingWindow[];
  dailyCap: number | null;
  /** UTM overrides for this account (shape: AccountUtm in core). */
  utm: AccountUtm | null;
  createdAt: Date;
  updatedAt: Date;
}
const PostingWindowSchema = new Schema<IPostingWindow>(
  { days: [Number], start: String, end: String },
  { _id: false },
);
const AccountSchema = new Schema<IAccount>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    platform: { type: String, enum: PLATFORMS, required: true },
    displayName: { type: String, required: true, trim: true },
    externalId: { type: String, required: true },
    handle: { type: String, default: null },
    avatarUrl: { type: String, default: null },
    labels: { type: [String], default: [] },
    encryptedTokens: { type: String, select: false },
    tokenExpiresAt: { type: Date, default: null },
    scopes: { type: [String], default: [] },
    status: { type: String, enum: ACCOUNT_STATUSES, default: "active" },
    statusReason: { type: String, default: null },
    lastVerifiedAt: { type: Date, default: null },
    platformMeta: { type: Schema.Types.Mixed, default: {} },
    defaultLanguage: { type: String, default: null },
    defaultTags: { type: [String], default: [] },
    defaultHashtags: { type: [String], default: [] },
    defaultSignature: { type: String, default: "" },
    timezone: { type: String, default: null },
    postingWindows: { type: [PostingWindowSchema], default: [] },
    dailyCap: { type: Number, default: null },
    utm: { type: Schema.Types.Mixed, default: null },
  },
  {
    timestamps: true,
    minimize: false,
    toJSON: { transform: (_doc, ret: Record<string, unknown>) => (delete ret.encryptedTokens, ret) },
    toObject: { transform: (_doc, ret: Record<string, unknown>) => (delete ret.encryptedTokens, ret) },
  },
);
AccountSchema.index({ workspaceId: 1, platform: 1, externalId: 1 }, { unique: true });
AccountSchema.index({ workspaceId: 1, status: 1 });
AccountSchema.index({ status: 1, tokenExpiresAt: 1 }); // daily health check
export const Account = define("Account", AccountSchema);

// ---------- AccountGroup ----------
export interface IAccountGroup {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  createdBy: Types.ObjectId;
  name: string;
  description: string;
  accountIds: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}
const AccountGroupSchema = new Schema<IAccountGroup>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    accountIds: [{ type: Schema.Types.ObjectId, ref: "Account" }],
  },
  { timestamps: true },
);
// Case-insensitive unique name per workspace.
AccountGroupSchema.index({ workspaceId: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
export const AccountGroup = define("AccountGroup", AccountGroupSchema);

// ---------- AuditLog ----------
export interface IAuditLog {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  actorId: Types.ObjectId | null; // null = system (worker, health check)
  action: string; // "account.update", "group.create", "member.role_change"…
  targetType: string;
  targetId: string | null;
  meta: Record<string, unknown>;
  correlationId: string | null;
  createdAt: Date;
}
const AuditLogSchema = new Schema<IAuditLog>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    actorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    action: { type: String, required: true },
    targetType: { type: String, required: true },
    targetId: { type: String, default: null },
    meta: { type: Schema.Types.Mixed, default: {} },
    correlationId: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
AuditLogSchema.index({ workspaceId: 1, createdAt: -1 });
export const AuditLog = define("AuditLog", AuditLogSchema);

export * from "./ai";
export * from "./publishing";
export * from "./connections";
export * from "./contacts";
export * from "./members";
export * from "./analytics";
