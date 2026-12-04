import { SendBackInput, can, forbidden } from "@posthub/core";
import { sendBackToDraft } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

/** Unschedule (whoever can publish) or send back with a note (approvers). Only before anything was sent. */
export const POST = route<typeof SendBackInput, Params>({ permission: "post:write", body: SendBackInput }, async ({ ctx, params, body }) => {
  if (!can(ctx.role, "post:publish") && !can(ctx.role, "post:approve")) throw forbidden();
  return sendBackToDraft(ctx.workspace.id, ctx.user.id, params.id, body.note);
});
