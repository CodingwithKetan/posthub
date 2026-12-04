import { RescheduleInput, can, forbidden } from "@posthub/core";
import { reschedulePost } from "@/server/publish";
import { route } from "@/server/route";

type Params = { id: string };

/** Move a post to a new time (calendar). Whoever can publish or approve may move it. */
export const POST = route<typeof RescheduleInput, Params>({ permission: "post:write", body: RescheduleInput }, async ({ ctx, params, body }) => {
  if (!can(ctx.role, "post:publish") && !can(ctx.role, "post:approve")) throw forbidden();
  return reschedulePost({ workspaceId: ctx.workspace.id, userId: ctx.user.id }, params.id, body);
});
