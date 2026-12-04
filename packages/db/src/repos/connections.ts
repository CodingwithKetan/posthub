import { Types } from "mongoose";
import { getKeyring } from "@posthub/crypto";
import { notFound } from "@posthub/core";
import { connectDb } from "../connection";
import { PendingConnection, QuotaUsage } from "../models";

const aad = (id: Types.ObjectId | string) => `pending-connection:${String(id)}`;
const TTL_MS = 15 * 60_000;

export type PendingProvider = "meta" | "linkedin";

/** Keep a platform's sign-in result for the person to pick accounts from. Returns its id. */
export async function createPendingConnection(input: {
  workspaceId: string;
  userId: string;
  provider: PendingProvider;
  choices: Array<Record<string, unknown>>;
  secret: Record<string, unknown>;
}): Promise<string> {
  await connectDb();
  const _id = new Types.ObjectId();
  await PendingConnection.create({
    _id,
    workspaceId: input.workspaceId,
    userId: input.userId,
    provider: input.provider,
    choices: input.choices,
    sealed: getKeyring().encryptJson(input.secret, aad(_id)),
    expiresAt: new Date(Date.now() + TTL_MS),
  });
  return String(_id);
}

/**
 * The choices, for the person who signed in, in the workspace they signed in from. `provider`
 * (default "meta") keeps one platform's sign-in from being used on another's page.
 */
export async function getPendingConnection(
  workspaceId: string,
  userId: string,
  id: string,
  provider: PendingProvider = "meta",
): Promise<{ id: string; provider: PendingProvider; choices: Array<Record<string, unknown>>; expiresAt: string }> {
  await connectDb();
  if (!Types.ObjectId.isValid(id)) throw notFound("Sign-in");
  const p = await PendingConnection.findOne({ _id: id, workspaceId, userId, provider, expiresAt: { $gt: new Date() } }).lean();
  if (!p) throw notFound("Sign-in");
  return { id: String(p._id), provider: p.provider, choices: p.choices, expiresAt: p.expiresAt.toISOString() };
}

/** Take the sealed secret out, once: the pending sign-in is deleted. For server code only. */
export async function consumePendingConnection<T = Record<string, unknown>>(
  workspaceId: string,
  userId: string,
  id: string,
  provider: PendingProvider = "meta",
): Promise<{ choices: Array<Record<string, unknown>>; secret: T }> {
  await connectDb();
  if (!Types.ObjectId.isValid(id)) throw notFound("Sign-in");
  const p = await PendingConnection.findOneAndDelete({ _id: id, workspaceId, userId, provider, expiresAt: { $gt: new Date() } }).select("+sealed").lean();
  if (!p) throw notFound("Sign-in");
  return { choices: p.choices, secret: getKeyring().decryptJson<T>(p.sealed, aad(p._id)) };
}

// ---------- API quota ----------

export type QuotaDTO = { provider: "youtube"; day: string; units: number; uploads: number };

/** Add to today's spend. Upserts, so the first call of a day creates the record. */
export async function spendQuota(provider: "youtube", day: string, units: number, uploads = 0): Promise<void> {
  if (!units && !uploads) return;
  await connectDb();
  await QuotaUsage.updateOne({ provider, day }, { $inc: { units, uploads } }, { upsert: true });
}

export async function getQuota(provider: "youtube", day: string): Promise<QuotaDTO> {
  await connectDb();
  const q = await QuotaUsage.findOne({ provider, day }).lean();
  return { provider, day, units: q?.units ?? 0, uploads: q?.uploads ?? 0 };
}
