import { MetaConnectInput, invalid } from "@posthub/core";
import { consumePendingConnection, getPendingConnection, upsertConnectedAccount, type AccountDTO } from "@posthub/db";
import type { MetaTarget } from "@posthub/publishing";
import { route } from "@/server/route";

type Secret = { pageTokens: Record<string, string>; scopes: string[]; dataAccessExpiresAt: string | null };

/**
 * Add the Pages and Instagram accounts the person picked. Each stores its Page's token (the
 * Instagram account publishes through its linked Page), encrypted. Reconnecting an account that
 * already exists replaces its token and clears its error.
 */
export const POST = route<typeof MetaConnectInput>(
  { permission: "account:manage", body: MetaConnectInput, rateLimit: { name: "connect", limit: 10, windowSec: 60 } },
  async ({ ctx, body }) => {
    // Check the picks first, so a bad pick leaves the sign-in usable for another try.
    const pending = await getPendingConnection(ctx.workspace.id, ctx.user.id, body.pendingId);
    const targets = pending.choices as unknown as MetaTarget[];
    const picked = body.picks.map((pick) => {
      const t = targets.find((x) => x.platform === pick.platform && x.externalId === pick.externalId);
      if (!t) throw invalid("One of the picked accounts wasn’t in this sign-in. Start again.");
      if (t.problem) throw invalid(`${t.name}: ${t.problem}`);
      return t;
    });
    const { secret } = await consumePendingConnection<Secret>(ctx.workspace.id, ctx.user.id, body.pendingId);
    const accounts: AccountDTO[] = [];
    for (const t of picked) {
      const pageAccessToken = secret.pageTokens[t.pageId];
      if (!pageAccessToken) throw invalid(`Facebook didn’t give access to ${t.pageName}. Start again and allow it.`);
      accounts.push(
        await upsertConnectedAccount({
          workspaceId: ctx.workspace.id,
          actorId: ctx.user.id,
          platform: t.platform,
          externalId: t.externalId,
          displayName: t.name,
          handle: t.handle,
          avatarUrl: t.avatarUrl,
          tokens: t.platform === "instagram" ? { pageAccessToken, pageId: t.pageId } : { pageAccessToken },
          // Page tokens don't expire on their own, but Meta's data access does (about 90 days).
          tokenExpiresAt: secret.dataAccessExpiresAt ? new Date(secret.dataAccessExpiresAt) : null,
          scopes: secret.scopes,
          platformMeta: { pageId: t.pageId, pageName: t.pageName },
        }),
      );
    }
    return { accounts };
  },
);
