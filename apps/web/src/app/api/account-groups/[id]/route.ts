import { AccountGroupInput } from "@posthub/core";
import { deleteGroup, updateGroup } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const PUT = route<typeof AccountGroupInput, Params>(
  { permission: "group:manage", body: AccountGroupInput },
  async ({ ctx, params, body }) => ({ group: await updateGroup(ctx.workspace.id, ctx.user.id, params.id, body) }),
);

export const DELETE = route<undefined, Params>({ permission: "group:manage" }, async ({ ctx, params }) => {
  await deleteGroup(ctx.workspace.id, ctx.user.id, params.id);
  return { ok: true };
});
