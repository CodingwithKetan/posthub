import { AccountSettingsInput } from "@posthub/core";
import { deleteAccount, getAccount, updateAccountSettings } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const GET = route<undefined, Params>({ permission: "account:read" }, async ({ ctx, params }) => ({
  account: await getAccount(ctx.workspace.id, params.id),
}));

export const PATCH = route<typeof AccountSettingsInput, Params>(
  { permission: "account:manage", body: AccountSettingsInput },
  async ({ ctx, params, body }) => ({
    account: await updateAccountSettings(ctx.workspace.id, ctx.user.id, params.id, body),
  }),
);

export const DELETE = route<undefined, Params>({ permission: "account:manage" }, async ({ ctx, params }) => {
  await deleteAccount(ctx.workspace.id, ctx.user.id, params.id);
  return { ok: true };
});
