import { CompleteHandoffInput } from "@posthub/core";
import { getHandoffJob, resolveJob } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

/** A hand-off is done: the person posted it and pasted the story's link. */
export const POST = route<typeof CompleteHandoffInput, Params>({ permission: "post:publish", body: CompleteHandoffInput }, async ({ ctx, params, body }) => {
  await getHandoffJob(ctx.workspace.id, params.id); // only hand-off jobs, still waiting
  await resolveJob(ctx.workspace.id, ctx.user.id, params.id, "posted", body.url);
  return { ok: true };
});
