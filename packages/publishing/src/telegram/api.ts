/**
 * Minimal Telegram Bot API client. The token sits in the URL path (that's how the Bot API works),
 * so URLs are never logged or put in error messages, and every message that leaves here is scrubbed.
 */
import { scrubString } from "@posthub/log";
import { PublishError } from "../adapter";

export const TELEGRAM_DEFAULT_BASE = "https://api.telegram.org";

type TgFailure = { ok: false; error_code?: number; description?: string; parameters?: { retry_after?: number; migrate_to_chat_id?: number } };
type TgResponse<T> = { ok: true; result: T } | TgFailure;

/** Errors raised before the request can have reached Telegram: safe to retry. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL"]);

function networkCode(err: unknown): string {
  const e = err as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "TIMEOUT";
  return e?.cause?.code ?? e?.code ?? e?.cause?.name ?? "UNKNOWN";
}

const isTlsBeforeSend = (code: string) => code.startsWith("ERR_TLS") || code.startsWith("CERT_") || code === "DEPTH_ZERO_SELF_SIGNED_CERT" || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE";

/**
 * Classify a failed call.
 *  - Telegram answered with an error (JSON, ok:false): it did not post. 429 and its own 5xx retry;
 *    a rejected token, a removed bot or a refused message are permanent.
 *  - No connection could be made: nothing was sent, retry.
 *  - Anything else (timeout, connection dropped, a gateway page instead of JSON): we can't know
 *    whether Telegram posted it, so a person checks. Never retried automatically.
 */
export function classifyTelegramFailure(f: { status?: number; body?: TgFailure | null; network?: string }): PublishError {
  if (f.network) {
    if (NOT_SENT.has(f.network) || isTlsBeforeSend(f.network)) {
      return new PublishError("retryable", "network_unreachable", "Couldn’t connect to Telegram. Nothing was sent; trying again.");
    }
    return new PublishError("ambiguous", "no_response", "Telegram didn’t answer in time, so we can’t tell whether the post went out. Check the channel, then tell us what happened.");
  }
  const status = f.status ?? 0;
  const body = f.body;
  if (!body) {
    if (status >= 500) return new PublishError("ambiguous", "gateway_error", `Telegram's servers answered with an error page (${status}), so we can’t tell whether the post went out. Check the channel.`);
    if (status >= 200 && status < 300) return new PublishError("ambiguous", "unreadable_answer", "Telegram accepted the request but its answer couldn’t be read, so we can’t confirm the post. Check the channel.");
    return new PublishError("permanent", `http_${status}`, `Telegram answered with an unexpected response (${status}).`);
  }
  const code = body.error_code ?? status;
  const desc = scrubString(body.description ?? "").replace(/^(Bad Request|Forbidden|Unauthorized|Not Found|Conflict):\s*/i, "");
  const said = desc ? ` Telegram said: “${desc}”.` : "";
  if (code === 429) {
    const s = Math.max(1, body.parameters?.retry_after ?? 30);
    return new PublishError("retryable", "rate_limited", `Telegram asked us to slow down for ${s} s. Trying again then.`, { retryAfterMs: s * 1000 + 250 });
  }
  if (code === 401 || code === 404) {
    const reason = "Telegram no longer accepts this bot token. Get the current token from @BotFather and reconnect.";
    return new PublishError("permanent", "token_rejected", reason, { accountProblem: reason });
  }
  if (code === 403) {
    const reason = `The bot can’t post here any more.${said} Add it back as an admin with “Post messages”, then reconnect.`;
    return new PublishError("permanent", "bot_removed", reason, { accountProblem: reason });
  }
  if (body.parameters?.migrate_to_chat_id) {
    const reason = "This group was upgraded to a supergroup and has a new ID. Reconnect it.";
    return new PublishError("permanent", "chat_migrated", reason, { accountProblem: reason });
  }
  if (code === 400 && /chat not found|not enough rights|need administrator rights|have no rights/i.test(desc)) {
    const reason = `The bot can’t post to this chat.${said} Check it’s still an admin with “Post messages”, then reconnect.`;
    return new PublishError("permanent", "no_rights", reason, { accountProblem: reason });
  }
  if (code >= 500) return new PublishError("retryable", "telegram_error", `Telegram had an error on its side.${said} Nothing was posted; trying again.`);
  if (/too big|file is too|wrong file|failed to get HTTP URL content|wrong type of the web page content/i.test(desc)) {
    return new PublishError("permanent", "media_refused", `Telegram refused the photo or video.${said}`);
  }
  if (/can't parse entities|message is too long|caption is too long|text must be non-empty/i.test(desc)) {
    return new PublishError("permanent", "content_refused", `Telegram refused the text.${said}`);
  }
  return new PublishError("permanent", `telegram_${code}`, `Telegram refused the post.${said}`);
}

export type TelegramCall = {
  base: string;
  token: string;
  method: string;
  /** JSON body, or multipart for uploads. */
  body?: Record<string, unknown> | FormData;
  timeoutMs: number;
  fetch: typeof fetch;
};

export async function telegramCall<T>(c: TelegramCall): Promise<T> {
  const url = `${c.base.replace(/\/+$/, "")}/bot${c.token}/${c.method}`;
  let res: Response;
  try {
    res = await c.fetch(url, {
      method: "POST",
      ...(c.body instanceof FormData ? { body: c.body } : { body: JSON.stringify(c.body ?? {}), headers: { "content-type": "application/json" } }),
      signal: AbortSignal.timeout(c.timeoutMs),
      redirect: "error",
    });
  } catch (err) {
    throw classifyTelegramFailure({ network: networkCode(err) });
  }
  let body: TgResponse<T> | null = null;
  try {
    body = (await res.json()) as TgResponse<T>;
  } catch (err) {
    // The body was cut off mid-way: Telegram may have acted on it.
    if ((err as { name?: string })?.name === "TimeoutError") throw classifyTelegramFailure({ network: "TIMEOUT" });
    body = null;
  }
  if (body && body.ok === true) return body.result;
  throw classifyTelegramFailure({ status: res.status, body: body && body.ok === false ? body : null });
}
