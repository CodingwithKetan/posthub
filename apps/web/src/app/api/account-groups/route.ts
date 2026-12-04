import { AccountGroupInput } from "@posthub/core";
import { createGroup, listGroups } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({ permission: "account:read" }, async ({ ctx }) => ({ groups: await listGroups(ctx.workspace.id) }));

export const POST = route({ permission: "group:manage", body: AccountGroupInput }, async ({ ctx, body }) => ({
  group: await createGroup(ctx.workspace.id, ctx.user.id, body),
}));
