import { ContactListInput } from "@posthub/core";
import { deleteContactList, updateContactList } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const PATCH = route<typeof ContactListInput, Params>({ permission: "contact:manage", body: ContactListInput }, async ({ ctx, params, body }) => ({
  list: await updateContactList(ctx.workspace.id, ctx.user.id, params.id, body),
}));

export const DELETE = route<undefined, Params>({ permission: "contact:manage" }, async ({ ctx, params }) => {
  await deleteContactList(ctx.workspace.id, ctx.user.id, params.id);
  return { ok: true };
});
