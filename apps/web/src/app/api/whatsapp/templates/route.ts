import type { WhatsAppTemplateDef } from "@posthub/core";
import { getAccountsMeta, listAccounts } from "@posthub/db";
import { route } from "@/server/route";

/** Each WhatsApp number's synced templates, for the composer's template picker and preview. */
export const GET = route({ permission: "post:write" }, async ({ ctx }) => {
  const accounts = (await listAccounts(ctx.workspace.id, { platform: "whatsapp" })).filter((a) => !a.isSample);
  const meta = await getAccountsMeta(ctx.workspace.id, accounts.map((a) => a.id));
  return {
    numbers: accounts.map((a) => ({
      accountId: a.id,
      displayName: a.displayName,
      handle: a.handle,
      templates: (Array.isArray(meta[a.id]?.templates) ? meta[a.id]!.templates : []) as WhatsAppTemplateDef[],
      syncedAt: (meta[a.id]?.templatesSyncedAt as string | undefined) ?? null,
    })),
  };
});
