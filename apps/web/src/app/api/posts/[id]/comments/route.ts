import { PostCommentInput } from "@posthub/core";
import { addComment, listComments } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const GET = route<undefined, Params>({ permission: "post:write" }, async ({ ctx, params }) => ({
  comments: await listComments(ctx.workspace.id, ctx.user.id, { postId: params.id }),
}));

export const POST = route<typeof PostCommentInput, Params>(
  { permission: "post:write", body: PostCommentInput, rateLimit: { name: "comment", limit: 30, windowSec: 60 } },
  async ({ ctx, params, body }) => ({ comment: await addComment(ctx.workspace.id, ctx.user.id, { postId: params.id }, body.body) }),
);
