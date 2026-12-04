/**
 * "Continue with Google": one sign-in connects one YouTube channel (Google's account chooser
 * lets the person pick a Brand Account channel). The flow:
 *   1. authUrl → Google's consent screen (offline access, so we get a refresh token)
 *   2. code → access token (1 hour) + refresh token (lasting, until revoked)
 *   3. channels.list mine=true → the channel
 * Only the tokens are stored, sealed. The access token is renewed before each use.
 */
import { AppError, invalid } from "@posthub/core";
import { PublishError, type GoogleConfig } from "../adapter";
import { classifyYouTubeFailure, networkCode, readError } from "./api";

const SCOPE = (s: string) => `https://www.googleapis.com/auth/${s}`;
/** Asked for in one consent screen. Google lets people untick some; we check what was granted. */
export const YOUTUBE_SCOPES = [
  SCOPE("youtube.upload"), // upload videos and set thumbnails
  SCOPE("youtube.readonly"), // read the channel (name, picture) and the uploaded video's status
  SCOPE("youtube.force-ssl"), // caption tracks and playlists (optional: without it, captions are skipped)
] as const;
export const SCOPE_UPLOAD = YOUTUBE_SCOPES[0];
export const SCOPE_READ = YOUTUBE_SCOPES[1];
export const SCOPE_MANAGE = YOUTUBE_SCOPES[2];

export type YouTubeTokens = {
  refreshToken: string;
  accessToken: string;
  /** ISO time the access token stops working. */
  accessTokenExpiresAt: string;
  scopes: string[];
};

export function googleAuthUrl(cfg: GoogleConfig, redirectUri: string, state: string): string {
  if (!cfg.clientId) throw invalid("YouTube isn’t set up: GOOGLE_CLIENT_ID is missing.");
  const u = new URL(`${cfg.authBase.replace(/\/+$/, "")}/o/oauth2/v2/auth`);
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", YOUTUBE_SCOPES.join(" "));
  u.searchParams.set("access_type", "offline");
  // Always show consent, so Google always sends a refresh token (it only does on consent).
  u.searchParams.set("prompt", "consent select_account");
  u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

type TokenAnswer = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };

async function tokenCall(cfg: GoogleConfig, f: typeof fetch, params: Record<string, string>): Promise<{ res: Response; body: TokenAnswer | null }> {
  if (!cfg.clientId || !cfg.clientSecret) throw invalid("YouTube isn’t set up: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.");
  const res = await f(`${cfg.tokenBase.replace(/\/+$/, "")}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }),
    signal: AbortSignal.timeout(20_000),
    redirect: "error",
  });
  return { res, body: (await res.json().catch(() => null)) as TokenAnswer | null };
}

/** The sign-in code → tokens. Errors are for the person who is signing in, in words. */
export async function exchangeGoogleCode(cfg: GoogleConfig, f: typeof fetch, code: string, redirectUri: string, now = new Date()): Promise<YouTubeTokens> {
  let r;
  try {
    r = await tokenCall(cfg, f, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw invalid("Couldn’t reach Google to finish signing in. Try again.");
  }
  const b = r.body;
  if (!r.res.ok || !b?.access_token) throw invalid(`Google didn’t complete the sign-in${b?.error_description ? `: “${b.error_description}”` : ""}. Try again.`);
  if (!b.refresh_token) {
    throw invalid("Google didn’t give PostHub lasting access. Remove PostHub at myaccount.google.com/permissions, then connect again.");
  }
  const scopes = (b.scope ?? "").split(/\s+/).filter(Boolean);
  if (!scopes.includes(SCOPE_UPLOAD) || !(scopes.includes(SCOPE_READ) || scopes.includes(SCOPE_MANAGE))) {
    throw invalid("PostHub needs permission to upload videos and see your channel. Connect again and leave those boxes ticked on Google’s screen.");
  }
  return { refreshToken: b.refresh_token, accessToken: b.access_token, accessTokenExpiresAt: new Date(now.getTime() + (b.expires_in ?? 3600) * 1000).toISOString(), scopes };
}

/**
 * A new access token from the refresh token. invalid_grant means the person removed access, the
 * Google app is in Testing mode (sign-ins last 7 days), or the password changed: reconnect.
 */
export async function refreshGoogleToken(cfg: GoogleConfig, f: typeof fetch, tokens: YouTubeTokens, now = new Date()): Promise<YouTubeTokens> {
  let r;
  try {
    r = await tokenCall(cfg, f, { grant_type: "refresh_token", refresh_token: tokens.refreshToken });
  } catch (err) {
    if (err instanceof AppError) throw new PublishError("permanent", "not_configured", err.message);
    throw classifyYouTubeFailure({ network: networkCode(err), mutation: false });
  }
  const b = r.body;
  if (r.res.ok && b?.access_token) {
    return {
      ...tokens,
      accessToken: b.access_token,
      refreshToken: b.refresh_token ?? tokens.refreshToken,
      accessTokenExpiresAt: new Date(now.getTime() + (b.expires_in ?? 3600) * 1000).toISOString(),
      scopes: b.scope ? b.scope.split(/\s+/).filter(Boolean) : tokens.scopes,
    };
  }
  if (b?.error === "invalid_grant") {
    const why = "Google ended PostHub’s access to this channel (access was removed, the password changed, or the Google app is in Testing mode, where sign-ins last 7 days). Reconnect it.";
    throw new PublishError("permanent", "token_rejected", why, { accountProblem: why });
  }
  if (b?.error === "invalid_client" || b?.error === "unauthorized_client") {
    throw new PublishError("permanent", "not_configured", "Google rejected this server’s client id or secret (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).");
  }
  throw new PublishError("retryable", `token_${r.res.status}`, "Google couldn’t renew access just now. Trying again.");
}

export type YouTubeChannel = { id: string; title: string; handle: string | null; avatarUrl: string | null; longUploads: string | null };

/** The channel this sign-in is for. */
export async function fetchMyChannel(cfg: GoogleConfig, f: typeof fetch, accessToken: string): Promise<YouTubeChannel | null> {
  const u = new URL(`${cfg.apiBase.replace(/\/+$/, "")}/youtube/v3/channels`);
  u.searchParams.set("part", "id,snippet,status");
  u.searchParams.set("mine", "true");
  let res: Response;
  try {
    res = await f(u, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000), redirect: "error" });
  } catch (err) {
    throw classifyYouTubeFailure({ network: networkCode(err), mutation: false });
  }
  if (!res.ok) throw classifyYouTubeFailure({ status: res.status, error: await readError(res), mutation: false });
  const body = (await res.json().catch(() => null)) as {
    items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string; thumbnails?: Record<string, { url?: string }> }; status?: { longUploadsStatus?: string } }>;
  } | null;
  const c = body?.items?.[0];
  if (!c) return null;
  const custom = c.snippet?.customUrl?.trim();
  return {
    id: c.id,
    title: c.snippet?.title || "YouTube channel",
    handle: custom ? (custom.startsWith("@") ? custom : `@${custom}`) : null,
    avatarUrl: c.snippet?.thumbnails?.default?.url ?? c.snippet?.thumbnails?.medium?.url ?? null,
    longUploads: c.status?.longUploadsStatus ?? null,
  };
}
