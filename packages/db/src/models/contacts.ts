import mongoose, { Schema, type Model, type Types } from "mongoose";
import { OPT_IN_SOURCES } from "@posthub/core";

const define = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);

/** A named group of WhatsApp contacts that a post is sent to. */
export interface IContactList {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  /** Lower-cased name, for the unique index. */
  nameKey: string;
  description: string;
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const ContactListSchema = new Schema<IContactList>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    name: { type: String, required: true },
    nameKey: { type: String, required: true },
    description: { type: String, default: "" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true },
);
ContactListSchema.index({ workspaceId: 1, nameKey: 1 }, { unique: true });
export const ContactList = define("ContactList", ContactListSchema);

export type OptOutSource = "stop_reply" | "user_preferences" | "marketing_stopped" | "manual";

/**
 * Someone who agreed to get WhatsApp messages from the workspace. `optIn` says where and when;
 * `optedOutAt` set means never send again (until a person records a new opt-in).
 */
export interface IContact {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  /** E.164, e.g. +919820000001. */
  phone: string;
  name: string;
  listIds: Types.ObjectId[];
  optIn: { source: (typeof OPT_IN_SOURCES)[number]; at: Date; note: string; by: Types.ObjectId | null; via: "manual" | "import" };
  optedOutAt: Date | null;
  optOutSource: OptOutSource | null;
  /** WhatsApp's id for the number (from a send or a reply). */
  waId: string | null;
  lastSentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const ContactSchema = new Schema<IContact>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    phone: { type: String, required: true },
    name: { type: String, default: "" },
    listIds: { type: [Schema.Types.ObjectId], default: [] },
    optIn: {
      source: { type: String, enum: OPT_IN_SOURCES, required: true },
      at: { type: Date, required: true },
      note: { type: String, default: "" },
      by: { type: Schema.Types.ObjectId, ref: "User", default: null },
      via: { type: String, enum: ["manual", "import"], required: true },
    },
    optedOutAt: { type: Date, default: null },
    optOutSource: { type: String, enum: ["stop_reply", "user_preferences", "marketing_stopped", "manual", null], default: null },
    waId: { type: String, default: null },
    lastSentAt: { type: Date, default: null },
  },
  { timestamps: true },
);
ContactSchema.index({ workspaceId: 1, phone: 1 }, { unique: true });
ContactSchema.index({ workspaceId: 1, listIds: 1, _id: 1 });
export const Contact = define("Contact", ContactSchema);

export const WA_MESSAGE_STATUSES = ["sending", "accepted", "sent", "delivered", "read", "failed", "unconfirmed"] as const;
export type WaMessageStatus = (typeof WA_MESSAGE_STATUSES)[number];

/**
 * One template message to one contact for one publish job. The unique (jobId, contactId) index is
 * the per-recipient idempotency key: a record is written before the request, so a retried job
 * skips everyone who already has one and nobody gets the same post twice.
 *   sending      written, request not answered yet (a crash here leaves it: "unconfirmed", never resent)
 *   accepted     WhatsApp took it (has a wamid); webhooks move it on to sent → delivered → read, or failed
 */
export interface IWhatsAppMessage {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  jobId: Types.ObjectId;
  postId: Types.ObjectId;
  accountId: Types.ObjectId;
  contactId: Types.ObjectId;
  to: string;
  status: WaMessageStatus;
  wamid: string | null;
  error: { code: string; message: string } | null;
  acceptedAt: Date | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  failedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const WhatsAppMessageSchema = new Schema<IWhatsAppMessage>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    jobId: { type: Schema.Types.ObjectId, ref: "PublishJob", required: true },
    postId: { type: Schema.Types.ObjectId, ref: "Post", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact", required: true },
    to: { type: String, required: true },
    status: { type: String, enum: WA_MESSAGE_STATUSES, required: true },
    wamid: { type: String, default: null },
    error: { type: { code: String, message: String }, default: null, _id: false },
    acceptedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
WhatsAppMessageSchema.index({ jobId: 1, contactId: 1 }, { unique: true });
WhatsAppMessageSchema.index({ wamid: 1 }, { unique: true, partialFilterExpression: { wamid: { $type: "string" } } });
WhatsAppMessageSchema.index({ jobId: 1, status: 1 });
export const WhatsAppMessage = define("WhatsAppMessage", WhatsAppMessageSchema);
