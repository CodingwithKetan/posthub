/**
 * WhatsApp Cloud API client (Meta Graph API, phone-number and WhatsApp Business Account nodes).
 * The token is a System User token from the business's own Meta app, so no appsecret_proof (it
 * may belong to a different app than PostHub's Facebook login). The token goes in the
 * Authorization header and never into logs or messages.
 */
import { scrubString } from "@posthub/log";
import type { WhatsAppTemplateDef } from "@posthub/core";
import { PublishError, type AdapterContext, type WhatsAppConfig } from "../adapter";

export const WHATSAPP_DEFAULT_BASE = "https://graph.facebook.com";

export type WaError = { message?: string; type?: string; code?: number; error_subcode?: number; error_data?: { details?: string }; error_user_msg?: string };
export type WaResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: WaError | null; network?: string };

const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL"]);

function networkCode(err: unknown): string {
  const e = err as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "TIMEOUT";
  return e?.cause?.code ?? e?.code ?? e?.cause?.name ?? "UNKNOWN";
}
export const networkNotSent = (code: string) => NOT_SENT.has(code) || code.startsWith("ERR_TLS") || code.startsWith("CERT_");

export function waConfig(ctx: AdapterContext): WhatsAppConfig {
  return ctx.whatsapp?.config ?? { apiBase: WHATSAPP_DEFAULT_BASE, version: "v25.0" };
}

/** One call. Never throws: network failures come back as { network }. */
export async function waCall<T>(ctx: AdapterContext, token: string, method: "GET" | "POST", path: string, opts: { query?: Record<string, string>; json?: unknown; form?: FormData; timeoutMs?: number } = {}): Promise<WaResult<T>> {
  const cfg = waConfig(ctx);
  const url = new URL(`${cfg.apiBase.replace(/\/+$/, "")}/${cfg.version}/${path.replace(/^\/+/, "")}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  let body: RequestInit["body"];
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) body = opts.form;
  let res: Response;
  try {
    res = await ctx.fetch(url, { method, headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });
  } catch (err) {
    return { ok: false, status: 0, error: null, network: networkCode(err) };
  }
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  if (res.ok && parsed && typeof parsed === "object" && !("error" in parsed)) return { ok: true, status: res.status, data: parsed as T };
  const error = parsed && typeof parsed === "object" && "error" in parsed ? ((parsed as { error: WaError }).error ?? null) : null;
  return { ok: false, status: res.status, error };
}

const said = (e: WaError | null) => {
  const text = scrubString((e?.error_data?.details || e?.error_user_msg || e?.message || "").trim()).replace(/^\(#\d+\)\s*/, "").replace(/[.\s]+$/, "");
  return text ? ` WhatsApp said: “${text}”.` : "";
};

/** Errors about one recipient: recorded against that contact, and sending carries on. */
export const RECIPIENT_CODES = new Set([131026, 131049, 131050, 131021, 131047, 131051, 470]);
/** Waits that apply to the whole number: pause the job and continue later. */
const THROTTLE_CODES = new Set([4, 80007, 130429, 131056, 131048]);
/** Meta's temporary problems. */
const TEMPORARY_CODES = new Set([1, 2, 131000, 131016]);
/** The account or token is broken: flag it for a reconnect. */
const ACCOUNT_CODES = new Set([0, 190, 10, 200, 3, 368, 131031, 131042, 131045, 133010, 131005]);

export function recipientMessage(code: number, e: WaError | null): string {
  switch (code) {
    case 131026:
      return "Couldn’t be delivered (not on WhatsApp, an old app version, or hasn’t accepted WhatsApp’s terms).";
    case 131049:
      return "Meta held it back to keep the number from getting too many marketing messages. Try again another day.";
    case 131050:
      return "This person turned off marketing messages from you in WhatsApp. They’re marked as opted out.";
    case 131021:
      return "That’s your own business number.";
    case 131047:
      return "WhatsApp only accepts a template here; the message wasn’t sent.";
    default:
      return `Not sent.${said(e)}`;
  }
}

/**
 * Classify a failed send for the whole job (recipient-level codes are handled by the caller).
 * WhatsApp answering with an error means nothing went out; no answer at all means it might have.
 */
export function classifyWhatsAppFailure(r: { status: number; error: WaError | null; network?: string }, what = "WhatsApp"): PublishError {
  if (r.network) {
    if (networkNotSent(r.network)) return new PublishError("retryable", "network_unreachable", `Couldn’t connect to ${what}. Nothing was sent; trying again.`);
    return new PublishError("retryable", "no_response", `${what} didn’t answer in time. Trying again.`);
  }
  const e = r.error;
  const code = e?.code ?? 0;
  if (!e) {
    if (r.status >= 500 || r.status === 0) return new PublishError("retryable", `http_${r.status}`, `${what} had a temporary problem (${r.status}). Trying again.`);
    if (r.status === 401) {
      const reason = "WhatsApp refused the access token. Paste a new System User token.";
      return new PublishError("permanent", "token_rejected", reason, { accountProblem: reason });
    }
    return new PublishError("permanent", `http_${r.status}`, `${what} answered with an unexpected response (${r.status}).`);
  }
  if (THROTTLE_CODES.has(code)) {
    const wait = code === 131048 ? 60 * 60_000 : code === 131056 ? 5 * 60_000 : 60_000;
    const why = code === 131048 ? "Meta has limited this number because too many people blocked or reported its messages." : "WhatsApp asked us to slow down.";
    return new PublishError("retryable", code === 131048 ? "spam_limited" : "rate_limited", `${why} The rest go out in about ${Math.round(wait / 60_000)} min.${said(e)}`, { retryAfterMs: wait, countsAsAttempt: false });
  }
  if (TEMPORARY_CODES.has(code) || r.status >= 500) return new PublishError("retryable", "whatsapp_error", `WhatsApp had a temporary problem on its side.${said(e)} Trying again.`);
  if (ACCOUNT_CODES.has(code)) {
    const reason =
      code === 190 || code === 0
        ? "WhatsApp no longer accepts the access token (it expired or was revoked). Paste a new System User token."
        : code === 131042
          ? "WhatsApp refused to send because of a payment problem on the WhatsApp Business Account. Fix the payment method in Business Settings."
          : code === 133010
            ? "This phone number isn’t registered with the WhatsApp Cloud API."
            : code === 131031 || code === 368
              ? `Meta has restricted this WhatsApp Business Account.${said(e)}`
              : `The token is missing a permission (whatsapp_business_messaging and whatsapp_business_management are needed).${said(e)}`;
    return new PublishError("permanent", code === 190 || code === 0 ? "token_rejected" : `whatsapp_${code}`, reason, { accountProblem: reason });
  }
  if (code === 132001) return new PublishError("permanent", "template_missing", `WhatsApp has no approved template with this name and language.${said(e)} Refresh the number’s templates.`);
  if (code === 132015 || code === 132016) return new PublishError("permanent", "template_paused", `Meta ${code === 132015 ? "paused" : "disabled"} this template because of low quality.${said(e)} Pick another template.`);
  if (code === 132000 || code === 132012 || code === 132005 || code === 132007 || code === 135000) {
    return new PublishError("permanent", "template_refused", `WhatsApp refused the template’s values.${said(e)}`);
  }
  if (code === 131053) return new PublishError("permanent", "media_refused", `WhatsApp refused the image or video.${said(e)}`);
  if (code === 131008 || code === 131009 || code === 100) return new PublishError("permanent", "request_refused", `WhatsApp refused the request.${said(e)}`);
  return new PublishError("permanent", `whatsapp_${code}`, `WhatsApp refused the request.${said(e)}`);
}

// ---------- templates ----------

type GraphButton = { type?: string; text?: string; url?: string; phone_number?: string; example?: string[] };
type GraphComponent = {
  type?: string;
  format?: string;
  text?: string;
  buttons?: GraphButton[];
  example?: { header_text?: string[]; body_text?: string[][]; header_text_named_params?: Array<{ param_name: string; example: string }>; body_text_named_params?: Array<{ param_name: string; example: string }> };
};
export type GraphTemplate = {
  id?: string;
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  parameter_format?: string;
  components?: GraphComponent[];
  rejected_reason?: string;
  quality_score?: { score?: string } | string;
};

/** Meta's template JSON → what PostHub keeps. */
export function parseTemplate(t: GraphTemplate): WhatsAppTemplateDef {
  const comps = t.components ?? [];
  const find = (type: string) => comps.find((c) => (c.type ?? "").toUpperCase() === type);
  const header = find("HEADER");
  const body = find("BODY");
  const footer = find("FOOTER");
  const buttons = find("BUTTONS")?.buttons ?? [];
  const examples: Record<string, string> = {};
  const named = (t.parameter_format ?? "").toUpperCase() === "NAMED";
  if (header?.example?.header_text) header.example.header_text.forEach((v, i) => (examples[`header:${i + 1}`] = v));
  for (const p of header?.example?.header_text_named_params ?? []) examples[`header:${p.param_name}`] = p.example;
  (body?.example?.body_text?.[0] ?? []).forEach((v, i) => (examples[`body:${i + 1}`] = v));
  for (const p of body?.example?.body_text_named_params ?? []) examples[`body:${p.param_name}`] = p.example;
  buttons.forEach((b, i) => {
    if (b.example?.[0]) examples[`button:${i}`] = b.example[0];
  });
  const known = new Set(["HEADER", "BODY", "FOOTER", "BUTTONS"]);
  return {
    id: String(t.id ?? ""),
    name: String(t.name ?? ""),
    language: String(t.language ?? ""),
    status: String(t.status ?? "").toUpperCase(),
    category: String(t.category ?? "").toUpperCase(),
    parameterFormat: named ? "named" : "positional",
    header: header ? { format: (header.format ?? "TEXT").toUpperCase() as NonNullable<WhatsAppTemplateDef["header"]>["format"], ...(header.text ? { text: header.text } : {}) } : null,
    body: body?.text ?? "",
    footer: footer?.text ?? "",
    buttons: buttons.map((b) => ({ type: (b.type ?? "").toUpperCase(), text: b.text ?? "", ...(b.url ? { url: b.url } : {}), ...(b.phone_number ? { phone: b.phone_number } : {}) })),
    unsupported: comps.map((c) => (c.type ?? "").toUpperCase()).filter((c) => c && !known.has(c)),
    examples,
    rejectedReason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null,
    qualityScore: typeof t.quality_score === "string" ? t.quality_score : (t.quality_score?.score ?? null),
  };
}

const TEMPLATE_FIELDS = "id,name,language,status,category,components,parameter_format,quality_score,rejected_reason";

/** Every template of the WhatsApp Business Account (all statuses, so people see why one is missing). */
export async function fetchTemplates(ctx: AdapterContext, token: string, wabaId: string): Promise<WhatsAppTemplateDef[]> {
  const out: WhatsAppTemplateDef[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await waCall<{ data?: GraphTemplate[]; paging?: { cursors?: { after?: string }; next?: string } }>(ctx, token, "GET", `${wabaId}/message_templates`, {
      query: { fields: TEMPLATE_FIELDS, limit: "100", ...(after ? { after } : {}) },
    });
    if (!r.ok) throw classifyWhatsAppFailure(r);
    for (const t of r.data.data ?? []) out.push(parseTemplate(t));
    after = r.data.paging?.next ? r.data.paging.cursors?.after : undefined;
    if (!after) break;
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.language.localeCompare(b.language));
}

export type PhoneNumberInfo = {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  code_verification_status?: string;
  status?: string;
  name_status?: string;
};

export async function fetchPhoneNumber(ctx: AdapterContext, token: string, phoneNumberId: string): Promise<WaResult<PhoneNumberInfo>> {
  return waCall<PhoneNumberInfo>(ctx, token, "GET", phoneNumberId, { query: { fields: "id,display_phone_number,verified_name,quality_rating,code_verification_status,status,name_status" } });
}
