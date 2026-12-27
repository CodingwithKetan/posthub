/**
 * "Continue with Facebook": one sign-in finds the person's Facebook Pages and the Instagram
 * professional accounts linked to them. The flow:
 *   1. authUrl → Facebook's consent dialog (state ties the answer to this browser and workspace)
 *   2. code → short-lived user token → long-lived user token (about 60 days)
 *   3. /me/accounts → each Page with its own Page token (these don't expire on their own)
 *   4. the person ticks which Pages and Instagram accounts to add
 * Page tokens are what's stored and used to publish, for both the Page and its Instagram account.
 */
import { invalid } from "@posthub/core";
import { PublishError, type MetaConfig } from "../adapter";
import { graphCall } from "./graph";

/** Asked for once, covering both platforms. Each is needed: */
export const META_SCOPES = [
  "pages_show_list", // list the Pages the person manages
  "pages_read_engagement", // read Page details (required alongside pages_manage_posts)
  "pages_manage_posts", // publish to the Page
  "business_management", // Pages owned through a Business portfolio
  "instagram_basic", // read the linked Instagram account
  "instagram_content_publish", // publish to Instagram
  "instagram_manage_comments", // hashtags in the first comment
  "read_insights", // Analytics: a Page post's views, reach and clicks
  "instagram_manage_insights", // Analytics: an Instagram post's views, reach and saves
] as const;

/** Rights Analytics needs. An account connected without one shows "Reconnect" for those numbers. */
export const META_INSIGHTS_SCOPE = { facebook: "read_insights", instagram: "instagram_manage_insights" } as const;

/** Page tasks that allow publishing. */
const PUBLISH_TASKS = ["CREATE_CONTENT", "MANAGE"];

export function metaAuthUrl(cfg: MetaConfig, redirectUri: string, state: string): string {
  if (!cfg.appId) throw invalid("Facebook isn’t set up: META_APP_ID is missing.");
  const u = new URL(`${cfg.oauthBase.replace(/\/+$/, "")}/${cfg.version}/dialog/oauth`);
  u.searchParams.set("client_id", cfg.appId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", META_SCOPES.join(","));
  return u.toString();
}

type TokenAnswer = { access_token: string; token_type?: string; expires_in?: number };
export type DebugToken = { is_valid: boolean; scopes?: string[]; expires_at?: number; data_access_expires_at?: number; user_id?: string };

const call = <T>(cfg: MetaConfig, f: typeof fetch, path: string, token: string, params: Record<string, string | number | undefined> = {}) =>
  graphCall<T>({ cfg, method: "GET", path, token, params, timeoutMs: 20_000, fetch: f, platform: "Facebook", mutation: false });

/** Explain a failure during connect in plain words (never retried: the person is waiting). */
function connectError(err: unknown, what: string): never {
  if (err instanceof PublishError) throw invalid(`${what} ${err.message}`);
  throw err;
}

/** Code → long-lived user token, with when it (and Meta's data access) expire. */
export async function exchangeMetaCode(cfg: MetaConfig, f: typeof fetch, code: string, redirectUri: string): Promise<{ userToken: string; expiresAt: Date | null; dataAccessExpiresAt: Date | null; scopes: string[] }> {
  if (!cfg.appId || !cfg.appSecret) throw invalid("Facebook isn’t set up: set META_APP_ID and META_APP_SECRET.");
  // The token endpoints take the app's credentials, not a user token; graphCall's token slot is
  // left empty here and the secret goes as a parameter, as Meta documents for these two calls.
  const raw = async (params: Record<string, string>) => {
    const u = new URL(`${cfg.graphBase.replace(/\/+$/, "")}/${cfg.version}/oauth/access_token`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    let res: Response;
    try {
      res = await f(u, { signal: AbortSignal.timeout(20_000), redirect: "error" });
    } catch {
      throw invalid("Couldn’t reach Facebook to finish signing in. Try again.");
    }
    const body = (await res.json().catch(() => null)) as (TokenAnswer & { error?: { message?: string } }) | null;
    if (!res.ok || !body?.access_token) throw invalid(`Facebook didn’t complete the sign-in${body?.error?.message ? `: “${body.error.message}”` : ""}. Try again.`);
    return body;
  };
  const short = await raw({ client_id: cfg.appId, client_secret: cfg.appSecret, redirect_uri: redirectUri, code });
  const long = await raw({ grant_type: "fb_exchange_token", client_id: cfg.appId, client_secret: cfg.appSecret, fb_exchange_token: short.access_token });
  const info = await debugMetaToken(cfg, f, long.access_token).catch(() => null);
  const at = (s?: number) => (s && s > 0 ? new Date(s * 1000) : null);
  return {
    userToken: long.access_token,
    expiresAt: at(info?.expires_at) ?? (long.expires_in ? new Date(Date.now() + long.expires_in * 1000) : null),
    dataAccessExpiresAt: at(info?.data_access_expires_at),
    scopes: info?.scopes ?? [],
  };
}

/** What Meta says about a token: valid, its permissions, when access ends. Needs the app secret. */
export async function debugMetaToken(cfg: MetaConfig, f: typeof fetch, token: string): Promise<DebugToken> {
  if (!cfg.appId || !cfg.appSecret) throw invalid("META_APP_ID and META_APP_SECRET are needed to check tokens.");
  const r = await graphCall<{ data: DebugToken }>({
    cfg: { ...cfg, appSecret: undefined }, // the app token is the credential here; no proof
    method: "GET",
    path: "debug_token",
    token: `${cfg.appId}|${cfg.appSecret}`,
    params: { input_token: token },
    timeoutMs: 20_000,
    fetch: f,
    platform: "Facebook",
    mutation: false,
  });
  return r.data;
}

export type MetaTarget = {
  platform: "facebook" | "instagram";
  externalId: string;
  name: string;
  handle: string | null;
  avatarUrl: string | null;
  pageId: string;
  pageName: string;
  /** Why it can't be added, in words (no publishing rights on the Page). */
  problem: string | null;
};

type PageRow = {
  id: string;
  name: string;
  username?: string;
  access_token?: string;
  tasks?: string[];
  picture?: { data?: { url?: string } };
  instagram_business_account?: { id: string; username?: string; name?: string; profile_picture_url?: string };
};

/** Every Page the person manages, its token, and its linked Instagram account. */
export async function listMetaTargets(cfg: MetaConfig, f: typeof fetch, userToken: string): Promise<{ targets: MetaTarget[]; pageTokens: Record<string, string> }> {
  const fields = "id,name,username,access_token,tasks,picture{url},instagram_business_account{id,username,name,profile_picture_url}";
  const rows: PageRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await call<{ data: PageRow[]; paging?: { cursors?: { after?: string }; next?: string } }>(cfg, f, "me/accounts", userToken, { fields, limit: 100, after }).catch((e) =>
      connectError(e, "Couldn’t list your Facebook Pages."),
    );
    rows.push(...r.data);
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) break;
  }
  const targets: MetaTarget[] = [];
  const pageTokens: Record<string, string> = {};
  for (const p of rows) {
    const canPost = (p.tasks ?? []).some((t) => PUBLISH_TASKS.includes(t));
    const problem = !p.access_token ? "Facebook didn’t give access to this Page." : !canPost ? "Your role on this Page can’t create posts. Ask a Page admin for Content access." : null;
    if (p.access_token) pageTokens[p.id] = p.access_token;
    targets.push({ platform: "facebook", externalId: p.id, name: p.name, handle: p.username ? `@${p.username}` : null, avatarUrl: p.picture?.data?.url ?? null, pageId: p.id, pageName: p.name, problem });
    const ig = p.instagram_business_account;
    if (ig) {
      targets.push({
        platform: "instagram",
        externalId: ig.id,
        name: ig.name || (ig.username ? `@${ig.username}` : `Instagram ${ig.id}`),
        handle: ig.username ? `@${ig.username}` : null,
        avatarUrl: ig.profile_picture_url ?? null,
        pageId: p.id,
        pageName: p.name,
        problem,
      });
    }
  }
  return { targets, pageTokens };
}
