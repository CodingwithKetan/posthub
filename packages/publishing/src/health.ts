import { connectDb, models, saveRefreshedTokens, setAccountHealth, unsealAccountTokens } from "@posthub/db";
import { PublishError, type AdapterContext, type HealthResult } from "./adapter";
import { getAdapter } from "./registry";

/**
 * Check one account's credentials and rights and record the result. "Couldn't check" (Telegram
 * unreachable) leaves the account's status alone rather than flagging a healthy account.
 */
export async function checkAccountHealth(workspaceId: string, accountId: string, ctx: AdapterContext): Promise<HealthResult> {
  await connectDb();
  const a = await models.Account.findOne({ _id: accountId, workspaceId }).lean();
  if (!a) return { ok: false, reason: "Account not found" };
  if (a.platformMeta?.sample === true) return { ok: null, reason: "Sample accounts can’t be checked." };
  const adapter = getAdapter(a.platform);
  if (!adapter) return { ok: null, reason: "Checking this platform arrives with its integration." };
  let tokens = await unsealAccountTokens(workspaceId, accountId);
  const acct = {
    id: String(a._id),
    platform: a.platform,
    externalId: a.externalId,
    displayName: a.displayName,
    handle: a.handle ?? null,
    defaultLanguage: a.defaultLanguage ?? null,
    defaultHashtags: a.defaultHashtags ?? [],
    defaultSignature: a.defaultSignature ?? "",
    platformMeta: a.platformMeta ?? {},
  };
  // Renew short-lived access first (YouTube); a refused renewal is the account's problem.
  try {
    const fresh = await adapter.refreshToken(acct, tokens, ctx);
    if (fresh) {
      tokens = fresh.tokens;
      await saveRefreshedTokens(workspaceId, accountId, tokens, fresh.expiresAt);
    }
  } catch (err) {
    if (err instanceof PublishError && err.accountProblem) {
      await setAccountHealth(accountId, false, err.accountProblem);
      return { ok: false, reason: err.accountProblem };
    }
    return { ok: null, reason: (err as Error).message };
  }
  const r = await adapter.verify(acct, tokens, ctx);
  if (r.ok === true) {
    await setAccountHealth(accountId, true, null);
    const set: Record<string, unknown> = {};
    if (r.scopes) set.scopes = r.scopes;
    for (const [k, v] of Object.entries(r.meta ?? {})) set[`platformMeta.${k}`] = v;
    if (r.expiresAt !== undefined) {
      set.tokenExpiresAt = r.expiresAt;
      // Meta's and LinkedIn's access can't be renewed without the person signing in again: warn a week ahead.
      if (r.expiresAt && r.expiresAt.getTime() - Date.now() < 7 * 24 * 3600_000) {
        set.status = r.expiresAt.getTime() <= Date.now() ? "expired" : "expiring";
        set.statusReason = r.expiresAt.getTime() <= Date.now() ? "Access has expired. Reconnect to keep publishing." : "Access expires soon. Reconnect to renew it.";
      }
    }
    if (Object.keys(set).length) await models.Account.updateOne({ _id: accountId }, { $set: set });
  } else if (r.ok === false) {
    await setAccountHealth(accountId, false, r.reason);
  }
  return r;
}
