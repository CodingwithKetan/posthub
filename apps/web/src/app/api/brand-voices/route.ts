import { BrandVoiceInput } from "@posthub/core";
import { createBrandVoice, listBrandVoices } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({ permission: "ai:use" }, async ({ ctx }) => ({ voices: await listBrandVoices(ctx.workspace.id) }));

export const POST = route({ permission: "settings:ai", body: BrandVoiceInput }, async ({ ctx, body }) => ({
  voice: await createBrandVoice(ctx.workspace.id, ctx.user.id, body),
}));
