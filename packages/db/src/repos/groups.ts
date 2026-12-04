import { Types } from "mongoose";
import { conflict, invalid, notFound, type AccountGroupInput } from "@posthub/core";
import { connectDb, isDuplicateKeyError } from "../connection";
import { toGroupDTO, type AccountGroupDTO } from "../dto";
import { Account, AccountGroup } from "../models";
import { recordAudit } from "./audit";

async function assertAccountsInWorkspace(workspaceId: string, accountIds: string[]) {
  if (accountIds.length === 0) return;
  const found = await Account.countDocuments({ workspaceId, _id: { $in: accountIds } });
  if (found !== accountIds.length) throw invalid("Some selected accounts are not in this workspace. Reload and try again");
}

const duplicateName = (err: unknown) =>
  isDuplicateKeyError(err) ? conflict("A group with this name already exists") : err;

export async function listGroups(workspaceId: string): Promise<AccountGroupDTO[]> {
  await connectDb();
  const docs = await AccountGroup.find({ workspaceId }).collation({ locale: "en", strength: 2 }).sort({ name: 1 }).lean();
  return docs.map(toGroupDTO);
}

export async function getGroup(workspaceId: string, groupId: string): Promise<AccountGroupDTO> {
  if (!Types.ObjectId.isValid(groupId)) throw notFound("Group");
  await connectDb();
  const doc = await AccountGroup.findOne({ _id: groupId, workspaceId }).lean();
  if (!doc) throw notFound("Group");
  return toGroupDTO(doc);
}

export async function createGroup(workspaceId: string, actorId: string, input: AccountGroupInput): Promise<AccountGroupDTO> {
  await connectDb();
  await assertAccountsInWorkspace(workspaceId, input.accountIds);
  try {
    const doc = await AccountGroup.create({ workspaceId, createdBy: actorId, ...input });
    await recordAudit({ workspaceId, actorId, action: "group.create", targetType: "account_group", targetId: String(doc._id), meta: { accounts: input.accountIds.length } });
    return toGroupDTO(doc.toObject());
  } catch (err) {
    throw duplicateName(err);
  }
}

export async function updateGroup(workspaceId: string, actorId: string, groupId: string, input: AccountGroupInput): Promise<AccountGroupDTO> {
  if (!Types.ObjectId.isValid(groupId)) throw notFound("Group");
  await connectDb();
  await assertAccountsInWorkspace(workspaceId, input.accountIds);
  try {
    const doc = await AccountGroup.findOneAndUpdate({ _id: groupId, workspaceId }, { $set: input }, { returnDocument: "after" }).lean();
    if (!doc) throw notFound("Group");
    await recordAudit({ workspaceId, actorId, action: "group.update", targetType: "account_group", targetId: groupId, meta: { accounts: input.accountIds.length } });
    return toGroupDTO(doc);
  } catch (err) {
    throw duplicateName(err);
  }
}

export async function deleteGroup(workspaceId: string, actorId: string, groupId: string): Promise<void> {
  if (!Types.ObjectId.isValid(groupId)) throw notFound("Group");
  await connectDb();
  const res = await AccountGroup.deleteOne({ _id: groupId, workspaceId });
  if (res.deletedCount === 0) throw notFound("Group");
  await recordAudit({ workspaceId, actorId, action: "group.delete", targetType: "account_group", targetId: groupId });
}
