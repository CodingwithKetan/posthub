import { WhatsAppConnectInput } from "@posthub/core";
import { upsertConnectedAccount } from "@posthub/db";
import { adapterContext, connectWhatsApp } from "@posthub/publishing";
import { asConnectError } from "@/server/connect-errors";
import { route } from "@/server/route";

const noMedia = async (): Promise<Buffer> => {
  throw new Error("not used while connecting");
};

/**
 * Connect a WhatsApp business number (Cloud API): checks the System User token can read the
 * number, that the number belongs to the WhatsApp Business Account, and syncs its templates.
 * The token is stored encrypted and never comes back.
 */
export const POST = route<typeof WhatsAppConnectInput>(
  { permission: "account:manage", body: WhatsAppConnectInput, rateLimit: { name: "connect", limit: 10, windowSec: 60 } },
  async ({ ctx, body }) => {
    try {
      const { templates, ...c } = await connectWhatsApp(body, adapterContext({ readMedia: noMedia }));
      const account = await upsertConnectedAccount({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, platform: "whatsapp", ...c });
      return { account, templates: templates.length, approved: templates.filter((t) => t.status === "APPROVED").length };
    } catch (err) {
      throw asConnectError(err, {
        token_rejected: "accessToken:WhatsApp didn’t accept this token",
        whatsapp_10: "accessToken:Missing a permission",
        whatsapp_200: "accessToken:Missing a permission",
        phone_not_found: "phoneNumberId:Not found for this token",
        waba_not_found: "wabaId:Not found for this token",
        waba_mismatch: "phoneNumberId:Not in this WhatsApp Business Account",
      });
    }
  },
);
