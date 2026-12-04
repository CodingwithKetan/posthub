/**
 * WhatsApp message templates, as PostHub uses them. Messages to contacts go out only as templates
 * that Meta has approved (created in WhatsApp Manager, synced into PostHub). A post doesn't write
 * the message: it fills the template's variables from the post's fields, a fixed text, or the
 * contact's name. Everything here is pure, so previews, checks and the adapter agree.
 */

export type WhatsAppHeaderFormat = "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";

/** A template as synced from Meta, trimmed to what PostHub needs. */
export type WhatsAppTemplateDef = {
  id: string;
  name: string;
  /** Meta's language code, e.g. en_US, hi. */
  language: string;
  /** APPROVED, PENDING, REJECTED, PAUSED, DISABLED… */
  status: string;
  /** MARKETING, UTILITY, AUTHENTICATION. */
  category: string;
  parameterFormat: "positional" | "named";
  header: { format: WhatsAppHeaderFormat; text?: string } | null;
  body: string;
  footer: string;
  buttons: Array<{ type: string; text: string; url?: string; phone?: string }>;
  /** Parts PostHub can't fill (carousel, limited-time offer…). Such templates can't be used. */
  unsupported: string[];
  /** Example values Meta was given when the template was submitted, by slot id ("body:1"). */
  examples?: Record<string, string>;
  rejectedReason?: string | null;
  qualityScore?: string | null;
};

export type WhatsAppSlot = {
  component: "header" | "body" | "button";
  /** "1", "2"… for positional templates, the name for named ones; the button's index for URL buttons. */
  key: string;
  label: string;
  example?: string;
};

export const slotId = (s: { component: string; key: string }) => `${s.component}:${s.key}`;

const VAR_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const varsIn = (text: string) => [...new Set([...text.matchAll(VAR_RE)].map((m) => m[1]!))];

/** The variables a template has, in the order a person fills them in. */
export function templateSlots(def: WhatsAppTemplateDef): WhatsAppSlot[] {
  const out: WhatsAppSlot[] = [];
  const ex = def.examples ?? {};
  if (def.header?.format === "TEXT" && def.header.text) {
    for (const key of varsIn(def.header.text)) out.push({ component: "header", key, label: `Header {{${key}}}`, example: ex[`header:${key}`] });
  }
  for (const key of varsIn(def.body)) out.push({ component: "body", key, label: `{{${key}}}`, example: ex[`body:${key}`] });
  def.buttons.forEach((b, i) => {
    if (b.type === "URL" && b.url && varsIn(b.url).length) {
      out.push({ component: "button", key: String(i), label: `Link of “${b.text}”`, example: ex[`button:${i}`] });
    }
  });
  return out;
}

const SENDABLE_BUTTONS = new Set(["URL", "QUICK_REPLY", "PHONE_NUMBER"]);

/** Why a template can't be sent by PostHub, or null when it can. */
export function templateProblem(def: WhatsAppTemplateDef): string | null {
  if (def.status !== "APPROVED") {
    const why: Record<string, string> = {
      PENDING: "is still waiting for Meta’s review",
      REJECTED: "was rejected by Meta",
      PAUSED: "is paused by Meta because of low quality",
      DISABLED: "is disabled by Meta",
      IN_APPEAL: "is in appeal",
      LIMIT_EXCEEDED: "is over Meta’s template limit",
      PENDING_DELETION: "is being deleted",
      DELETED: "was deleted",
      ARCHIVED: "is archived",
    };
    return `Template “${def.name}” ${why[def.status] ?? `isn’t approved (${def.status})`}.`;
  }
  if (def.category === "AUTHENTICATION") return `Template “${def.name}” is a one-time-password template; those can’t carry a post.`;
  if (def.header && def.header.format !== "TEXT" && def.header.format !== "IMAGE" && def.header.format !== "VIDEO") {
    return `Template “${def.name}” has a ${def.header.format.toLowerCase()} header, which PostHub can’t fill yet. Use one with a text, image or video header.`;
  }
  const odd = def.buttons.find((b) => !SENDABLE_BUTTONS.has(b.type));
  if (odd) return `Template “${def.name}” has a ${odd.type.toLowerCase().replace(/_/g, " ")} button, which PostHub can’t fill yet.`;
  if (def.unsupported.length) return `Template “${def.name}” has a ${def.unsupported[0]!.toLowerCase().replace(/_/g, " ")}, which PostHub can’t fill yet.`;
  return null;
}

/**
 * WhatsApp refuses variable values with line breaks, tabs or more than four spaces in a row.
 * They're replaced with single spaces (the check says so).
 */
export function cleanParam(s: string): { value: string; changed: boolean } {
  const value = s.replace(/[ ]*[\r\n\t][\s]*/g, " ").replace(/ {5,}/g, " ").trim();
  return { value, changed: value !== s.trim() };
}

/** Puts values into {{1}} / {{name}} placeholders. Unknown ones stay as written. */
export function fillTemplateText(text: string, values: Record<string, string>): string {
  return text.replace(VAR_RE, (m, key: string) => (key in values ? values[key]! : m));
}

/** Post fields a variable can take its value from, with labels for the mapping UI. */
export const WHATSAPP_FIELD_SOURCES: ReadonlyArray<{ pointer: string; label: string }> = [
  { pointer: "/text/title", label: "Title" },
  { pointer: "/text/shortSummary", label: "Short summary" },
  { pointer: "/platformOverrides/whatsapp/caption", label: "WhatsApp message" },
  { pointer: "/text/callToAction", label: "Call to action" },
  { pointer: "/core/canonicalUrl", label: "Link" },
  { pointer: "/text/subtitle", label: "Subtitle" },
  { pointer: "/seo/metaDescription", label: "Meta description" },
  { pointer: "/text/body", label: "Body" },
];

// ITU country calling codes are prefix-free: these are the 1- and 2-digit ones; all others have 3.
const CC1 = new Set(["1", "7"]);
const CC2 = new Set(["20", "27", "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47", "48", "49", "51", "52", "53", "54", "55", "56", "57", "58", "60", "61", "62", "63", "64", "65", "66", "81", "82", "84", "86", "90", "91", "92", "93", "94", "95", "98"]);

/** "+15550000002" → "+1 555 000 0002", "+919820000001" → "+91 98200 00001". For display only. */
export function formatPhone(e164: string): string {
  const d = e164.replace(/^\+/, "");
  if (!/^\d{6,15}$/.test(d)) return e164;
  const ccLen = CC1.has(d.slice(0, 1)) ? 1 : CC2.has(d.slice(0, 2)) ? 2 : 3;
  const cc = d.slice(0, ccLen);
  const n = d.slice(ccLen);
  let groups: string[];
  if (cc === "1" && n.length === 10) groups = [n.slice(0, 3), n.slice(3, 6), n.slice(6)];
  else if (cc === "91" && n.length === 10) groups = [n.slice(0, 5), n.slice(5)];
  else {
    groups = [];
    let rest = n;
    while (rest.length > 4) {
      groups.push(rest.slice(0, 3));
      rest = rest.slice(3);
    }
    if (rest) groups.push(rest);
  }
  return `+${cc} ${groups.join(" ")}`;
}

/** Contacts are stored E.164: +, country code, number, no spaces. Returns null when it isn't a phone number. */
export function normalizePhone(input: string): string | null {
  const s = input.trim().replace(/^00/, "+").replace(/[\s().\-–]/g, "");
  if (!/^\+[1-9]\d{6,14}$/.test(s)) return null;
  return s;
}
