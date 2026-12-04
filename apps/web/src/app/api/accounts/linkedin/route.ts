import { LinkedInConnectInput, invalid } from "@posthub/core";
import { consumePendingConnection, getPendingConnection, linkedinAccountsOfMember, renewAccountAccess, upsertConnectedAccount, type AccountDTO } from "@posthub/db";
import { linkedinAccessEnds, type LinkedInTarget, type LinkedInTokens } from "@posthub/publishing";
import { route } from "@/server/route";

type Secret = { tokens: LinkedInTokens };

/**
 * Add the profile and Pages the person picked. Each stores the member's token, encrypted (they
 * post with the same sign-in). Accounts this member added before get the new access too, since a
 * new sign-in renews it for all of them. Reconnecting an existing account replaces its token and
 * clears its error.
 */
export const POST = route<typeof LinkedInConnectInput>(
  { permission: "account:manage", body: LinkedInConnectInput, rateLimit: { name: "connect", limit: 10, windowSec: 60 } },
  async ({ ctx, body }) => {
    // Check the picks first, so a bad pick leaves the sign-in usable for another try.
    const pending = await getPendingConnection(ctx.workspace.id, ctx.user.id, body.pendingId, "linkedin");
    const targets = (pending.choices as unknown as Array<LinkedInTarget | { kind: "note" }>).filter((t): t is LinkedInTarget => t.kind !== "note");
    const picked = body.picks.map((pick) => {
      const t = targets.find((x) => x.kind === pick.kind && x.externalId === pick.externalId);
      if (!t) throw invalid("One of the picked accounts wasn’t in this sign-in. Start again.");
      if (t.problem) throw invalid(`${t.name}: ${t.problem}`);
      return t;
    });
    const { secret } = await consumePendingConnection<Secret>(ctx.workspace.id, ctx.user.id, body.pendingId, "linkedin");
    const tokens = secret.tokens;
    const expiresAt = linkedinAccessEnds(tokens);
    const accounts: AccountDTO[] = [];
    for (const t of picked) {
      accounts.push(
        await upsertConnectedAccount({
          workspaceId: ctx.workspace.id,
          actorId: ctx.user.id,
          platform: "linkedin",
          externalId: t.externalId,
          displayName: t.name,
          handle: t.handle,
          avatarUrl: t.avatarUrl,
          tokens,
          tokenExpiresAt: expiresAt,
          scopes: tokens.scopes,
          platformMeta: { kind: t.kind, memberId: tokens.memberId, ...(t.role ? { role: t.role } : {}) },
        }),
      );
    }
    const added = new Set(accounts.map((a) => a.id));
    let renewed = 0;
    for (const other of await linkedinAccountsOfMember(ctx.workspace.id, tokens.memberId)) {
      if (added.has(other.id)) continue;
      await renewAccountAccess(ctx.workspace.id, ctx.user.id, other.id, tokens, expiresAt);
      renewed++;
    }
    return { accounts, renewed };
  },
);
