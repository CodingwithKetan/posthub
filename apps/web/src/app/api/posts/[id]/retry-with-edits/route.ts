import { draftFromFailedJobs } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

/** A new draft with this post's content, set up for the accounts that failed. */
export const POST = route<undefined, Params>({ permission: "post:publish" }, async ({ ctx, params }) => ({
  draft: await draftFromFailedJobs(ctx.workspace.id, ctx.user.id, params.id),
}));
