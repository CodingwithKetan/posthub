import { getPostIdForJob, retryJob } from "@posthub/db";
import { kick } from "@/server/publish";
import { route } from "@/server/route";

type Params = { id: string };

export const POST = route<undefined, Params>({ permission: "post:publish" }, async ({ ctx, params }) => {
  await retryJob(ctx.workspace.id, ctx.user.id, params.id);
  await kick(await getPostIdForJob(ctx.workspace.id, params.id));
  return { ok: true };
});
