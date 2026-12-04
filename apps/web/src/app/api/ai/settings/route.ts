import { AiSettingsInput } from "@posthub/core";
import { getAiSettings, updateAiSettings } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({ permission: "ai:use" }, async ({ ctx }) => ({ settings: await getAiSettings(ctx.workspace.id) }));

export const PUT = route({ permission: "settings:ai", body: AiSettingsInput }, async ({ ctx, body }) => ({
  settings: await updateAiSettings(ctx.workspace.id, ctx.user.id, body),
}));
