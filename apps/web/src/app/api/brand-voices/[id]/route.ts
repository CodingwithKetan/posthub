import { BrandVoiceInput } from "@posthub/core";
import { deleteBrandVoice, updateBrandVoice } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const PUT = route<typeof BrandVoiceInput, Params>({ permission: "settings:ai", body: BrandVoiceInput }, async ({ ctx, params, body }) => ({
  voice: await updateBrandVoice(ctx.workspace.id, ctx.user.id, params.id, body),
}));

export const DELETE = route<undefined, Params>({ permission: "settings:ai" }, async ({ ctx, params }) => {
  await deleteBrandVoice(ctx.workspace.id, ctx.user.id, params.id);
  return { ok: true };
});
