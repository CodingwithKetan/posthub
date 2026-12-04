#!/usr/bin/env node
// A fake WhatsApp Cloud API (Graph) for smoke tests and demos. Nothing reaches Meta. It answers
// the calls PostHub makes (phone number, the account's numbers, message templates, media upload,
// template messages) and remembers what was "sent". It can also send signed status webhooks back,
// like Meta does, so delivered/read counts and opt-outs can be tried end to end.
//
//   node scripts/fake-whatsapp.mjs                # listens on 127.0.0.1:11900
//   PORT=12200 HOST=0.0.0.0 node scripts/fake-whatsapp.mjs
//
// Point PostHub at it with WHATSAPP_API_BASE=http://localhost:11900 (from docker compose:
// http://host.docker.internal:11900). Any token works, except one containing "BADTOKEN" (190).
// Phone number IDs: 123456789012345 and 223456789012345 belong to every WABA (except a WABA ID
// containing "999", which owns none). Other digits are a number of some other account; "100" is
// unknown (error 100).
//
// Webhooks: set WEBHOOK_URL (e.g. http://localhost:3100/webhooks/whatsapp) and APP_SECRET (the
// same 32 hex characters as PostHub's WHATSAPP_APP_SECRET). After each accepted message it posts
// "sent", "delivered" and "read" (unless the number says otherwise, below).
//
// The recipient's last four digits pick what happens:
//   …0026   400, code 131026: not on WhatsApp (recorded per recipient, sending carries on)
//   …0050   400, code 131050: they stopped marketing messages (also opts them out)
//   …0429   the first try answers 130429 (throughput), then works
//   …0404   accepted, then a "failed" webhook with 131026
//   …0001   accepted, then "sent" and "delivered" only (never read)
//   anything else: accepted, sent, delivered, read
//
// GET  /sent      what was sent, newest last
// POST /stop      body {"from":"+15550000001","phoneNumberId":"123"}: they reply STOP (webhook)
// POST /reset     forget everything
import crypto from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.PORT ?? 11900);
const HOST = process.env.HOST ?? "127.0.0.1";
const WEBHOOK_URL = process.env.WEBHOOK_URL ?? "";
const APP_SECRET = process.env.APP_SECRET ?? "";

const NUMBERS = ["123456789012345", "223456789012345"];
let sent = [];
let media = [];
const tries = new Map(); // phone → attempts
let seq = 1;

const TEMPLATES = [
  {
    id: "9000000001",
    name: "new_article",
    language: "en_US",
    status: "APPROVED",
    category: "MARKETING",
    parameter_format: "POSITIONAL",
    components: [
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["https://example.com/h.jpg"] } },
      { type: "BODY", text: "Hi {{1}}, there’s something new: {{2}}\n\n{{3}}", example: { body_text: [["Asha", "Chai at dawn", "Five quiet minutes before the city wakes up."]] } },
      { type: "FOOTER", text: "Reply STOP to stop these messages" },
      { type: "BUTTONS", buttons: [{ type: "URL", text: "Read it", url: "https://example.com/{{1}}", example: ["https://example.com/chai-at-dawn"] }, { type: "QUICK_REPLY", text: "Stop" }] },
    ],
    quality_score: { score: "GREEN" },
  },
  {
    id: "9000000002",
    name: "weekly_digest",
    language: "en",
    status: "APPROVED",
    category: "MARKETING",
    parameter_format: "NAMED",
    components: [
      { type: "HEADER", format: "TEXT", text: "This week: {{headline}}", example: { header_text_named_params: [{ param_name: "headline", example: "Chai at dawn" }] } },
      { type: "BODY", text: "Hello {{first_name}}, {{summary}}", example: { body_text_named_params: [{ param_name: "first_name", example: "Asha" }, { param_name: "summary", example: "Here is what we wrote." }] } },
    ],
  },
  { id: "9000000003", name: "spring_sale", language: "en_US", status: "PAUSED", category: "MARKETING", components: [{ type: "BODY", text: "Sale!" }] },
  { id: "9000000004", name: "otp_code", language: "en_US", status: "APPROVED", category: "AUTHENTICATION", components: [{ type: "BODY", text: "{{1}} is your code." }, { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy code" }] }] },
  { id: "9000000005", name: "old_promo", language: "en_US", status: "REJECTED", category: "MARKETING", rejected_reason: "PROMOTIONAL", components: [{ type: "BODY", text: "Buy now" }] },
];

const err = (status, code, message, extra = {}) => [status, { error: { message, type: "OAuthException", code, fbtrace_id: "FAKE" + seq++, ...extra } }];

function sign(body) {
  return "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(body).digest("hex");
}

async function webhook(phoneNumberId, value) {
  if (!WEBHOOK_URL) return;
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550001234", phone_number_id: phoneNumberId }, ...value } }] }],
  });
  try {
    const r = await fetch(WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json", ...(APP_SECRET ? { "x-hub-signature-256": sign(body) } : {}) }, body });
    console.log(`${new Date().toISOString()} webhook → ${r.status}`);
  } catch (e) {
    console.log(`${new Date().toISOString()} webhook failed: ${e.message}`);
  }
}

function statusLater(phoneNumberId, wamid, to, steps) {
  steps.forEach((step, i) =>
    setTimeout(() => {
      const ts = String(Math.floor(Date.now() / 1000));
      const s = typeof step === "string" ? { id: wamid, status: step, timestamp: ts, recipient_id: to } : { id: wamid, timestamp: ts, recipient_id: to, ...step };
      void webhook(phoneNumberId, { statuses: [s] });
    }, 400 * (i + 1)),
  );
}

async function handle(method, parts, q, body, token) {
  if (token.includes("BADTOKEN")) return err(401, 190, "Error validating access token: The session is invalid.");

  // GET /{phone-number-id}
  if (method === "GET" && parts.length === 1) {
    const id = parts[0];
    if (!/^\d+$/.test(id) || id === "100") return err(400, 100, `Unsupported get request. Object with ID '${id}' does not exist.`);
    return [200, { id, display_phone_number: "+1 555-000-1234", verified_name: "Chai Corner", quality_rating: "GREEN", code_verification_status: "VERIFIED", status: "CONNECTED", name_status: "APPROVED" }];
  }
  // GET /{waba-id}/phone_numbers
  if (method === "GET" && parts[1] === "phone_numbers") {
    if (parts[0].includes("999")) return [200, { data: [] }];
    return [200, { data: NUMBERS.map((id) => ({ id })) }];
  }
  // GET /{waba-id}/message_templates
  if (method === "GET" && parts[1] === "message_templates") return [200, { data: TEMPLATES, paging: { cursors: { before: "a", after: "b" } } }];

  // POST /{phone-number-id}/media
  if (method === "POST" && parts[1] === "media") {
    const id = String(4000000000 + seq++);
    media.push({ id, type: body.type ?? null, size: body.file?.size ?? 0 });
    return [200, { id }];
  }

  // POST /{phone-number-id}/messages
  if (method === "POST" && parts[1] === "messages") {
    const phoneNumberId = parts[0];
    if (body.type !== "template") return err(400, 131047, "Re-engagement message", { error_data: { details: "More than 24 hours have passed since the recipient last replied." } });
    const t = TEMPLATES.find((x) => x.name === body.template?.name && x.language === body.template?.language?.code);
    if (!t) return err(404, 132001, "Template name does not exist in the translation", { error_data: { details: `template name (${body.template?.name}) does not exist in ${body.template?.language?.code}` } });
    if (t.status === "PAUSED") return err(400, 132015, "Template is paused");
    const to = String(body.to ?? "");
    const n = (tries.get(to) ?? 0) + 1;
    tries.set(to, n);
    const tail = to.slice(-4);
    if (tail === "0026") return err(400, 131026, "Message undeliverable");
    if (tail === "0050") return err(400, 131050, "Unable to deliver the message. This recipient has chosen to stop receiving marketing messages on WhatsApp from your business.");
    if (tail === "0429" && n === 1) return err(429, 130429, "Rate limit hit");
    const wamid = `wamid.FAKE${Date.now().toString(36)}${seq++}`;
    sent.push({ to, phoneNumberId, wamid, template: t.name, language: t.language, components: body.template.components ?? [], callback: body.biz_opaque_callback_data ?? null, at: new Date().toISOString() });
    if (tail === "0404") statusLater(phoneNumberId, wamid, to, ["sent", { status: "failed", errors: [{ code: 131026, title: "Message undeliverable" }] }]);
    else if (tail === "0001") statusLater(phoneNumberId, wamid, to, ["sent", "delivered"]);
    else statusLater(phoneNumberId, wamid, to, ["sent", "delivered", "read"]);
    return [200, { messaging_product: "whatsapp", contacts: [{ input: to, wa_id: to }], messages: [{ id: wamid, message_status: "accepted" }] }];
  }
  return err(400, 100, "Unknown path");
}

async function readBody(req, raw) {
  const type = req.headers["content-type"] ?? "";
  if (type.includes("multipart/form-data")) {
    const form = await new Request("http://x/", { method: "POST", headers: { "content-type": type }, body: raw }).formData();
    const out = {};
    for (const [k, v] of form.entries()) out[k] = typeof v === "string" ? v : { name: v.name, size: v.size, type: v.type };
    return out;
  }
  return raw.length ? JSON.parse(raw.toString("utf8")) : {};
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "GET" && url.pathname === "/sent") return send(200, sent);
  if (req.method === "GET" && url.pathname === "/media") return send(200, media);
  if (req.method === "POST" && url.pathname === "/reset") {
    sent = [];
    media = [];
    tries.clear();
    return send(200, { ok: true });
  }
  if (req.method === "POST" && url.pathname === "/stop") {
    const b = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    const from = String(b.from ?? "").replace(/^\+/, "");
    await webhook(String(b.phoneNumberId ?? "123456789012345"), {
      contacts: [{ profile: { name: "Fake" }, wa_id: from }],
      messages: [{ from, id: `wamid.IN${seq++}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: b.text ?? "STOP" } }],
    });
    return send(200, { ok: true });
  }

  const m = /^\/v\d+\.\d+\/(.+)$/.exec(url.pathname);
  if (!m) return send(404, { error: { message: "Unknown version", code: 2500 } });
  const auth = req.headers.authorization ?? "";
  if (!auth.startsWith("Bearer ")) return send(400, { error: { message: "An active access token must be used", code: 2500 } });
  let body;
  try {
    body = await readBody(req, raw);
  } catch {
    return send(400, { error: { message: "Bad body", code: 100 } });
  }
  const parts = m[1].split("/").filter(Boolean);
  const [code, out] = await handle(req.method, parts, url.searchParams, body, auth.slice(7));
  console.log(`${new Date().toISOString()} ${req.method} /${m[1]}${body.to ? ` to ${body.to}` : ""} → ${code}`);
  send(code, out);
});

server.listen(PORT, HOST, () => console.log(`fake WhatsApp Cloud API on http://${HOST}:${PORT}${WEBHOOK_URL ? `, webhooks to ${WEBHOOK_URL}` : ""}`));
