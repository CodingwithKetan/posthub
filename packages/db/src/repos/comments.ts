import { Types } from "mongoose";
import { notFound } from "@posthub/core";
import { connectDb } from "../connection";
import { ContentDraft, Post, PostComment, User } from "../models";
import { recordAudit } from "./audit";

export type PostCommentDTO = { id: string; body: string; author: { id: string; name: string }; createdAt: string; mine: boolean };

const oid = (id: string, what: string) => {
  if (!Types.ObjectId.isValid(id)) throw notFound(what);
  return new Types.ObjectId(id);
};

/** Where a post's or draft's comments live: the post and its draft, so they survive "send back". */
async function threadOf(workspaceId: string, ref: { postId?: string; draftId?: string }) {
  if (ref.postId) {
    const p = await Post.findOne({ _id: oid(ref.postId, "Post"), workspaceId }, { draftId: 1 }).lean();
    if (!p) throw notFound("Post");
    return { postId: p._id, draftId: p.draftId ?? null };
  }
  const d = await ContentDraft.findOne({ _id: oid(ref.draftId ?? "", "Draft"), workspaceId }, { _id: 1, postId: 1 }).lean();
  if (!d) throw notFound("Draft");
  return { postId: d.postId ?? null, draftId: d._id };
}

export async function listComments(workspaceId: string, viewerId: string, ref: { postId?: string; draftId?: string }): Promise<PostCommentDTO[]> {
  await connectDb();
  const t = await threadOf(workspaceId, ref);
  const or: Record<string, unknown>[] = [];
  if (t.postId) or.push({ postId: t.postId });
  if (t.draftId) or.push({ draftId: t.draftId });
  const docs = await PostComment.find({ workspaceId, $or: or }).sort({ createdAt: 1 }).limit(500).lean();
  const users = await User.find({ _id: { $in: [...new Set(docs.map((d) => String(d.authorId)))] } }, { name: 1, email: 1 }).lean();
  const names = new Map(users.map((u) => [String(u._id), u.name || u.email]));
  return docs.map((d) => ({
    id: String(d._id),
    body: d.body,
    author: { id: String(d.authorId), name: names.get(String(d.authorId)) ?? "Someone who left" },
    createdAt: d.createdAt.toISOString(),
    mine: String(d.authorId) === viewerId,
  }));
}

export async function addComment(workspaceId: string, actorId: string, ref: { postId?: string; draftId?: string }, body: string): Promise<PostCommentDTO> {
  await connectDb();
  const t = await threadOf(workspaceId, ref);
  const [doc] = await PostComment.create([{ workspaceId, postId: t.postId, draftId: t.draftId, authorId: actorId, body }]);
  await recordAudit({ workspaceId, actorId, action: "post.comment", targetType: t.postId ? "post" : "draft", targetId: String(t.postId ?? t.draftId), meta: { length: body.length } });
  const u = await User.findById(actorId, { name: 1, email: 1 }).lean();
  return { id: String(doc!._id), body: doc!.body, author: { id: actorId, name: u?.name || u?.email || "You" }, createdAt: doc!.createdAt.toISOString(), mine: true };
}

/** How many comments each post has (for the approvals queue). */
export async function commentCounts(workspaceId: string, postIds: string[]): Promise<Record<string, number>> {
  await connectDb();
  if (!postIds.length) return {};
  const posts = await Post.find({ _id: { $in: postIds.map((id) => new Types.ObjectId(id)) }, workspaceId }, { draftId: 1 }).lean();
  const out: Record<string, number> = {};
  for (const p of posts) {
    out[String(p._id)] = await PostComment.countDocuments({ workspaceId, $or: [{ postId: p._id }, ...(p.draftId ? [{ draftId: p.draftId }] : [])] });
  }
  return out;
}
