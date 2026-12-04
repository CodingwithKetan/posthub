/**
 * WhatsApp: approved template messages from a business number (Cloud API) to opted-in contacts.
 *
 * One publish job is one post to one number, sent to every reachable contact of the post's lists.
 * Each recipient gets a record before the request (unique per job and contact), so:
 *   - a retry, a worker restart or a slice hand-back carries on with the people not yet sent to;
 *   - a request that got no answer is marked "unconfirmed" and never sent again;
 *   - errors about one person (not on WhatsApp, turned off marketing) are recorded and sending goes on;
 *   - errors about the template, the token or the account stop the job.
 * Channels and Status have no official API and are not offered.
 */
import { checkPost, cleanParam, renderPost, type WhatsAppConnectInput, type WhatsAppTemplateDef } from "@posthub/core";
import { renderOptions } from "../facebook/adapter";
import { mediaBlob, readyMedia } from "../media-ready";
import { PublishError, type AdapterAccount, type AdapterContext, type ConnectedAccount, type JobProgress, type PlatformAdapter, type PublishResult, type ValidateOptions, type WhatsAppStore } from "../adapter";
import { RECIPIENT_CODES, classifyWhatsAppFailure, fetchPhoneNumber, fetchTemplates, recipientMessage, waCall } from "./api";

export type WhatsAppTokens = { accessToken: string; wabaId: string };

type Param = { key: string; value: string; contact: boolean; fallback: string };
export type WhatsAppPayload = {
  phoneNumberId: string;
  template: { name: string; language: string; named: boolean };
  header: { kind: "text"; params: Param[] } | { kind: "image" | "video"; storageKey: string; mimeType: string; fileName: string } | null;
  body: Param[];
  buttons: Array<{ index: number; value: string }>;
  listIds: string[];
  /** The message as a contact without a name gets it, for logs and the post page. */
  preview: string;
};

/** How long one attempt sends before handing the worker back (and carrying on right after). */
export const SEND_SLICE_MS = 4 * 60_000;
const PAGE = 100;
/** Uploaded media ids last 30 days; reuse one for up to 25. */
const MEDIA_ID_MAX_AGE_MS = 25 * 86_400_000;

export const templatesOf = (account: Pick<AdapterAccount, "platformMeta">): WhatsAppTemplateDef[] =>
  Array.isArray(account.platformMeta.templates) ? (account.platformMeta.templates as WhatsAppTemplateDef[]) : [];

/** The post's template on this number, null when the number doesn't have it. */
export function templateFor(pkg: unknown, account: Pick<AdapterAccount, "platformMeta">): WhatsAppTemplateDef | null | undefined {
  const t = (pkg as { platformOverrides?: { whatsapp?: { template?: { name?: string; language?: string } } } })?.platformOverrides?.whatsapp?.template;
  if (!t?.name) return undefined;
  return templatesOf(account).find((d) => d.name === t.name && d.language === t.language) ?? null;
}

const waOptions = (pkg: unknown, account: AdapterAccount, opts: ValidateOptions) => ({ ...renderOptions(account, opts), whatsappTemplate: templateFor(pkg, account) });

function store(ctx: AdapterContext): WhatsAppStore {
  if (!ctx.whatsapp?.store) throw new PublishError("permanent", "not_configured", "WhatsApp sending isn’t set up in this worker (no contact store).");
  return ctx.whatsapp.store;
}

function param(p: Param, named: boolean, contactName: string) {
  const text = p.contact ? cleanParam(contactName).value || p.fallback : p.value;
  return named ? { type: "text", parameter_name: p.key, text } : { type: "text", text };
}

/** The template's components for one contact. */
export function components(payload: WhatsAppPayload, contactName: string, mediaId: string | null): unknown[] {
  const named = payload.template.named;
  const out: unknown[] = [];
  const h = payload.header;
  if (h?.kind === "text" && h.params.length) out.push({ type: "header", parameters: h.params.map((p) => param(p, named, contactName)) });
  if ((h?.kind === "image" || h?.kind === "video") && mediaId) out.push({ type: "header", parameters: [{ type: h.kind, [h.kind]: { id: mediaId } }] });
  if (payload.body.length) out.push({ type: "body", parameters: payload.body.map((p) => param(p, named, contactName)) });
  for (const b of payload.buttons) out.push({ type: "button", sub_type: "url", index: String(b.index), parameters: [{ type: "text", text: b.value }] });
  return out;
}

async function uploadHeaderMedia(payload: WhatsAppPayload, tokens: WhatsAppTokens, ctx: AdapterContext, progress: JobProgress): Promise<string | null> {
  const h = payload.header;
  if (h?.kind !== "image" && h?.kind !== "video") return null;
  const saved = progress.state.media as { id?: string; at?: number; key?: string } | undefined;
  if (saved?.id && saved.key === h.storageKey && Date.now() - (saved.at ?? 0) < MEDIA_ID_MAX_AGE_MS) return saved.id;
  const form = new FormData();
  form.set("messaging_product", "whatsapp");
  form.set("type", h.mimeType);
  form.set("file", await mediaBlob(ctx, h.storageKey, h.mimeType), h.fileName);
  // Uploading twice is harmless (nobody sees an unused upload), so any failure here just retries or fails.
  const r = await waCall<{ id?: string }>(ctx, tokens.accessToken, "POST", `${payload.phoneNumberId}/media`, { form, timeoutMs: 120_000 });
  if (!r.ok) throw classifyWhatsAppFailure(r);
  if (!r.data.id) throw new PublishError("retryable", "media_upload", "WhatsApp didn’t return an id for the uploaded media. Trying again.");
  await progress.save({ media: { id: r.data.id, at: Date.now(), key: h.storageKey } });
  return r.data.id;
}

type SendResponse = { contacts?: Array<{ input?: string; wa_id?: string }>; messages?: Array<{ id?: string; message_status?: string }> };

export const whatsappAdapter: PlatformAdapter<WhatsAppPayload, WhatsAppTokens> = {
  platform: "whatsapp",

  getLimits: () => ({ minIntervalMs: 5_000, publishTimeoutMs: SEND_SLICE_MS + 5 * 60_000 }),

  validate(pkg, account, opts) {
    return checkPost(pkg, "whatsapp", waOptions(pkg, account, opts) as never).findings;
  },

  transform(pkg, account, opts) {
    const def = templateFor(pkg, account);
    if (!def) throw new PublishError("permanent", "template_missing", "This number doesn’t have the post’s template. Refresh its templates, or pick another.");
    const post = renderPost(pkg, "whatsapp", waOptions(pkg, account, opts) as never);
    const wa = post.whatsapp!;
    const toParam = (p: (typeof wa.params)[number]): Param => ({ key: p.key, value: p.value, contact: p.source === "contact", fallback: p.fallback ?? "" });
    let header: WhatsAppPayload["header"] = null;
    if (def.header?.format === "TEXT") header = { kind: "text", params: wa.params.filter((p) => p.component === "header").map(toParam) };
    if (def.header?.format === "IMAGE" || def.header?.format === "VIDEO") {
      const item = readyMedia({ ...post, media: post.media.filter((m) => m.id === wa.headerMediaId) }, opts.assets, "WhatsApp")[0];
      if (!item) throw new PublishError("permanent", "media_missing", `Template “${def.name}” needs ${def.header.format === "IMAGE" ? "an image" : "a video"}, and the post has none.`);
      header = { kind: def.header.format === "IMAGE" ? "image" : "video", storageKey: item.storageKey, mimeType: item.mimeType, fileName: item.fileName };
    }
    return {
      phoneNumberId: account.externalId,
      template: { name: def.name, language: def.language, named: def.parameterFormat === "named" },
      header,
      body: wa.params.filter((p) => p.component === "body").map(toParam),
      buttons: wa.params.filter((p) => p.component === "button").map((p) => ({ index: Number(p.key), value: p.value })),
      listIds: wa.listIds,
      preview: [wa.headerText, wa.body, wa.footer].filter(Boolean).join("\n\n"),
    };
  },

  async publish(payload, account, tokens, idempotencyKey, ctx, progress): Promise<PublishResult> {
    const job = progress.job;
    if (!job) throw new PublishError("permanent", "internal", "WhatsApp sending needs the job’s id.");
    const db = store(ctx);
    // Anyone left "sending" by a worker that stopped mid-request: we can't know, so never resend.
    await db.interrupted(job.id);
    const mediaId = await uploadHeaderMedia(payload, tokens, ctx, progress);

    const deadline = Date.now() + SEND_SLICE_MS;
    let after = (progress.state.cursor as string | undefined) ?? null;
    let firstWamid = (progress.state.firstWamid as string | undefined) ?? "";
    let sinceSave = 0;
    const saveCursor = async () => {
      sinceSave = 0;
      await progress.save({ cursor: after, ...(firstWamid ? { firstWamid } : {}) });
    };

    for (;;) {
      const page = await db.recipients(job.workspaceId, payload.listIds, after, PAGE);
      if (!page.length) break;
      for (const c of page) {
        if (Date.now() > deadline) {
          await saveCursor();
          throw new PublishError("retryable", "sending_continuing", "Still sending; carrying on in a moment.", { retryAfterMs: 1_000, countsAsAttempt: false });
        }
        const claimed = await db.claim({ workspaceId: job.workspaceId, jobId: job.id, postId: job.postId, accountId: account.id, contactId: c.id, to: c.phone });
        if (!claimed) {
          after = c.id;
          continue;
        }
        const r = await waCall<SendResponse>(ctx, tokens.accessToken, "POST", `${payload.phoneNumberId}/messages`, {
          json: {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: c.phone.replace(/^\+/, ""),
            type: "template",
            template: { name: payload.template.name, language: { code: payload.template.language }, components: components(payload, c.name, mediaId) },
            biz_opaque_callback_data: `${idempotencyKey}:${c.id}`.slice(0, 512),
          },
        });
        if (r.ok) {
          const wamid = r.data.messages?.[0]?.id ?? "";
          if (!wamid) {
            await db.settle(job.id, c.id, { status: "unconfirmed", message: "WhatsApp answered without a message id." });
          } else {
            await db.settle(job.id, c.id, { status: "accepted", wamid, waId: r.data.contacts?.[0]?.wa_id ?? null });
            firstWamid ||= wamid;
          }
        } else if (r.network) {
          // No answer: it may have gone out. Never resend to this person; pause and carry on later.
          await db.settle(job.id, c.id, { status: "unconfirmed", message: "WhatsApp didn’t answer, so it may or may not have been sent. Not sent again." });
          after = c.id;
          await saveCursor();
          throw classifyWhatsAppFailure(r);
        } else if (r.error?.code !== undefined && RECIPIENT_CODES.has(r.error.code)) {
          await db.settle(job.id, c.id, { status: "failed", code: String(r.error.code), message: recipientMessage(r.error.code, r.error) });
          if (r.error.code === 131050) await db.optOut(c.id);
        } else {
          // WhatsApp answered with an error, so nothing went to this person: free them for the retry.
          await db.release(job.id, c.id);
          await saveCursor();
          throw classifyWhatsAppFailure(r);
        }
        after = c.id;
        if (++sinceSave >= 20) await saveCursor();
      }
    }
    await saveCursor();

    const s = await db.stats(job.id);
    const sent = s.accepted + s.sent + s.delivered + s.read;
    if (s.total === 0) throw new PublishError("permanent", "no_recipients", "Nobody to send to: the post’s lists have no opted-in contacts.");
    if (sent === 0 && s.failed > 0 && s.unconfirmed === 0) {
      throw new PublishError("permanent", "all_failed", `None of the ${s.total} messages could be sent. See the recipients below for why.`);
    }
    const notes: string[] = [];
    if (s.failed) notes.push(`${s.failed} of ${s.total} couldn’t be sent.`);
    if (s.unconfirmed) notes.push(`${s.unconfirmed} couldn’t be confirmed and weren’t sent again.`);
    return { externalId: firstWamid, url: null, extra: { recipients: s.total, sent, failed: s.failed, unconfirmed: s.unconfirmed, template: payload.template.name }, notes };
  },

  async verify(account, tokens, ctx) {
    const r = await fetchPhoneNumber(ctx, tokens.accessToken, account.externalId);
    if (!r.ok) {
      const e = classifyWhatsAppFailure(r);
      if (e.errorClass === "retryable") return { ok: null, reason: e.message };
      return { ok: false, reason: e.accountProblem ?? e.message };
    }
    if (r.data.status && !["CONNECTED", "PENDING"].includes(r.data.status.toUpperCase())) {
      return { ok: false, reason: `WhatsApp says this number is ${r.data.status.toLowerCase().replace(/_/g, " ")}.` };
    }
    // Template statuses change (approved, paused by Meta): keep the synced copy fresh with each check.
    let templates: WhatsAppTemplateDef[] | null = null;
    try {
      templates = await fetchTemplates(ctx, tokens.accessToken, tokens.wabaId);
    } catch {
      templates = null; // the number is fine; templates are read again next time
    }
    return {
      ok: true,
      expiresAt: null,
      meta: { qualityRating: r.data.quality_rating ?? null, displayPhone: r.data.display_phone_number ?? null, ...(templates ? { templates, templatesSyncedAt: new Date().toISOString() } : {}) },
    };
  },

  refreshToken: async () => null,
};

/**
 * Connect a business number: the token must read the number, the number must belong to the
 * WhatsApp Business Account, and the account's templates are synced.
 */
export async function connectWhatsApp(input: WhatsAppConnectInput, ctx: AdapterContext): Promise<ConnectedAccount & { templates: WhatsAppTemplateDef[] }> {
  const phone = await fetchPhoneNumber(ctx, input.accessToken, input.phoneNumberId);
  if (!phone.ok) {
    if (phone.error?.code === 100) throw new PublishError("permanent", "phone_not_found", "WhatsApp doesn’t know that phone number ID, or the token can’t see it. Check the ID in WhatsApp Manager → API setup.");
    throw classifyWhatsAppFailure(phone);
  }
  const numbers = await waCall<{ data?: Array<{ id?: string }> }>(ctx, input.accessToken, "GET", `${input.wabaId}/phone_numbers`, { query: { fields: "id", limit: "100" } });
  if (!numbers.ok) {
    if (numbers.error?.code === 100) throw new PublishError("permanent", "waba_not_found", "WhatsApp doesn’t know that WhatsApp Business Account ID, or the token can’t see it.");
    throw classifyWhatsAppFailure(numbers);
  }
  if (!(numbers.data.data ?? []).some((n) => String(n.id) === input.phoneNumberId)) {
    throw new PublishError("permanent", "waba_mismatch", "That phone number isn’t part of that WhatsApp Business Account. Check both IDs in WhatsApp Manager.");
  }
  const templates = await fetchTemplates(ctx, input.accessToken, input.wabaId);
  const p = phone.data;
  return {
    externalId: input.phoneNumberId,
    displayName: p.verified_name || p.display_phone_number || input.phoneNumberId,
    handle: p.display_phone_number ?? null,
    tokens: { accessToken: input.accessToken, wabaId: input.wabaId } satisfies WhatsAppTokens,
    tokenExpiresAt: null,
    scopes: [],
    platformMeta: { wabaId: input.wabaId, displayPhone: p.display_phone_number ?? null, qualityRating: p.quality_rating ?? null, nameStatus: p.name_status ?? null, templates, templatesSyncedAt: new Date().toISOString() },
    templates,
  };
}

/** Read the number's templates again (statuses change: approved, paused, rejected). */
export async function syncWhatsAppTemplates(tokens: WhatsAppTokens, ctx: AdapterContext): Promise<WhatsAppTemplateDef[]> {
  return fetchTemplates(ctx, tokens.accessToken, tokens.wabaId);
}
