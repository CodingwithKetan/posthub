import { Types } from "mongoose";
import { conflict, invalid, notFound, type AccountSettingsInput, type AccountStatus, type PlatformId } from "@posthub/core";
import { getKeyring } from "@posthub/crypto";
import { connectDb, isDuplicateKeyError } from "../connection";
import { toAccountDTO, type AccountDTO } from "../dto";
import { Account, AccountGroup, TelegramMember } from "../models";
import { recordAudit } from "./audit";

const tokensAad = (accountId: Types.ObjectId | string) => `account-tokens:${String(accountId)}`;

export type AccountFilter = {
  platform?: PlatformId;
  status?: AccountStatus;
  statuses?: AccountStatus[];
  label?: string;
  groupId?: string;
  q?: string;
};

export async function listAccounts(workspaceId: string, filter: AccountFilter = {}): Promise<AccountDTO[]> {
  await connectDb();
  const query: Record<string, unknown> = { workspaceId };
  if (filter.platform) query.platform = filter.platform;
  if (filter.status) query.status = filter.status;
  if (filter.statuses) query.status = { $in: filter.statuses };
  if (filter.label) query.labels = filter.label;
  if (filter.groupId) {
    if (!Types.ObjectId.isValid(filter.groupId)) return [];
    const group = await AccountGroup.findOne({ _id: filter.groupId, workspaceId }).lean();
    query._id = { $in: group?.accountIds ?? [] };
  }
  if (filter.q) {
    const rx = new RegExp(filter.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query.$or = [{ displayName: rx }, { handle: rx }, { labels: rx }];
  }
  const docs = await Account.find(query).sort({ platform: 1, displayName: 1 }).lean();
  return docs.map(toAccountDTO);
}

export async function getAccount(workspaceId: string, accountId: string): Promise<AccountDTO> {
  if (!Types.ObjectId.isValid(accountId)) throw notFound("Account");
  await connectDb();
  const doc = await Account.findOne({ _id: accountId, workspaceId }).lean();
  if (!doc) throw notFound("Account");
  return toAccountDTO(doc);
}

export async function listAccountLabels(workspaceId: string): Promise<string[]> {
  await connectDb();
  const labels = (await Account.distinct("labels", { workspaceId })) as string[];
  return labels.sort((a, b) => a.localeCompare(b));
}

export async function updateAccountSettings(
  workspaceId: string,
  actorId: string,
  accountId: string,
  input: AccountSettingsInput,
): Promise<AccountDTO> {
  if (!Types.ObjectId.isValid(accountId)) throw notFound("Account");
  await connectDb();
  const doc = await Account.findOneAndUpdate({ _id: accountId, workspaceId }, { $set: input }, { returnDocument: "after" }).lean();
  if (!doc) throw notFound("Account");
  await recordAudit({ workspaceId, actorId, action: "account.update", targetType: "account", targetId: accountId, meta: { fields: Object.keys(input) } });
  return toAccountDTO(doc);
}

/**
 * Create or refresh a connected account after OAuth / bot verification (adapters call this
 * from Phase 4 on). Tokens are sealed with AAD bound to this account's id.
 */
export async function upsertConnectedAccount(input: {
  workspaceId: string;
  actorId: string;
  platform: PlatformId;
  externalId: string;
  displayName: string;
  handle?: string | null;
  avatarUrl?: string | null;
  tokens: Record<string, unknown>;
  tokenExpiresAt?: Date | null;
  scopes?: string[];
  status?: AccountStatus;
  statusReason?: string | null;
  labels?: string[];
  platformMeta?: Record<string, unknown>;
}): Promise<AccountDTO> {
  await connectDb();
  const existing = await Account.findOne({ workspaceId: input.workspaceId, platform: input.platform, externalId: input.externalId });
  const doc = existing ?? new Account({ workspaceId: input.workspaceId, createdBy: input.actorId, platform: input.platform, externalId: input.externalId });
  doc.set({
    displayName: input.displayName,
    handle: input.handle ?? null,
    avatarUrl: input.avatarUrl ?? null,
    tokenExpiresAt: input.tokenExpiresAt ?? null,
    scopes: input.scopes ?? [],
    status: input.status ?? "active",
    statusReason: input.statusReason ?? null,
    lastVerifiedAt: new Date(),
    platformMeta: input.platformMeta ?? {},
    encryptedTokens: getKeyring().encryptJson(input.tokens, tokensAad(doc._id)),
  });
  if (!existing && input.labels) doc.labels = input.labels;
  try {
    await doc.save();
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict("This account is already connected");
    throw err;
  }
  await recordAudit({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action: existing ? "account.reconnect" : "account.connect",
    targetType: "account",
    targetId: String(doc._id),
    meta: { platform: input.platform },
  });
  return toAccountDTO(doc.toObject());
}

/**
 * The ONLY way to read tokens. For the worker and platform adapters; never call from code
 * that renders or returns data to a browser.
 */
export async function unsealAccountTokens<T = Record<string, unknown>>(workspaceId: string, accountId: string): Promise<T> {
  await connectDb();
  const doc = await Account.findOne({ _id: accountId, workspaceId }).select("+encryptedTokens").lean();
  if (!doc) throw notFound("Account");
  if (!doc.encryptedTokens) throw invalid("Account has no stored credentials. Reconnect it");
  return getKeyring().decryptJson<T>(doc.encryptedTokens, tokensAad(doc._id));
}

/**
 * Store tokens a platform handed back on refresh (a new access token). Sealed the same way as on
 * connect. Not audited: it happens on its own, often.
 */
export async function saveRefreshedTokens(workspaceId: string, accountId: string, tokens: Record<string, unknown>, tokenExpiresAt?: Date | null): Promise<void> {
  await connectDb();
  const set: Record<string, unknown> = { encryptedTokens: getKeyring().encryptJson(tokens, tokensAad(new Types.ObjectId(accountId))) };
  if (tokenExpiresAt !== undefined) set.tokenExpiresAt = tokenExpiresAt;
  const r = await Account.updateOne({ _id: accountId, workspaceId }, { $set: set });
  if (r.matchedCount === 0) throw notFound("Account");
}

/**
 * Accounts that share one LinkedIn member's sign-in (their profile and the Pages added with it).
 * Reconnecting any of them renews all, since they hold the same token.
 */
export async function linkedinAccountsOfMember(workspaceId: string, memberId: string): Promise<Array<{ id: string; status: AccountStatus }>> {
  await connectDb();
  const rows = await Account.find({ workspaceId, platform: "linkedin", "platformMeta.memberId": memberId }, { _id: 1, status: 1 }).lean();
  return rows.map((r) => ({ id: String(r._id), status: r.status }));
}

/** New access for an account that was signed in again through another account (see above). Clears an expiry warning. */
export async function renewAccountAccess(workspaceId: string, actorId: string, accountId: string, tokens: Record<string, unknown>, tokenExpiresAt: Date | null): Promise<void> {
  await connectDb();
  const set: Record<string, unknown> = { encryptedTokens: getKeyring().encryptJson(tokens, tokensAad(new Types.ObjectId(accountId))), tokenExpiresAt };
  // Only an expiry warning is cleared; any other problem (a lost Page role) stays until it's checked again.
  await Account.updateOne({ _id: accountId, workspaceId, status: { $in: ["expiring", "expired"] } }, { $set: { ...set, status: "active", statusReason: null } });
  await Account.updateOne({ _id: accountId, workspaceId }, { $set: set });
  await recordAudit({ workspaceId, actorId, action: "account.reconnect", targetType: "account", targetId: accountId, meta: { platform: "linkedin", via: "shared sign-in" } });
}

export async function deleteAccount(workspaceId: string, actorId: string, accountId: string): Promise<void> {
  if (!Types.ObjectId.isValid(accountId)) throw notFound("Account");
  await connectDb();
  const res = await Account.deleteOne({ _id: accountId, workspaceId });
  if (res.deletedCount === 0) throw notFound("Account");
  await AccountGroup.updateMany({ workspaceId }, { $pull: { accountIds: new Types.ObjectId(accountId) } });
  // A group's member list goes with it.
  await TelegramMember.deleteMany({ workspaceId, accountId: new Types.ObjectId(accountId) });
  await recordAudit({ workspaceId, actorId, action: "account.disconnect", targetType: "account", targetId: accountId });
}

export async function countAccountsByStatus(workspaceId: string): Promise<Record<AccountStatus, number>> {
  await connectDb();
  const rows = await Account.aggregate<{ _id: AccountStatus; n: number }>([
    { $match: { workspaceId: new Types.ObjectId(workspaceId) } },
    { $group: { _id: "$status", n: { $sum: 1 } } },
  ]);
  const out: Record<AccountStatus, number> = { active: 0, expiring: 0, expired: 0, error: 0 };
  for (const r of rows) out[r._id] = r.n;
  return out;
}

/** Platform data (not tokens) of some accounts, for checks that need it (WhatsApp templates, Medium mode). */
export async function getAccountsMeta(workspaceId: string, accountIds: string[]): Promise<Record<string, Record<string, unknown>>> {
  const ids = accountIds.filter((id) => Types.ObjectId.isValid(id));
  if (!ids.length) return {};
  await connectDb();
  const docs = await Account.find({ workspaceId, _id: { $in: ids } }, { platformMeta: 1 }).lean();
  return Object.fromEntries(docs.map((d) => [String(d._id), (d.platformMeta ?? {}) as Record<string, unknown>]));
}

/** Merge fields into an account's platform data (synced WhatsApp templates). */
export async function patchAccountMeta(workspaceId: string, accountId: string, patch: Record<string, unknown>): Promise<void> {
  if (!Types.ObjectId.isValid(accountId)) throw notFound("Account");
  await connectDb();
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`platformMeta.${k}`, v]));
  const r = await Account.updateOne({ _id: accountId, workspaceId }, { $set: set });
  if (r.matchedCount === 0) throw notFound("Account");
}

/** Accounts on a platform with this external id, in any workspace (webhooks name the number, not the workspace). */
export async function findAccountsByExternalId(platform: PlatformId, externalId: string): Promise<Array<{ id: string; workspaceId: string }>> {
  await connectDb();
  const docs = await Account.find({ platform, externalId }, { workspaceId: 1 }).lean();
  return docs.map((d) => ({ id: String(d._id), workspaceId: String(d.workspaceId) }));
}
