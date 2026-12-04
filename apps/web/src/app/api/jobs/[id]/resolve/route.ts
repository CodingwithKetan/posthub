import { ResolveJobInput } from "@posthub/core";
import { getPostIdForJob, resolveJob } from "@posthub/db";
import { kick } from "@/server/publish";
import { route } from "@/server/route";

type Params = { id: string };

/** A person says whether a post we couldn't confirm went out. */
export const POST = route<typeof ResolveJobInput, Params>({ permission: "post:publish", body: ResolveJobInput }, async ({ ctx, params, body }) => {
  await resolveJob(ctx.workspace.id, ctx.user.id, params.id, body.outcome, body.url);
  if (body.outcome === "not_posted") await kick(await getPostIdForJob(ctx.workspace.id, params.id));
  return { ok: true };
});
