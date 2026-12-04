import { Types } from "mongoose";
import { conflict, type SignUpInput } from "@posthub/core";
import { connectDb, isDuplicateKeyError, withTransaction } from "../connection";
import type { UserDTO } from "../dto";
import { Membership, User, Workspace } from "../models";
import { recordAudit } from "./audit";

/** Sign-up: user + their first workspace + owner membership, all or nothing. */
export async function createUserWithWorkspace(
  input: Pick<SignUpInput, "name" | "email"> & { passwordHash: string },
): Promise<{ userId: string; workspaceId: string }> {
  try {
    return await withTransaction(async (session) => {
      const userId = new Types.ObjectId();
      const workspaceId = new Types.ObjectId();
      await User.create([{ _id: userId, name: input.name, email: input.email, passwordHash: input.passwordHash }], { session });
      const firstName = input.name.split(/\s+/)[0] ?? input.name;
      await Workspace.create([{ _id: workspaceId, name: `${firstName}’s workspace`, createdBy: userId }], { session });
      await Membership.create([{ workspaceId, userId, role: "owner" }], { session });
      await recordAudit(
        { workspaceId: String(workspaceId), actorId: String(userId), action: "workspace.create", targetType: "workspace", targetId: String(workspaceId) },
        session,
      );
      return { userId: String(userId), workspaceId: String(workspaceId) };
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict("An account with this email already exists. Sign in instead.");
    throw err;
  }
}

/** `login` is an email address (contains "@") or a username. */
export async function findUserForSignIn(login: string) {
  await connectDb();
  const key = login.trim().toLowerCase();
  const u = await User.findOne(key.includes("@") ? { email: key } : { username: key })
    .select("+passwordHash")
    .lean();
  if (!u) return null;
  return { id: String(u._id), name: u.name, email: u.email, passwordHash: u.passwordHash ?? null, disabled: u.disabledAt !== null };
}

/** Sets a user's username and password hash. Used by the dev seed. */
export async function setSignInCredentials(userId: string, username: string, passwordHash: string): Promise<void> {
  await connectDb();
  try {
    await User.updateOne({ _id: userId }, { $set: { username: username.toLowerCase(), passwordHash } });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict("That username is taken.");
    throw err;
  }
}

export async function markSignedIn(userId: string): Promise<void> {
  await connectDb();
  await User.updateOne({ _id: userId }, { $set: { lastSignInAt: new Date() } });
}

/** Returns null for unknown or disabled users, so callers treat both as signed out. */
export async function getActiveUser(userId: string): Promise<UserDTO | null> {
  if (!Types.ObjectId.isValid(userId)) return null;
  await connectDb();
  const u = await User.findOne({ _id: userId, disabledAt: null }).lean();
  return u ? { id: String(u._id), name: u.name, email: u.email } : null;
}
