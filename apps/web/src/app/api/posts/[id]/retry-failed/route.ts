import { retryFailedJobs } from "@posthub/db";
import { kick } from "@/server/publish";
import { route } from "@/server/route";

type Params = { id: string };

export const POST = route<undefined, Params>({ permission: "post:publish" }, async ({ ctx, params }) => {
  const retried = await retryFailedJobs(ctx.workspace.id, ctx.user.id, params.id);
  await kick(params.id);
  return { retried };
});
