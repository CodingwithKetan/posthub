import { Types } from "mongoose";
import { conflict, notFound, type Role, type WorkspaceSettingsInput } from "@posthub/core";
import { connectDb, withTransaction } from "../connection";
import { toWorkspaceDTO, type MemberDTO, type WorkspaceDTO } from "../dto";
import { Membership, User, Workspace, type IUser } from "../models";
import { recordAudit } from "./audit";

export async function listWorkspacesForUser(userId: string): Promise<Array<{ id: string; name: string; role: Role }>> {
  await connectDb();
  const memberships = await Membership.find({ userId }).sort({ createdAt: 1 }).lean();
  const workspaces = await Workspace.find({ _id: { $in: memberships.map((m) => m.workspaceId) } }).lean();
  const byId = new Map(workspaces.map((w) => [String(w._id), w]));
  return memberships.flatMap((m) => {
    const w = byId.get(String(m.workspaceId));
    return w ? [{ id: String(w._id), name: w.name, role: m.role }] : [];
  });
}

export async function getRole(workspaceId: string, userId: string): Promise<Role | null> {
  if (!Types.ObjectId.isValid(workspaceId)) return null;
  await connectDb();
  const m = await Membership.findOne({ workspaceId, userId }).lean();
  return m?.role ?? null;
}

export async function getWorkspace(workspaceId: string): Promise<WorkspaceDTO> {
  await connectDb();
  const w = await Workspace.findById(workspaceId).lean();
  if (!w) throw notFound("Workspace");
  return toWorkspaceDTO(w);
}

export async function updateWorkspaceSettings(workspaceId: string, actorId: string, input: WorkspaceSettingsInput): Promise<WorkspaceDTO> {
  await connectDb();
  const $set: Record<string, unknown> = {};
  if (input.name !== undefined) $set.name = input.name;
  for (const key of ["timezone", "requireApproval", "requireAiReview", "utm", "shortLinks", "altTextPolicy", "stripMediaMetadata", "jitterMinutes"] as const) {
    if (input[key] !== undefined) $set[`settings.${key}`] = input[key];
  }
  const w = await Workspace.findByIdAndUpdate(workspaceId, { $set }, { returnDocument: "after" }).lean();
  if (!w) throw notFound("Workspace");
  await recordAudit({ workspaceId, actorId, action: "workspace.update", targetType: "workspace", targetId: workspaceId, meta: { fields: Object.keys(input) } });
  return toWorkspaceDTO(w);
}

// ---------- members ----------
export async function listMembers(workspaceId: string): Promise<MemberDTO[]> {
  await connectDb();
  const ms = await Membership.find({ workspaceId }).sort({ createdAt: 1 }).lean();
  const users = await User.find({ _id: { $in: ms.map((m) => m.userId) } }).lean();
  const byId = new Map<string, IUser>(users.map((u) => [String(u._id), u]));
  return ms.flatMap((m) => {
    const u = byId.get(String(m.userId));
    return u ? [{ userId: String(u._id), name: u.name, email: u.email, role: m.role, joinedAt: m.createdAt.toISOString() }] : [];
  });
}

export async function addMember(workspaceId: string, actorId: string, email: string, role: Role): Promise<void> {
  await connectDb();
  const user = await User.findOne({ email: email.toLowerCase(), disabledAt: null }).lean();
  if (!user) throw notFound("No PostHub user has that email. Ask them to create an account, then add them");
  const exists = await Membership.exists({ workspaceId, userId: user._id });
  if (exists) throw conflict("That person is already in this workspace");
  await Membership.create({ workspaceId, userId: user._id, role });
  await recordAudit({ workspaceId, actorId, action: "member.add", targetType: "user", targetId: String(user._id), meta: { role } });
}

/** Role changes and removals run in a transaction so two owners can't demote each other at once. */
async function assertNotLastOwner(workspaceId: string, userId: string, session: import("mongoose").ClientSession) {
  const target = await Membership.findOne({ workspaceId, userId }).session(session).lean();
  if (!target) throw notFound("Member");
  if (target.role !== "owner") return target;
  const owners = await Membership.countDocuments({ workspaceId, role: "owner" }).session(session);
  if (owners <= 1) throw conflict("A workspace needs at least one owner. Make someone else an owner first");
  return target;
}

export async function changeRole(workspaceId: string, actorId: string, userId: string, role: Role): Promise<void> {
  await withTransaction(async (session) => {
    const target = await (role === "owner"
      ? Membership.findOne({ workspaceId, userId }).session(session).lean()
      : assertNotLastOwner(workspaceId, userId, session));
    if (!target) throw notFound("Member");
    await Membership.updateOne({ _id: target._id }, { $set: { role } }, { session });
    await recordAudit({ workspaceId, actorId, action: "member.role_change", targetType: "user", targetId: userId, meta: { from: target.role, to: role } }, session);
  });
}

export async function removeMember(workspaceId: string, actorId: string, userId: string): Promise<void> {
  await withTransaction(async (session) => {
    const target = await assertNotLastOwner(workspaceId, userId, session);
    await Membership.deleteOne({ _id: target._id }, { session });
    await recordAudit({ workspaceId, actorId, action: "member.remove", targetType: "user", targetId: userId, meta: { role: target.role } }, session);
  });
}
