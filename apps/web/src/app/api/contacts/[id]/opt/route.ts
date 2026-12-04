import { ContactOptInput } from "@posthub/core";
import { setContactOpt } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

/** Opt a contact out by hand, or record a new opt-in (they agreed again). */
export const POST = route<typeof ContactOptInput, Params>({ permission: "contact:manage", body: ContactOptInput }, async ({ ctx, params, body }) => ({
  contact: await setContactOpt(ctx.workspace.id, ctx.user.id, params.id, body),
}));
