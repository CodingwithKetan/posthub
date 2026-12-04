import { PublishInput } from "@posthub/core";
import { listPosts, POST_TABS, type PostTab } from "@posthub/db";
import { planOrPublish } from "@/server/publish";
import { route } from "@/server/route";

export const GET = route({ permission: "post:write" }, async ({ req, ctx }) => {
  const t = req.nextUrl.searchParams.get("tab") ?? "all";
  const tab = (t in POST_TABS ? t : "all") as PostTab;
  return { posts: await listPosts(ctx.workspace.id, tab) };
});

/**
 * Publish now, schedule, or submit for approval. With dryRun it only returns the plan (who gets
 * it when, and what's blocking), which the dialog shows before anything is created.
 */
export const POST = route<typeof PublishInput>(
  { permission: "post:publish", body: PublishInput, rateLimit: { name: "publish", limit: 60, windowSec: 60 } },
  async ({ ctx, body }) => planOrPublish({ workspaceId: ctx.workspace.id, userId: ctx.user.id, role: ctx.role }, body),
);
