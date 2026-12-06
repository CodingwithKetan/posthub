import mongoose, { Schema, type Model, type Types } from "mongoose";
import { MEMBER_ROLES, type MemberRole } from "@posthub/core";

const define = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);

/**
 * One person in one of the workspace's Telegram groups, as the group's admin bot read them.
 * Each read writes its rows under its own runId. Only a finished read becomes the account's
 * current run (platformMeta.members.runId), and then older runs are removed, so the list shown is
 * always one whole read, and a failed read leaves the previous list alone. Deleted with the account.
 */
export interface ITelegramMember {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  accountId: Types.ObjectId;
  /** Telegram user id (fits in 53 bits today, kept as a string to be safe). */
  userId: string;
  firstName: string;
  lastName: string;
  username: string | null;
  /** Only when the member's privacy settings show it to the bot. */
  phone: string | null;
  isBot: boolean;
  isPremium: boolean;
  /** A deleted Telegram account still listed in the group. */
  isDeleted: boolean;
  role: MemberRole;
  joinedAt: Date | null;
  /** Lower-cased "first last @username", for search. */
  searchKey: string;
  runId: string;
  readAt: Date;
}
const TelegramMemberSchema = new Schema<ITelegramMember>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    userId: { type: String, required: true },
    firstName: { type: String, default: "" },
    lastName: { type: String, default: "" },
    username: { type: String, default: null },
    phone: { type: String, default: null },
    isBot: { type: Boolean, default: false },
    isPremium: { type: Boolean, default: false },
    isDeleted: { type: Boolean, default: false },
    role: { type: String, enum: MEMBER_ROLES, default: "member" },
    joinedAt: { type: Date, default: null },
    searchKey: { type: String, default: "" },
    runId: { type: String, required: true },
    readAt: { type: Date, required: true },
  },
  { minimize: false },
);
TelegramMemberSchema.index({ accountId: 1, runId: 1, userId: 1 }, { unique: true });
TelegramMemberSchema.index({ workspaceId: 1, accountId: 1, runId: 1, role: 1, firstName: 1 });
export const TelegramMember = define("TelegramMember", TelegramMemberSchema);
