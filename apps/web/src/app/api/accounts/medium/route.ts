import { MediumConnectInput } from "@posthub/core";
import { upsertConnectedAccount } from "@posthub/db";
import { adapterContext, connectMedium } from "@posthub/publishing";
import { asConnectError } from "@/server/connect-errors";
import { route } from "@/server/route";

const noMedia = async (): Promise<Buffer> => {
  throw new Error("not used while connecting");
};

/**
 * Connect a Medium profile. With an integration token (only accounts that already had one: Medium
 * issues no new ones) it's checked against Medium and posts go through the API. Without one,
 * posts wait at "Your turn" for a person to paste them into Medium.
 */
export const POST = route<typeof MediumConnectInput>(
  { permission: "account:manage", body: MediumConnectInput, rateLimit: { name: "connect", limit: 10, windowSec: 60 } },
  async ({ ctx, body }) => {
    try {
      const c = await connectMedium(body, adapterContext({ readMedia: noMedia }));
      const account = await upsertConnectedAccount({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, platform: "medium", ...c });
      return { account, mode: c.platformMeta.mode };
    } catch (err) {
      throw asConnectError(err, { token_rejected: "token:Medium didn’t accept this token", profile_mismatch: "profile:The token is for another profile" });
    }
  },
);
