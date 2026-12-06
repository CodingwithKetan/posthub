import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { MEMBERS_PAGE_SIZE, conflict, invalid, isTelegramGroup, notFound, type MemberRole, type MembersQuery, type MembersReadState } from "@posthub/core";
import { connectDb } from "../connection";
import { Account, TelegramMember, type ITelegramMember } from "../models";
import { recordAudit } from "./audit";

/** One member as a reader hands it over (no workspace or run yet). */
export type MemberRow = {
  userId: string;
  firstName: string;
  lastName: string;
  username: string | null;
  phone: string | null;
  isBot: boolean;
  isPremium: boolean;
  isDeleted: boolean;
  role: MemberRole;
  joinedAt: Date | null;
};

export type TelegramMemberDTO = {
  userId: string;
  name: string;
  username: string | null;
  phone: string | null;
  isBot: boolean;
  isPremium: boolean;
  isDeleted: boolean;
  role: MemberRole;
  joinedAt: string | null;
};

export type MembersPage = {
  members: TelegramMemberDTO[];
  /** Matching the search. */
  matching: number;
  page: number;
  pages: number;
  /** In the whole list, by role. */
  roles: Record<MemberRole, number>;
  state: MembersReadState | null;
};

/** A read that hasn't reported back in this long is treated as dead, and a new one may start. */
const STALE_MS = 15 * 60_000;

const oid = (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw notFound("Account");
  return new Types.ObjectId(id);
};
const name = (m: Pick<ITelegramMember, "firstName" | "lastName" | "isDeleted">) => (m.isDeleted ? "Deleted account" : [m.firstName, m.lastName].filter(Boolean).join(" ") || "No name");
const toDTO = (m: ITelegramMember): TelegramMemberDTO => ({
  userId: m.userId,
  name: name(m),
  username: m.username,
  phone: m.phone,
  isBot: m.isBot,
  isPremium: m.isPremium,
  isDeleted: m.isDeleted,
  role: m.role,
  joinedAt: m.joinedAt ? m.joinedAt.toISOString() : null,
});
const stateOf = (meta: Record<string, unknown> | undefined): MembersReadState | null => (meta?.members as MembersReadState | undefined) ?? null;

async function groupAccount(workspaceId: string, accountId: string) {
  await connectDb();
  const a = await Account.findOne({ _id: oid(accountId), workspaceId }, { platform: 1, platformMeta: 1, displayName: 1 }).lean();
  if (!a) throw notFound("Account");
  if (a.platform !== "telegram" || !isTelegramGroup(a.platformMeta?.chatType)) throw invalid("Member lists are only for Telegram groups. Channels have subscribers, which aren’t listed.");
  return a;
}

/**
 * Start a read: one at a time per group, and not before Telegram's requested wait is over.
 * Returns the new run's id.
 */
export async function startMembersRead(workspaceId: string, accountId: string, actorId: string | null, now = new Date()): Promise<string> {
  const a = await groupAccount(workspaceId, accountId);
  const prev = stateOf(a.platformMeta);
  if (prev?.retryAfter && new Date(prev.retryAfter) > now) {
    throw invalid(`Telegram asked to wait before reading this group again. Try after ${new Date(prev.retryAfter).toISOString().slice(11, 16)} UTC.`);
  }
  const runId = randomUUID();
  const state: MembersReadState = {
    status: "reading",
    runId,
    currentRunId: prev?.currentRunId ?? null,
    requestedBy: actorId,
    startedAt: now.toISOString(),
    finishedAt: null,
    count: prev?.count ?? 0,
    total: prev?.total ?? null,
    error: null,
    retryAfter: null,
  };
  const r = await Account.updateOne(
    {
      _id: a._id,
      workspaceId,
      $or: [{ "platformMeta.members.status": { $ne: "reading" } }, { "platformMeta.members.startedAt": { $lt: new Date(now.getTime() - STALE_MS).toISOString() } }],
    },
    { $set: { "platformMeta.members": state } },
  );
  if (r.modifiedCount === 0) throw conflict("This group’s members are being read right now.");
  return runId;
}

/** Store a batch from a read in progress. Rows of a read that isn't current are never shown. */
export async function saveMemberBatch(workspaceId: string, accountId: string, runId: string, rows: MemberRow[], readAt = new Date()): Promise<void> {
  if (!rows.length) return;
  await connectDb();
  const ws = new Types.ObjectId(workspaceId);
  const acc = oid(accountId);
  await TelegramMember.bulkWrite(
    rows.map((m) => ({
      updateOne: {
        filter: { accountId: acc, runId, userId: m.userId },
        update: {
          $set: {
            ...m,
            workspaceId: ws,
            accountId: acc,
            runId,
            readAt,
            searchKey: [m.firstName, m.lastName, m.username ? `@${m.username}` : ""].join(" ").toLocaleLowerCase(),
          },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

/** The read finished: it becomes the list shown, and older reads are removed. */
export async function finishMembersRead(workspaceId: string, accountId: string, runId: string, total: number | null, now = new Date()): Promise<number> {
  await connectDb();
  const acc = oid(accountId);
  const count = await TelegramMember.countDocuments({ accountId: acc, runId });
  const a = await Account.findOneAndUpdate(
    { _id: acc, workspaceId, "platformMeta.members.runId": runId },
    {
      $set: {
        "platformMeta.members.status": "done",
        "platformMeta.members.currentRunId": runId,
        "platformMeta.members.finishedAt": now.toISOString(),
        "platformMeta.members.count": count,
        "platformMeta.members.total": total,
        "platformMeta.members.error": null,
      },
    },
    { projection: { platformMeta: 1 } },
  ).lean();
  if (!a) {
    // A newer read took over (this one was stale): drop what this one wrote.
    await TelegramMember.deleteMany({ accountId: acc, runId });
    return count;
  }
  await TelegramMember.deleteMany({ accountId: acc, runId: { $ne: runId } });
  const by = stateOf(a.platformMeta)?.requestedBy ?? null;
  await recordAudit({ workspaceId, actorId: by, action: "members.read", targetType: "account", targetId: accountId, meta: { count, total } });
  return count;
}

/** The read failed: its rows go, the previous list stays. */
export async function failMembersRead(workspaceId: string, accountId: string, runId: string, error: string, retryAfter: Date | null = null, now = new Date()): Promise<void> {
  await connectDb();
  const acc = oid(accountId);
  await TelegramMember.deleteMany({ accountId: acc, runId });
  await Account.updateOne(
    { _id: acc, workspaceId, "platformMeta.members.runId": runId },
    {
      $set: {
        "platformMeta.members.status": "failed",
        "platformMeta.members.finishedAt": now.toISOString(),
        "platformMeta.members.error": error,
        "platformMeta.members.retryAfter": retryAfter ? retryAfter.toISOString() : null,
      },
    },
  );
}

export async function getMembersState(workspaceId: string, accountId: string): Promise<MembersReadState | null> {
  await connectDb();
  const a = await Account.findOne({ _id: oid(accountId), workspaceId }, { platformMeta: 1 }).lean();
  if (!a) throw notFound("Account");
  return stateOf(a.platformMeta);
}

const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ROLE_ORDER: MemberRole[] = ["creator", "admin", "member", "restricted"];

/** A page of the current list: owners and admins first, then by name. */
export async function listTelegramMembers(workspaceId: string, accountId: string, q: MembersQuery): Promise<MembersPage> {
  const a = await groupAccount(workspaceId, accountId);
  const state = stateOf(a.platformMeta);
  const roles = Object.fromEntries(ROLE_ORDER.map((r) => [r, 0])) as Record<MemberRole, number>;
  if (!state?.currentRunId) return { members: [], matching: 0, page: 1, pages: 1, roles, state };
  const base = { workspaceId: new Types.ObjectId(workspaceId), accountId: a._id, runId: state.currentRunId };
  for (const r of await TelegramMember.aggregate<{ _id: MemberRole; n: number }>([{ $match: base }, { $group: { _id: "$role", n: { $sum: 1 } } }])) roles[r._id] = r.n;
  const filter: Record<string, unknown> = { ...base };
  if (q.role) filter.role = q.role;
  const term = q.q.trim().toLocaleLowerCase().replace(/^@/, "");
  if (term) filter.$or = [{ searchKey: new RegExp(escapeRx(term)) }, { userId: term }, ...(/^\+?\d{5,}$/.test(term) ? [{ phone: new RegExp(escapeRx(term.replace(/^\+/, ""))) }] : [])];
  const matching = await TelegramMember.countDocuments(filter);
  const pages = Math.max(1, Math.ceil(matching / MEMBERS_PAGE_SIZE));
  const page = Math.min(q.page, pages);
  const rows = await TelegramMember.aggregate<ITelegramMember>([
    { $match: filter },
    { $addFields: { _r: { $indexOfArray: [ROLE_ORDER, "$role"] }, _n: { $toLower: "$firstName" } } },
    { $sort: { _r: 1, isDeleted: 1, _n: 1, userId: 1 } },
    { $skip: (page - 1) * MEMBERS_PAGE_SIZE },
    { $limit: MEMBERS_PAGE_SIZE },
  ]);
  return { members: rows.map(toDTO), matching, page, pages, roles, state };
}
