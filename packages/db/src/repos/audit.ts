import { Types, type ClientSession } from "mongoose";
import { getLogContext, scrub } from "@posthub/log";
import { connectDb } from "../connection";
import { AuditLog, User } from "../models";

export type AuditEntry = {
  workspaceId: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  /** Names of changed fields, ids, from/to roles. Never values that could be secret. */
  meta?: Record<string, unknown>;
};

export async function recordAudit(entry: AuditEntry, session?: ClientSession): Promise<void> {
  await AuditLog.create(
    [
      {
        workspaceId: entry.workspaceId,
        actorId: entry.actorId,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId ?? null,
        meta: scrub(entry.meta ?? {}) as Record<string, unknown>,
        correlationId: getLogContext()?.correlationId ?? null,
      },
    ],
    session ? { session } : {},
  );
}

export type AuditEntryDTO = {
  id: string;
  at: string;
  action: string;
  actor: { id: string; name: string } | null;
  targetType: string;
  targetId: string | null;
  meta: Record<string, unknown>;
  correlationId: string | null;
};

export type AuditQuery = {
  /** One action ("post.approve"). */
  action?: string;
  /** Actions starting with this ("post.", "ai_"). */
  area?: string;
  actorId?: string;
  targetId?: string;
  from?: Date;
  to?: Date;
  /** Paging: entries older than this entry id. */
  before?: string;
  limit?: number;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The workspace's audit log, newest first, one page at a time. */
export async function listAudit(workspaceId: string, q: AuditQuery = {}): Promise<{ entries: AuditEntryDTO[]; next: string | null }> {
  await connectDb();
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 1000);
  const filter: Record<string, unknown> = { workspaceId: new Types.ObjectId(workspaceId) };
  if (q.action) filter.action = q.action;
  else if (q.area) filter.action = { $regex: `^${escapeRe(q.area)}` };
  if (q.actorId) filter.actorId = q.actorId === "system" ? null : Types.ObjectId.isValid(q.actorId) ? new Types.ObjectId(q.actorId) : undefined;
  if (q.targetId) filter.targetId = q.targetId;
  if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lt: q.to } : {}) };
  if (q.before && Types.ObjectId.isValid(q.before)) filter._id = { $lt: new Types.ObjectId(q.before) };
  if (filter.actorId === undefined) delete filter.actorId;
  const docs = await AuditLog.find(filter).sort({ _id: -1 }).limit(limit + 1).lean();
  const page = docs.slice(0, limit);
  const users = await User.find({ _id: { $in: [...new Set(page.filter((d) => d.actorId).map((d) => String(d.actorId)))] } }, { name: 1, email: 1 }).lean();
  const names = new Map(users.map((u) => [String(u._id), u.name || u.email]));
  return {
    entries: page.map((d) => ({
      id: String(d._id),
      at: d.createdAt.toISOString(),
      action: d.action,
      actor: d.actorId ? { id: String(d.actorId), name: names.get(String(d.actorId)) ?? "Someone who left" } : null,
      targetType: d.targetType,
      targetId: d.targetId,
      meta: d.meta ?? {},
      correlationId: d.correlationId,
    })),
    next: docs.length > limit ? String(page[page.length - 1]!._id) : null,
  };
}

/** The distinct actions in the log (for the filter). */
export async function auditActions(workspaceId: string): Promise<string[]> {
  await connectDb();
  const xs = await AuditLog.distinct("action", { workspaceId: new Types.ObjectId(workspaceId) });
  return (xs as string[]).sort();
}
