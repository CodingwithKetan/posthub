import { ChangeRoleInput } from "@posthub/core";
import { changeRole, removeMember } from "@posthub/db";
import { route } from "@/server/route";

type Params = { userId: string };

export const PATCH = route<typeof ChangeRoleInput, Params>(
  { permission: "member:manage", body: ChangeRoleInput },
  async ({ ctx, params, body }) => {
    await changeRole(ctx.workspace.id, ctx.user.id, params.userId, body.role);
    return { ok: true };
  },
);

export const DELETE = route<undefined, Params>({ permission: "member:manage" }, async ({ ctx, params }) => {
  await removeMember(ctx.workspace.id, ctx.user.id, params.userId);
  return { ok: true };
});
