/**
 * Minimal LinkedIn REST client (Marketing API, versioned /rest endpoints). Every call carries
 * LinkedIn-Version and X-Restli-Protocol-Version: 2.0.0. The access token goes in the
 * Authorization header and never into logs or messages; upload URLs get it only when they are
 * LinkedIn's own hosts.
 */
import { scrubString } from "@posthub/log";
import { PublishError, type AdapterContext, type LinkedInConfig } from "../adapter";
import { networkCode } from "../youtube/api";

/** LinkedIn's error body: {"status":422,"code":"…","serviceErrorCode":…,"message":"…"}. */
export type LinkedInApiError = { status?: number; code?: string; serviceErrorCode?: number; message?: string };

const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL"]);

const DUPLICATE = /duplicate/i;
const DUPLICATE_OF = /(urn:li:(?:share|ugcPost|activity):\d+)/;

/**
 * Sort a failed call.
 *  - LinkedIn answered with an error: the call didn't take effect. Rate limits and LinkedIn's own
 *    trouble retry; a dead sign-in, missing rights or a refused post are permanent.
 *  - No connection: nothing was sent, retry.
 *  - Anything else on the call that creates the post: it may have happened, a person checks.
 * `mutation` is true only for creating the post itself: uploads create nothing anyone can see.
 */
export function classifyLinkedInFailure(f: { status?: number; error?: LinkedInApiError | null; network?: string; mutation: boolean; retryAfterSec?: number | null }): PublishError {
  if (f.network) {
    if (NOT_SENT.has(f.network)) return new PublishError("retryable", "network_unreachable", "Couldn’t connect to LinkedIn. Nothing was sent; trying again.");
    if (!f.mutation) return new PublishError("retryable", "no_response", "LinkedIn didn’t answer in time. Trying again.");
    return new PublishError("ambiguous", "no_response", "LinkedIn didn’t answer in time, so we can’t tell whether the post went up. Check the profile or Page, then tell us what happened.");
  }
  const status = f.status ?? 0;
  const e = f.error;
  const text = scrubString((e?.message ?? "").trim()).replace(/[.\s]+$/, "");
  const said = text ? ` LinkedIn said: “${text}”.` : "";

  if (status === 401) {
    const why = `LinkedIn no longer accepts PostHub’s access (it expired after 60 days, was removed, or the password changed).${said} Reconnect it.`;
    return new PublishError("permanent", "token_rejected", why, { accountProblem: why });
  }
  if (status === 403) {
    const why = `LinkedIn didn’t allow this.${said} For a Company Page you must be a Super admin or Content admin, and the LinkedIn app needs the Community Management API. Reconnect after fixing it.`;
    return new PublishError("permanent", "no_rights", why, { accountProblem: why });
  }
  if (status === 429) {
    const wait = f.retryAfterSec && f.retryAfterSec > 0 ? f.retryAfterSec * 1000 : 60 * 60_000;
    return new PublishError("retryable", "rate_limited", "LinkedIn’s limit on calls was reached (it counts per person and per app, per day). Trying again later.", { retryAfterMs: wait, countsAsAttempt: false });
  }
  if ((status === 400 || status === 409 || status === 422) && DUPLICATE.test(text)) {
    const urn = DUPLICATE_OF.exec(text)?.[1];
    return new PublishError("permanent", "duplicate", `LinkedIn refused it as a duplicate of a post already there${urn ? ` (https://www.linkedin.com/feed/update/${urn}/)` : ""}. Change the text to post it again.`);
  }
  if (status === 409) return new PublishError("retryable", "conflict", `LinkedIn had a conflict.${said} Trying again.`);
  if (status === 400 || status === 422) return new PublishError("permanent", "content_refused", `LinkedIn refused the post.${said}`);
  if (status === 404) return new PublishError("permanent", "not_found", `LinkedIn couldn’t find what was asked for.${said}`);
  if (status >= 500 || status === 0) {
    if (f.mutation) return new PublishError("ambiguous", `http_${status}`, `LinkedIn had a problem (${status}) while posting, so we can’t tell whether it went up.${said} Check the profile or Page.`);
    return new PublishError("retryable", "linkedin_error", `LinkedIn had a temporary problem.${said} Trying again.`);
  }
  if (status >= 200 && status < 300) {
    if (f.mutation) return new PublishError("ambiguous", "unreadable_answer", "LinkedIn’s answer couldn’t be read, so we can’t tell whether the post went up. Check the profile or Page.");
    return new PublishError("retryable", "unreadable_answer", "LinkedIn’s answer couldn’t be read. Trying again.");
  }
  return new PublishError("permanent", `http_${status}`, `LinkedIn refused the request (${status}).${said}`);
}

export async function readLinkedInError(res: Response): Promise<LinkedInApiError | null> {
  const body = (await res.json().catch(() => null)) as LinkedInApiError | null;
  return body && typeof body === "object" ? body : null;
}

export function linkedinConfig(ctx: AdapterContext): LinkedInConfig {
  if (!ctx.linkedin?.clientId || !ctx.linkedin.clientSecret) throw new PublishError("permanent", "not_configured", "LinkedIn isn’t set up on this server (LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET).");
  return ctx.linkedin;
}

export const restHeaders = (cfg: LinkedInConfig, accessToken: string): Record<string, string> => ({
  authorization: `Bearer ${accessToken}`,
  "linkedin-version": cfg.version,
  "x-restli-protocol-version": "2.0.0",
});

/** A URN inside a URL path or a Rest.li List(): every reserved character percent-encoded. */
export const encUrn = (urn: string) => encodeURIComponent(urn);

export type LiRequest = {
  method: "GET" | "POST";
  /** Path and query after the API base, already encoded (Rest.li syntax like ids=List(…) is kept). */
  path: string;
  json?: unknown;
  timeoutMs?: number;
  /** True only for the call that creates the post. */
  mutation?: boolean;
};

export type LiAnswer<T> = { status: number; headers: Headers; body: T };

/** One REST call. Returns the parsed JSON (null for an empty body) and the response headers. */
export async function liCall<T>(cfg: LinkedInConfig, f: typeof fetch, accessToken: string, r: LiRequest): Promise<LiAnswer<T>> {
  const url = `${cfg.apiBase.replace(/\/+$/, "")}${r.path}`;
  const headers = restHeaders(cfg, accessToken);
  if (r.json !== undefined) headers["content-type"] = "application/json";
  const mutation = r.mutation ?? false;
  let res: Response;
  try {
    res = await f(url, { method: r.method, headers, body: r.json === undefined ? undefined : JSON.stringify(r.json), signal: AbortSignal.timeout(r.timeoutMs ?? 30_000), redirect: "error" });
  } catch (err) {
    throw classifyLinkedInFailure({ network: networkCode(err), mutation });
  }
  if (res.ok) {
    const text = await res.text().catch(() => "");
    if (!text) return { status: res.status, headers: res.headers, body: null as T };
    try {
      return { status: res.status, headers: res.headers, body: JSON.parse(text) as T };
    } catch {
      throw classifyLinkedInFailure({ status: res.status, mutation });
    }
  }
  const retryAfter = Number(res.headers.get("retry-after"));
  throw classifyLinkedInFailure({ status: res.status, error: await readLinkedInError(res), mutation, retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : null });
}

/**
 * Upload URLs come from LinkedIn's answers. The access token goes with them only when they point
 * at LinkedIn (its own hosts, or the configured API/sign-in hosts for the test double).
 */
export function trustedUploadHost(cfg: LinkedInConfig, uploadUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(uploadUrl);
  } catch {
    return false;
  }
  if (u.protocol === "https:" && (u.hostname === "linkedin.com" || u.hostname.endsWith(".linkedin.com"))) return true;
  return [cfg.apiBase, cfg.tokenBase].some((b) => {
    try {
      return new URL(b).origin === u.origin;
    } catch {
      return false;
    }
  });
}

/** PUT bytes to an upload URL LinkedIn gave. Returns the ETag (video parts need it). Nothing here is visible yet. */
export async function liUpload(cfg: LinkedInConfig, f: typeof fetch, accessToken: string, uploadUrl: string, body: Blob, timeoutMs: number): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(uploadUrl);
  } catch {
    throw new PublishError("retryable", "bad_upload_url", "LinkedIn gave an upload address that couldn’t be read. Trying again.");
  }
  if (u.protocol !== "https:" && !trustedUploadHost(cfg, uploadUrl)) throw new PublishError("permanent", "bad_upload_url", "LinkedIn gave an upload address that isn’t https. Nothing was sent.");
  const headers: Record<string, string> = { "content-type": "application/octet-stream" };
  if (trustedUploadHost(cfg, uploadUrl)) headers.authorization = `Bearer ${accessToken}`;
  let res: Response;
  try {
    res = await f(u, { method: "PUT", headers, body, signal: AbortSignal.timeout(timeoutMs), redirect: "error", duplex: "half" } as RequestInit);
  } catch (err) {
    throw classifyLinkedInFailure({ network: networkCode(err), mutation: false });
  }
  if (!res.ok) throw classifyLinkedInFailure({ status: res.status, error: await readLinkedInError(res), mutation: false });
  await res.arrayBuffer().catch(() => undefined);
  return res.headers.get("etag");
}
