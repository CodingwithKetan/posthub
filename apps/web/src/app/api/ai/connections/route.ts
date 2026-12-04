import { AiConnectionInput } from "@posthub/core";
import { createAiConnection, listAiConnections } from "@posthub/db";
import { route } from "@/server/route";

// Readable by anyone who can use AI (the composer's model picker); never includes keys.
export const GET = route({ permission: "ai:use" }, async ({ ctx }) => ({ connections: await listAiConnections(ctx.workspace.id) }));

export const POST = route({ permission: "settings:ai", body: AiConnectionInput }, async ({ ctx, body }) => ({
  connection: await createAiConnection(ctx.workspace.id, ctx.user.id, body),
}));
