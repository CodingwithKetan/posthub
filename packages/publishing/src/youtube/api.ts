/**
 * Minimal YouTube Data API v3 + Google OAuth client. Access tokens go in the Authorization header
 * and never into logs or messages. Every call is counted against the project's daily quota.
 */
import { YOUTUBE_COST, youtubeQuotaResetsAt } from "@posthub/core";
import { scrubString } from "@posthub/log";
import { PublishError, type AdapterContext, type GoogleConfig } from "../adapter";

export type GoogleApiError = { code?: number; message?: string; status?: string; errors?: Array<{ reason?: string; domain?: string; message?: string }> };

const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL"]);

export function networkCode(err: unknown): string {
  const e = err as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "TIMEOUT";
  return e?.cause?.code ?? e?.code ?? e?.cause?.name ?? "UNKNOWN";
}

const CONTENT_REASONS = new Set([
  "invalidTitle",
  "invalidDescription",
  "invalidTags",
  "invalidCategoryId",
  "invalidVideoMetadata",
  "invalidPublishAt",
  "invalidFilename",
  "defaultLanguageNotSet",
  "invalidRecordingDetails",
  "invalidVideoGameRating",
  "mediaBodyRequired",
  "invalidMetadata",
  "nameTooLong",
]);

/**
 * Sort a failed call.
 *  - Google answered with an error: the call didn't take effect. Quota, rate limits and Google's
 *    own trouble retry; a dead sign-in, missing permission or refused metadata are permanent.
 *  - No connection: nothing was sent, retry.
 *  - Anything else on a call that creates something: it may have happened, a person checks.
 */
export function classifyYouTubeFailure(f: { status?: number; error?: GoogleApiError | null; network?: string; mutation: boolean; now?: Date }): PublishError {
  if (f.network) {
    if (NOT_SENT.has(f.network)) return new PublishError("retryable", "network_unreachable", "Couldn’t connect to YouTube. Nothing was sent; trying again.");
    if (!f.mutation) return new PublishError("retryable", "no_response", "YouTube didn’t answer in time. Trying again.");
    return new PublishError("ambiguous", "no_response", "YouTube didn’t answer in time, so we can’t tell whether it went through. Check the channel, then tell us what happened.");
  }
  const status = f.status ?? 0;
  const e = f.error;
  if (!e) {
    if (!f.mutation || status === 429 || status === 503) return new PublishError("retryable", `http_${status}`, `YouTube answered with an unexpected response (${status}). Trying again.`);
    if (status >= 500 || (status >= 200 && status < 300)) return new PublishError("ambiguous", "unreadable_answer", `YouTube’s answer couldn’t be read (${status}), so we can’t tell whether it went through. Check the channel.`);
    return new PublishError("permanent", `http_${status}`, `YouTube answered with an unexpected response (${status}).`);
  }
  const reason = e.errors?.[0]?.reason ?? e.status ?? "";
  const text = scrubString((e.errors?.[0]?.message || e.message || "").trim()).replace(/[.\s]+$/, "");
  const said = text ? ` YouTube said: “${text}”.` : "";

  if (status === 401 || reason === "authError" || reason === "expired") {
    const why = `YouTube no longer accepts PostHub’s access to this channel (it was removed, or the Google account’s password changed).${said} Reconnect it.`;
    return new PublishError("permanent", "token_rejected", why, { accountProblem: why });
  }
  if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
    const now = f.now ?? new Date();
    const wait = youtubeQuotaResetsAt(now).getTime() - now.getTime() + 5 * 60_000;
    return new PublishError("retryable", "quota_exceeded", "The Google project’s YouTube quota for today is used up. It goes out when the quota resets (midnight Pacific Time).", { retryAfterMs: wait, countsAsAttempt: false });
  }
  if (reason === "uploadLimitExceeded") {
    return new PublishError("retryable", "upload_limit", "This channel has reached YouTube’s daily upload limit. Trying again in an hour.", { retryAfterMs: 60 * 60_000, countsAsAttempt: false });
  }
  if (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || reason === "uploadRateLimitExceeded" || status === 429) {
    return new PublishError("retryable", "rate_limited", "YouTube asked us to slow down. Trying again in a few minutes.", { retryAfterMs: 5 * 60_000 });
  }
  if (reason === "youtubeSignupRequired" || reason === "channelNotFound") {
    const why = "This Google account has no YouTube channel. Create one at youtube.com, then reconnect.";
    return new PublishError("permanent", "no_channel", why, { accountProblem: why });
  }
  if (reason === "insufficientPermissions" || reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT") {
    const why = `PostHub is missing a permission on YouTube.${said} Reconnect and allow everything it asks for.`;
    return new PublishError("permanent", "no_rights", why, { accountProblem: why });
  }
  if (CONTENT_REASONS.has(reason)) return new PublishError("permanent", "content_refused", `YouTube refused the video’s details.${said}`);
  if (reason === "forbidden") return new PublishError("permanent", "forbidden", `YouTube didn’t allow this.${said}`);
  if (reason === "backendError" || status >= 500) return new PublishError("retryable", "youtube_error", `YouTube had a temporary problem.${said} Trying again.`);
  return new PublishError("permanent", reason ? `youtube_${reason}` : `http_${status}`, `YouTube refused the request.${said}`);
}

/** Read Google's error body, if there is one. */
export async function readError(res: Response): Promise<GoogleApiError | null> {
  const body = (await res.json().catch(() => null)) as { error?: GoogleApiError } | null;
  return body && typeof body === "object" && body.error && typeof body.error === "object" ? body.error : null;
}

export function googleConfig(ctx: AdapterContext): GoogleConfig {
  if (!ctx.google?.clientId || !ctx.google.clientSecret) throw new PublishError("permanent", "not_configured", "YouTube isn’t set up on this server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).");
  return ctx.google;
}

export type YtRequest = {
  method: "GET" | "POST" | "PUT";
  /** Path after the base, e.g. "/youtube/v3/videos" or "/upload/youtube/v3/thumbnails/set". */
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  body?: RequestInit["body"];
  headers?: Record<string, string>;
  /** Units this call costs (1 for reads). */
  cost: number;
  timeoutMs?: number;
  /** False for reads and calls that create nothing visible. Defaults to true for POST/PUT. */
  mutation?: boolean;
};

/** One API call with an access token. Returns the parsed JSON (or null for an empty body). */
export async function ytCall<T>(ctx: AdapterContext, accessToken: string, r: YtRequest): Promise<T> {
  const cfg = googleConfig(ctx);
  const url = new URL(`${cfg.apiBase.replace(/\/+$/, "")}${r.path}`);
  for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { authorization: `Bearer ${accessToken}`, ...r.headers };
  let body = r.body;
  if (r.json !== undefined) {
    body = JSON.stringify(r.json);
    headers["content-type"] = "application/json; charset=UTF-8";
  }
  const mutation = r.mutation ?? r.method !== "GET";
  await ctx.quota?.spend(r.cost).catch(() => undefined);
  let res: Response;
  try {
    res = await ctx.fetch(url, { method: r.method, headers, body, signal: AbortSignal.timeout(r.timeoutMs ?? 60_000), redirect: "error" });
  } catch (err) {
    throw classifyYouTubeFailure({ network: networkCode(err), mutation });
  }
  if (res.ok) {
    const text = await res.text().catch(() => "");
    if (!text) return null as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw classifyYouTubeFailure({ status: res.status, error: null, mutation });
    }
  }
  throw classifyYouTubeFailure({ status: res.status, error: await readError(res), mutation });
}

export const YT_COST = YOUTUBE_COST;
