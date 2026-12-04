/**
 * WhatsApp webhooks: delivery receipts for the messages we sent, and opt-outs.
 *   - statuses[]           sent / delivered / read / failed, by wamid (moves our records forward)
 *   - messages[]           a reply of STOP (or a "Stop promotions" button): the contact is opted out
 *   - user_preferences     WhatsApp's own "stop/resume marketing messages" switch
 *   - failed with 131050   the person turned off marketing messages: opted out
 * Meta signs each POST with the app secret (X-Hub-Signature-256) and retries for up to 7 days, so
 * everything here is safe to apply twice and in any order.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const STOP_WORDS = new Set(["stop", "unsubscribe", "stop promotions", "stop all", "opt out", "optout", "cancel"]);

/** GET verification. Returns the challenge to echo, or null to answer 403. */
export function verifyChallenge(query: URLSearchParams, verifyToken: string | undefined): string | null {
  if (!verifyToken) return null;
  if (query.get("hub.mode") !== "subscribe") return null;
  const given = query.get("hub.verify_token") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(verifyToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return query.get("hub.challenge");
}

/** True when the body was signed with the app secret. */
export function verifySignature(rawBody: Buffer, header: string | null | undefined, appSecret: string | undefined): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const want = createHmac("sha256", appSecret).update(rawBody).digest();
  let got: Buffer;
  try {
    got = Buffer.from(header.slice(7), "hex");
  } catch {
    return false;
  }
  return got.length === want.length && timingSafeEqual(got, want);
}

export type WebhookDeps = {
  /** Workspaces with this business number connected. */
  workspacesFor(phoneNumberId: string): Promise<string[]>;
  applyStatus(wamid: string, status: "sent" | "delivered" | "read" | "failed", at: Date, error?: { code: string; message: string }): Promise<{ workspaceId: string; contactId: string; jobId: string } | null>;
  optOutContact(contactId: string): Promise<boolean>;
  optOutByPhone(workspaceIds: string[], phone: string, source: "stop_reply" | "user_preferences"): Promise<number>;
  resumeByPhone(workspaceIds: string[], phone: string): Promise<number>;
};

export type WebhookSummary = { statuses: number; optOuts: number; resumed: number; ignored: number };

type Status = { id?: string; status?: string; timestamp?: string; recipient_id?: string; errors?: Array<{ code?: number; title?: string; message?: string; error_data?: { details?: string } }> };
type Message = { from?: string; type?: string; text?: { body?: string }; button?: { payload?: string; text?: string }; interactive?: { button_reply?: { id?: string; title?: string } } };
type Preference = { wa_id?: string; value?: string; category?: string };
type Change = { field?: string; value?: { metadata?: { phone_number_id?: string }; statuses?: Status[]; messages?: Message[]; user_preferences?: Preference[] } };

const when = (ts?: string) => (ts && /^\d+$/.test(ts) ? new Date(Number(ts) * 1000) : new Date());
const phoneOf = (waId?: string) => (waId && /^\d{7,15}$/.test(waId) ? `+${waId}` : null);

const STATUS_WORDS: Record<string, string> = {
  131026: "Couldn’t be delivered (not on WhatsApp, an old app version, or hasn’t accepted WhatsApp’s terms).",
  131049: "Meta held it back to keep the number from getting too many marketing messages.",
  131050: "This person turned off marketing messages from you. They’re marked as opted out.",
  131047: "More than 24 hours since they last wrote, and it wasn’t a template.",
};

export async function handleWhatsAppWebhook(body: unknown, deps: WebhookDeps): Promise<WebhookSummary> {
  const out: WebhookSummary = { statuses: 0, optOuts: 0, resumed: 0, ignored: 0 };
  const entries = (body as { object?: string; entry?: Array<{ changes?: Change[] }> })?.entry ?? [];
  if ((body as { object?: string })?.object !== "whatsapp_business_account") return out;
  for (const entry of entries) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      const phoneId = v?.metadata?.phone_number_id;
      if (!v || !phoneId) {
        out.ignored++;
        continue;
      }
      let workspaces: string[] | null = null;
      const ws = async () => (workspaces ??= await deps.workspacesFor(phoneId));

      for (const s of v.statuses ?? []) {
        const st = s.status;
        if (!s.id || (st !== "sent" && st !== "delivered" && st !== "read" && st !== "failed")) {
          out.ignored++;
          continue;
        }
        const e = s.errors?.[0];
        const code = e?.code;
        const error = st === "failed" ? { code: String(code ?? "failed"), message: (code && STATUS_WORDS[code]) || (e?.error_data?.details ?? e?.message ?? e?.title ?? "WhatsApp couldn’t deliver it.") } : undefined;
        const hit = await deps.applyStatus(s.id, st, when(s.timestamp), error);
        if (hit) out.statuses++;
        else out.ignored++;
        if (hit && st === "failed" && code === 131050 && (await deps.optOutContact(hit.contactId))) out.optOuts++;
      }

      for (const m of v.messages ?? []) {
        const said = (m.text?.body ?? m.button?.text ?? m.button?.payload ?? m.interactive?.button_reply?.title ?? "").trim().toLowerCase().replace(/[.!]+$/, "");
        const phone = phoneOf(m.from);
        if (phone && STOP_WORDS.has(said)) out.optOuts += await deps.optOutByPhone(await ws(), phone, "stop_reply");
        else out.ignored++;
      }

      for (const p of v.user_preferences ?? []) {
        const phone = phoneOf(p.wa_id);
        if (!phone || (p.category && p.category !== "marketing_messages")) {
          out.ignored++;
          continue;
        }
        if (p.value === "stop") out.optOuts += await deps.optOutByPhone(await ws(), phone, "user_preferences");
        else if (p.value === "resume") out.resumed += await deps.resumeByPhone(await ws(), phone);
        else out.ignored++;
      }
    }
  }
  return out;
}
