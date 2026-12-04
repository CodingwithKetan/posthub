import { TelegramConnectInput } from "@posthub/core";
import { upsertConnectedAccount } from "@posthub/db";
import { adapterContext, connectTelegram } from "@posthub/publishing";
import { route } from "@/server/route";

const noMedia = async (): Promise<Buffer> => {
  throw new Error("not used while connecting");
};

/**
 * Connect a Telegram channel or group: checks the token, the chat and the bot's rights, and
 * sends a test message. The bot token is stored encrypted and never comes back.
 */
export const POST = route<typeof TelegramConnectInput>(
  { permission: "account:manage", body: TelegramConnectInput, rateLimit: { name: "connect", limit: 10, windowSec: 60 } },
  async ({ ctx, body }) => {
    const c = await connectTelegram(body, adapterContext({ readMedia: noMedia }));
    const account = await upsertConnectedAccount({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, platform: "telegram", ...c });
    return { account };
  },
);
