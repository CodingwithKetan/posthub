import { getAccount, patchAccountMeta, unsealAccountTokens } from "@posthub/db";
import { conflict } from "@posthub/core";
import { adapterContext, syncWhatsAppTemplates, type WhatsAppTokens } from "@posthub/publishing";
import { asConnectError } from "@/server/connect-errors";
import { route } from "@/server/route";

type Params = { id: string };

const noMedia = async (): Promise<Buffer> => {
  throw new Error("not used");
};

/** Read a WhatsApp number's templates again from Meta (new ones, approvals, pauses). */
export const POST = route<undefined, Params>({ permission: "post:write", rateLimit: { name: "templates", limit: 10, windowSec: 60 } }, async ({ ctx, params }) => {
  const account = await getAccount(ctx.workspace.id, params.id);
  if (account.platform !== "whatsapp") throw conflict("Only WhatsApp numbers have templates");
  if (account.isSample) throw conflict("Sample accounts have no templates");
  try {
    const tokens = await unsealAccountTokens<WhatsAppTokens>(ctx.workspace.id, params.id);
    const templates = await syncWhatsAppTemplates(tokens, adapterContext({ readMedia: noMedia }));
    await patchAccountMeta(ctx.workspace.id, params.id, { templates, templatesSyncedAt: new Date().toISOString() });
    return { templates, syncedAt: new Date().toISOString() };
  } catch (err) {
    throw asConnectError(err);
  }
});
