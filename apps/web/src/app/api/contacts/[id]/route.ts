import { ContactUpdateInput } from "@posthub/core";
import { deleteContact, updateContact } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const PATCH = route<typeof ContactUpdateInput, Params>({ permission: "contact:manage", body: ContactUpdateInput }, async ({ ctx, params, body }) => ({
  contact: await updateContact(ctx.workspace.id, ctx.user.id, params.id, body),
}));

/** Deletes the contact for good (for a deletion request). To stop messages, opt them out instead. */
export const DELETE = route<undefined, Params>({ permission: "contact:manage" }, async ({ ctx, params }) => {
  await deleteContact(ctx.workspace.id, ctx.user.id, params.id);
  return { ok: true };
});
