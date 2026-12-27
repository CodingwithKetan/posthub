/**
 * Minimal Meta Graph API client, shared by the Facebook and Instagram adapters and the connect
 * flow. Access tokens go in the request body (POST) or query (GET), never in logs or messages;
 * every message that leaves here is scrubbed. With an app secret configured, each call carries
 * appsecret_proof, so a leaked token alone can't be used from elsewhere against this app.
 */
import { createHmac } from "node:crypto";
import { scrubString } from "@posthub/log";
import { PublishError, type MetaConfig } from "../adapter";

export type GraphError = {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  is_transient?: boolean;
  error_user_title?: string;
  error_user_msg?: string;
};

/** Errors raised before the request can have reached Meta: safe to retry. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL"]);
const isTlsBeforeSend = (code: string) => code.startsWith("ERR_TLS") || code.startsWith("CERT_") || code === "DEPTH_ZERO_SELF_SIGNED_CERT" || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE";

function networkCode(err: unknown): string {
  const e = err as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "TIMEOUT";
  return e?.cause?.code ?? e?.code ?? e?.cause?.name ?? "UNKNOWN";
}

/** Minutes Meta says to wait, from its usage headers (the largest one given). */
export function regainAccessMs(headers: Headers | null | undefined): number | null {
  if (!headers) return null;
  let best = 0;
  for (const name of ["x-business-use-case-usage", "x-page-usage", "x-app-usage"]) {
    const raw = headers.get(name);
    if (!raw) continue;
    try {
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") {
          for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
            if (k === "estimated_time_to_regain_access" && typeof x === "number") best = Math.max(best, x);
            else walk(x);
          }
        }
      };
      walk(JSON.parse(raw));
    } catch {
      // A header we can't read: fall back to the default wait.
    }
  }
  return best > 0 ? best * 60_000 : null;
}

/** Instagram error subcodes that mean "the media itself is the problem". */
const IG_MEDIA_REFUSED = new Set([2207004, 2207005, 2207006, 2207009, 2207010, 2207026, 2207023, 2207028, 2207053, 36000, 36001, 36003, 36004]);
/** Instagram couldn't download the file: our public link (or tunnel) may be down for a moment. */
const IG_FETCH_FAILED = new Set([2207003, 2207020, 2207052]);

/**
 * Classify a failed call.
 *  - Meta answered with a JSON error: the call did not take effect. Rate limits and Meta's own
 *    temporary errors retry; a dead token, missing permission or refused content are permanent.
 *  - No connection could be made: nothing was sent, retry.
 *  - Anything else (timeout, dropped connection, an error page instead of JSON) on a call that
 *    creates something: it may have happened, so a person checks. Reads just retry.
 */
export function classifyGraphFailure(f: { status?: number; error?: GraphError | null; network?: string; headers?: Headers | null; mutation: boolean; platform: "Facebook" | "Instagram" }): PublishError {
  const P = f.platform;
  if (f.network) {
    if (NOT_SENT.has(f.network) || isTlsBeforeSend(f.network)) return new PublishError("retryable", "network_unreachable", `Couldn’t connect to ${P}. Nothing was sent; trying again.`);
    if (!f.mutation) return new PublishError("retryable", "no_response", `${P} didn’t answer in time. Trying again.`);
    return new PublishError("ambiguous", "no_response", `${P} didn’t answer in time, so we can’t tell whether the post went out. Check the account, then tell us what happened.`);
  }
  const status = f.status ?? 0;
  const e = f.error;
  if (!e) {
    if (!f.mutation) return new PublishError("retryable", `http_${status}`, `${P} answered with an unexpected response (${status}). Trying again.`);
    if (status >= 500 || (status >= 200 && status < 300)) {
      return new PublishError("ambiguous", "unreadable_answer", `${P}’s answer couldn’t be read (${status}), so we can’t tell whether the post went out. Check the account.`);
    }
    return new PublishError("permanent", `http_${status}`, `${P} answered with an unexpected response (${status}).`);
  }
  const code = e.code ?? 0;
  const sub = e.error_subcode ?? 0;
  const text = scrubString((e.error_user_msg || e.message || "").trim()).replace(/^\(#\d+\)\s*/, "");
  const said = text ? ` ${P} said: “${text}”.` : "";

  if (code === 190 || code === 102) {
    const reason = `${P} no longer accepts PostHub’s access to this account (it expired, the password changed, or access was removed).${said} Reconnect it.`;
    return new PublishError("permanent", "token_rejected", reason, { accountProblem: reason });
  }
  if (code === 9 && sub === 2207042) {
    return new PublishError("retryable", "publish_limit", "This Instagram account has reached Instagram’s daily limit for posts made through apps. It goes out when the limit frees up.", {
      retryAfterMs: 60 * 60_000,
      countsAsAttempt: false,
    });
  }
  if ([4, 17, 32, 613, 80001, 80002, 80005].includes(code) || code === 9) {
    const wait = regainAccessMs(f.headers) ?? 15 * 60_000;
    return new PublishError("retryable", "rate_limited", `${P} asked us to slow down. Trying again in about ${Math.ceil(wait / 60_000)} min.`, { retryAfterMs: wait });
  }
  if (code === 9007 || sub === 2207027) {
    return new PublishError("retryable", "not_ready", `${P} is still processing the media.`, { retryAfterMs: 30_000, countsAsAttempt: false });
  }
  // Insights a Story or post doesn't have yet (fewer than 5 viewers): not a missing permission.
  if (code === 10 && /not enough viewers/i.test(e.message ?? "")) return new PublishError("permanent", "too_few_viewers", `${P} shares these numbers once at least 5 people have seen it.`);
  if (code === 10 || (code >= 200 && code <= 299)) {
    const reason = `PostHub is missing a permission it needs on ${P}.${said} Reconnect and allow everything it asks for.`;
    return new PublishError("permanent", "no_rights", reason, { accountProblem: reason });
  }
  if (code === 368) return new PublishError("permanent", "blocked", `${P} blocked this post as possibly against its rules.${said}`);
  if (code === 506) return new PublishError("permanent", "duplicate", `${P} refused it as a duplicate of a recent post.${said}`);
  if (IG_FETCH_FAILED.has(sub)) {
    return new PublishError("retryable", "media_unreachable", `${P} couldn’t download the media from PostHub’s public link.${said} Trying again; if it keeps failing, check the tunnel or MEDIA_PUBLIC_BASE_URL.`);
  }
  if (IG_MEDIA_REFUSED.has(sub) || code === 352 || code === 324 || code === 1363026) return new PublishError("permanent", "media_refused", `${P} refused the photo or video.${said}`);
  if (e.is_transient || code === 1 || code === 2 || status >= 500) return new PublishError("retryable", "meta_error", `${P} had a temporary problem on its side.${said} Trying again.`);
  if (code === 100 && sub === 33) return new PublishError("permanent", "not_found", `${P} can’t find it: it was deleted, or PostHub can no longer see it.${said}`);
  if (code === 100) return new PublishError("permanent", "content_refused", `${P} refused the post.${said}`);
  return new PublishError("permanent", `meta_${code}${sub ? `_${sub}` : ""}`, `${P} refused the request.${said}`);
}

export type GraphCall = {
  cfg: MetaConfig;
  method: "GET" | "POST";
  /** Path after the version, e.g. "123/feed". */
  path: string;
  token: string;
  params?: Record<string, string | number | boolean | undefined | null>;
  /** Multipart upload (photos, videos). The token and params are added to it. */
  form?: FormData;
  /** Upload videos to the video host. */
  video?: boolean;
  timeoutMs: number;
  fetch: typeof fetch;
  platform: "Facebook" | "Instagram";
  /** False for reads: a timeout then just retries. Defaults to true for POST. */
  mutation?: boolean;
};

export const appSecretProof = (token: string, secret: string) => createHmac("sha256", secret).update(token).digest("hex");

export async function graphCall<T>(c: GraphCall): Promise<T> {
  const base = (c.video ? c.cfg.videoBase : c.cfg.graphBase).replace(/\/+$/, "");
  const url = new URL(`${base}/${c.cfg.version}/${c.path.replace(/^\/+/, "")}`);
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(c.params ?? {})) if (v !== undefined && v !== null) params[k] = String(v);
  params.access_token = c.token;
  if (c.cfg.appSecret) params.appsecret_proof = appSecretProof(c.token, c.cfg.appSecret);
  const mutation = c.mutation ?? c.method === "POST";

  let init: RequestInit;
  if (c.method === "GET") {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    init = { method: "GET" };
  } else if (c.form) {
    for (const [k, v] of Object.entries(params)) c.form.set(k, v);
    init = { method: "POST", body: c.form };
  } else {
    init = { method: "POST", body: new URLSearchParams(params), headers: { "content-type": "application/x-www-form-urlencoded" } };
  }

  let res: Response;
  try {
    res = await c.fetch(url, { ...init, signal: AbortSignal.timeout(c.timeoutMs), redirect: "error" });
  } catch (err) {
    throw classifyGraphFailure({ network: networkCode(err), mutation, platform: c.platform });
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch (err) {
    if ((err as { name?: string })?.name === "TimeoutError") throw classifyGraphFailure({ network: "TIMEOUT", mutation, platform: c.platform });
    body = null;
  }
  const error = body && typeof body === "object" && "error" in body ? ((body as { error: GraphError }).error ?? null) : null;
  if (res.ok && body && !error) return body as T;
  throw classifyGraphFailure({ status: res.status, error, headers: res.headers, mutation, platform: c.platform });
}
