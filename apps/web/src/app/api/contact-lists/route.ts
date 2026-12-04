import { ContactListInput } from "@posthub/core";
import { createContactList, listContactLists } from "@posthub/db";
import { route } from "@/server/route";

/** Names and counts only (no phone numbers), so anyone writing posts can pick lists. */
export const GET = route({ permission: "post:write" }, async ({ ctx }) => ({ lists: await listContactLists(ctx.workspace.id) }));

export const POST = route<typeof ContactListInput>({ permission: "contact:manage", body: ContactListInput }, async ({ ctx, body }) => ({
  list: await createContactList(ctx.workspace.id, ctx.user.id, body),
}));
