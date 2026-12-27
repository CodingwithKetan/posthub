/**
 * "Continue with LinkedIn": one sign-in can add the person's own profile and, when the app has
 * LinkedIn's Community Management API (LINKEDIN_PAGES=true), the Company Pages they administer.
 *   1. authUrl → LinkedIn's consent screen (state ties the answer to this browser and workspace)
 *   2. code → access token (60 days). Apps LinkedIn has approved for it also get a refresh token
 *      (a year); others reconnect when the 60 days are up.
 *   3. who signed in: OpenID Connect userinfo (self-serve apps) or /v2/me (Community Management
 *      apps, which can't add the OpenID product)
 *   4. Pages: organizationAcls (the person's approved roles), then the Pages' names
 *   5. the person ticks what to add
 * Every account from one sign-in stores the same member token, sealed.
 */
import { AppError, invalid } from "@posthub/core";
import { PublishError, type LinkedInConfig } from "../adapter";
import { classifyLinkedInFailure, encUrn, liCall, readLinkedInError } from "./api";
import { networkCode } from "../youtube/api";

/** Self-serve app: "Sign in with LinkedIn using OpenID Connect" + "Share on LinkedIn". */
export const LINKEDIN_MEMBER_SCOPES = ["openid", "profile", "w_member_social"] as const;
/** An app approved for the Community Management API: the person, their Pages, posting as both. */
export const LINKEDIN_PAGE_SCOPES = [
  "r_basicprofile",
  "w_member_social",
  "w_organization_social",
  "r_organization_social",
  "rw_organization_admin", // also a Page's post numbers and follower count (Analytics)
  "r_member_postAnalytics", // Analytics: the person's own post numbers
  "r_member_profileAnalytics", // Analytics: the person's follower count
] as const;

/** Page roles that may post (Posts API: w_organization_social). */
const POSTING_ROLES = new Set(["ADMINISTRATOR", "CONTENT_ADMINISTRATOR", "CONTENT_ADMIN"]);
const ROLE_NAMES: Record<string, string> = {
  ANALYST: "Analyst",
  CURATOR: "Curator",
  RECRUITING_POSTER: "Recruiting poster",
  DIRECT_SPONSORED_CONTENT_POSTER: "Sponsored content poster",
  LEAD_CAPTURE_ADMINISTRATOR: "Lead capture admin",
  LEAD_GEN_FORMS_MANAGER: "Lead gen forms manager",
};

export function linkedinScopes(cfg: LinkedInConfig): string[] {
  if (cfg.scopes?.length) return cfg.scopes;
  return [...(cfg.pages ? LINKEDIN_PAGE_SCOPES : LINKEDIN_MEMBER_SCOPES)];
}

export type LinkedInTokens = {
  accessToken: string;
  /** ISO time the access token stops working (60 days after sign-in or refresh). */
  accessTokenExpiresAt: string;
  /** Only for apps LinkedIn approved for programmatic refresh. */
  refreshToken?: string;
  refreshTokenExpiresAt?: string | null;
  scopes: string[];
  /** The member who signed in (urn:li:person:<id>). */
  memberId: string;
};

export function linkedinAuthUrl(cfg: LinkedInConfig, redirectUri: string, state: string): string {
  if (!cfg.clientId) throw invalid("LinkedIn isn’t set up: LINKEDIN_CLIENT_ID is missing.");
  const u = new URL(`${cfg.authBase.replace(/\/+$/, "")}/oauth/v2/authorization`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("scope", linkedinScopes(cfg).join(" "));
  return u.toString();
}

type TokenAnswer = { access_token?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number; scope?: string; error?: string; error_description?: string };

async function tokenCall(cfg: LinkedInConfig, f: typeof fetch, params: Record<string, string>): Promise<{ res: Response; body: TokenAnswer | null }> {
  if (!cfg.clientId || !cfg.clientSecret) throw invalid("LinkedIn isn’t set up: set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET.");
  const res = await f(`${cfg.tokenBase.replace(/\/+$/, "")}/oauth/v2/accessToken`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }),
    signal: AbortSignal.timeout(20_000),
    redirect: "error",
  });
  return { res, body: (await res.json().catch(() => null)) as TokenAnswer | null };
}

const later = (now: Date, sec?: number) => (sec && sec > 0 ? new Date(now.getTime() + sec * 1000).toISOString() : null);

/** The sign-in code → tokens (memberId is filled in by fetchMember). Errors are for the person signing in. */
export async function exchangeLinkedInCode(cfg: LinkedInConfig, f: typeof fetch, code: string, redirectUri: string, now = new Date()): Promise<Omit<LinkedInTokens, "memberId">> {
  let r;
  try {
    r = await tokenCall(cfg, f, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw invalid("Couldn’t reach LinkedIn to finish signing in. Try again.");
  }
  const b = r.body;
  if (!r.res.ok || !b?.access_token) {
    if (b?.error === "invalid_client") throw invalid("LinkedIn rejected this server’s client id or secret (LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET).");
    throw invalid(`LinkedIn didn’t complete the sign-in${b?.error_description ? `: “${b.error_description}”` : ""}. Try again.`);
  }
  const scopes = (b.scope ?? "").split(/[\s,]+/).filter(Boolean);
  if (scopes.length && !scopes.includes("w_member_social") && !scopes.includes("w_organization_social")) {
    throw invalid("LinkedIn didn’t give PostHub permission to post. Check that the LinkedIn app has the “Share on LinkedIn” product, then connect again.");
  }
  return {
    accessToken: b.access_token,
    accessTokenExpiresAt: later(now, b.expires_in ?? 60 * 86400)!,
    ...(b.refresh_token ? { refreshToken: b.refresh_token, refreshTokenExpiresAt: later(now, b.refresh_token_expires_in) } : {}),
    scopes,
  };
}

/**
 * A new access token from the refresh token (approved apps only). Refreshing doesn't extend the
 * refresh token itself: after its year, the person signs in again.
 */
export async function refreshLinkedInToken(cfg: LinkedInConfig, f: typeof fetch, tokens: LinkedInTokens, now = new Date()): Promise<LinkedInTokens> {
  if (!tokens.refreshToken) throw new PublishError("permanent", "no_refresh", "This LinkedIn sign-in can’t be renewed. Reconnect it.");
  let r;
  try {
    r = await tokenCall(cfg, f, { grant_type: "refresh_token", refresh_token: tokens.refreshToken });
  } catch (err) {
    if (err instanceof AppError) throw new PublishError("permanent", "not_configured", err.message);
    throw classifyLinkedInFailure({ network: networkCode(err), mutation: false });
  }
  const b = r.body;
  if (r.res.ok && b?.access_token) {
    return {
      ...tokens,
      accessToken: b.access_token,
      accessTokenExpiresAt: later(now, b.expires_in ?? 60 * 86400)!,
      refreshToken: b.refresh_token ?? tokens.refreshToken,
      // The refresh token keeps its original end date; LinkedIn says how long is left.
      refreshTokenExpiresAt: later(now, b.refresh_token_expires_in) ?? tokens.refreshTokenExpiresAt ?? null,
      scopes: b.scope ? b.scope.split(/[\s,]+/).filter(Boolean) : tokens.scopes,
    };
  }
  if (r.res.status === 400 || r.res.status === 401) {
    const why = "LinkedIn ended PostHub’s access (the sign-in’s year is up, or access was removed). Reconnect it.";
    throw new PublishError("permanent", "token_rejected", why, { accountProblem: why });
  }
  throw new PublishError("retryable", `token_${r.res.status}`, "LinkedIn couldn’t renew access just now. Trying again.");
}

export type LinkedInMember = { id: string; name: string; avatarUrl: string | null; vanityName: string | null };

/** Who signed in. OpenID userinfo when the token has `openid`, else the profile API (/v2/me). */
export async function fetchLinkedInMember(cfg: LinkedInConfig, f: typeof fetch, accessToken: string, scopes: string[]): Promise<LinkedInMember> {
  const base = cfg.apiBase.replace(/\/+$/, "");
  const useOidc = scopes.includes("openid") || !scopes.includes("r_basicprofile");
  const url = useOidc ? `${base}/v2/userinfo` : `${base}/v2/me`;
  let res: Response;
  try {
    res = await f(url, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000), redirect: "error" });
  } catch (err) {
    throw classifyLinkedInFailure({ network: networkCode(err), mutation: false });
  }
  if (!res.ok) throw classifyLinkedInFailure({ status: res.status, error: await readLinkedInError(res), mutation: false });
  const b = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (useOidc) {
    const id = typeof b?.sub === "string" ? b.sub : "";
    if (!id) throw new PublishError("retryable", "unreadable_answer", "LinkedIn didn’t say who signed in. Try again.");
    return { id, name: String(b?.name ?? "").trim() || "LinkedIn member", avatarUrl: typeof b?.picture === "string" ? b.picture : null, vanityName: null };
  }
  const id = typeof b?.id === "string" ? b.id : "";
  if (!id) throw new PublishError("retryable", "unreadable_answer", "LinkedIn didn’t say who signed in. Try again.");
  const name = [b?.localizedFirstName, b?.localizedLastName].filter((x) => typeof x === "string" && x).join(" ");
  return { id, name: name || "LinkedIn member", avatarUrl: null, vanityName: typeof b?.vanityName === "string" ? b.vanityName : null };
}

export type LinkedInTarget = {
  kind: "person" | "organization";
  /** Person id (from the sign-in) or organization id (digits). */
  externalId: string;
  name: string;
  handle: string | null;
  avatarUrl: string | null;
  /** The person's role on a Page, in words. */
  role: string | null;
  /** Why it can't be added, in words (a role that can't post). */
  problem: string | null;
};

type AclRow = { organization?: string; organizationTarget?: string; role?: string; state?: string };

/** The Company Pages this person has an approved role on, with their names. Needs the Community Management API. */
export async function listLinkedInPages(cfg: LinkedInConfig, f: typeof fetch, accessToken: string): Promise<LinkedInTarget[]> {
  const roles = new Map<string, string[]>();
  for (let start = 0; start < 1000; start += 100) {
    const r = await liCall<{ elements?: AclRow[]; paging?: { total?: number; links?: Array<{ rel?: string }> } }>(cfg, f, accessToken, {
      method: "GET",
      path: `/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100&start=${start}`,
    });
    const rows = r.body?.elements ?? [];
    for (const row of rows) {
      const urn = row.organization ?? row.organizationTarget ?? "";
      const id = /^urn:li:organization:(\d+)$/.exec(urn)?.[1];
      if (!id || (row.state && row.state !== "APPROVED")) continue;
      roles.set(id, [...(roles.get(id) ?? []), String(row.role ?? "")]);
    }
    const more = r.body?.paging?.links?.some((l) => l.rel === "next") ?? false;
    if (!more || rows.length === 0) break;
  }
  if (!roles.size) return [];
  const ids = [...roles.keys()];
  const names = new Map<string, { name: string; vanity: string | null }>();
  // Names in one call; a failure here only costs the names.
  try {
    const r = await liCall<{ results?: Record<string, { localizedName?: string; vanityName?: string; name?: { localized?: Record<string, string> } }> }>(cfg, f, accessToken, {
      method: "GET",
      path: `/rest/organizationsLookup?ids=List(${ids.map(encUrn).join(",")})`,
    });
    for (const [id, o] of Object.entries(r.body?.results ?? {})) {
      const localized = o.name?.localized ? Object.values(o.name.localized)[0] : undefined;
      names.set(id, { name: o.localizedName || localized || "", vanity: o.vanityName ?? null });
    }
  } catch {
    /* fall back to ids */
  }
  return ids.map((id) => {
    const rs = roles.get(id)!;
    const canPost = rs.some((x) => POSTING_ROLES.has(x));
    const n = names.get(id);
    const shown = rs.map((x) => (x === "ADMINISTRATOR" ? "Super admin" : x.startsWith("CONTENT_ADMIN") ? "Content admin" : (ROLE_NAMES[x] ?? x))).join(", ");
    return {
      kind: "organization" as const,
      externalId: id,
      name: n?.name || `Company Page ${id}`,
      handle: n?.vanity ? `linkedin.com/company/${n.vanity}` : null,
      avatarUrl: null,
      role: shown || null,
      problem: canPost ? null : `Your role on this Page (${shown || "unknown"}) can’t post. A Super admin can make you a Content admin.`,
    };
  });
}

/** The posting role this person still has on one Page, or null. Used by the health check. */
export async function linkedinPageRole(cfg: LinkedInConfig, f: typeof fetch, accessToken: string, orgId: string): Promise<string | null> {
  const r = await liCall<{ elements?: AclRow[] }>(cfg, f, accessToken, {
    method: "GET",
    path: `/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100`,
  });
  const rows = (r.body?.elements ?? []).filter((row) => (row.organization ?? row.organizationTarget) === `urn:li:organization:${orgId}`);
  return rows.map((x) => String(x.role ?? "")).find((x) => POSTING_ROLES.has(x)) ?? null;
}

/** Everything one sign-in can add: the person, then their Pages (when the app has Page access). */
export async function listLinkedInTargets(cfg: LinkedInConfig, f: typeof fetch, accessToken: string, scopes: string[]): Promise<{ member: LinkedInMember; targets: LinkedInTarget[]; pagesNote: string | null }> {
  const member = await fetchLinkedInMember(cfg, f, accessToken, scopes);
  const targets: LinkedInTarget[] = [];
  const canPostAsMember = scopes.length === 0 || scopes.includes("w_member_social");
  targets.push({
    kind: "person",
    externalId: member.id,
    name: member.name,
    handle: member.vanityName ? `linkedin.com/in/${member.vanityName}` : null,
    avatarUrl: member.avatarUrl,
    role: null,
    problem: canPostAsMember ? null : "The LinkedIn app can’t post as you (no w_member_social permission).",
  });
  let pagesNote: string | null = null;
  const pageAccess = scopes.includes("w_organization_social") || (scopes.length === 0 && cfg.pages);
  if (pageAccess) {
    try {
      targets.push(...(await listLinkedInPages(cfg, f, accessToken)));
    } catch (err) {
      pagesNote = `Couldn’t list your Company Pages: ${err instanceof PublishError ? err.message : "LinkedIn didn’t answer"}`;
    }
  } else {
    pagesNote = cfg.pages
      ? "LinkedIn didn’t give access to Company Pages on this sign-in."
      : "Company Pages appear here once LinkedIn approves this app for its Community Management API (then set LINKEDIN_PAGES=true).";
  }
  return { member, targets, pagesNote };
}
