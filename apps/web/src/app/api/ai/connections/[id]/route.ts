import { AiConnectionInput } from "@posthub/core";
import { deleteAiConnection, updateAiConnection } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const PUT = route<typeof AiConnectionInput, Params>({ permission: "settings:ai", body: AiConnectionInput }, async ({ ctx, params, body }) => ({
  connection: await updateAiConnection(ctx.workspace.id, ctx.user.id, params.id, body),
}));

export const DELETE = route<undefined, Params>({ permission: "settings:ai" }, async ({ ctx, params }) => {
  await deleteAiConnection(ctx.workspace.id, ctx.user.id, params.id);
  return { ok: true };
});
