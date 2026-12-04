import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { WhatsAppTemplateDef } from "@posthub/core";
import { PublishError, memoryProgress, type AdapterAccount, type AdapterContext, type PublishAsset, type WaRecipient, type WaSettle, type WaStats, type WhatsAppStore } from "./adapter";
import { classifyWhatsAppFailure, parseTemplate } from "./whatsapp/api";
import { connectWhatsApp, components, whatsappAdapter, type WhatsAppPayload, type WhatsAppTokens } from "./whatsapp/adapter";
import { handleWhatsAppWebhook, verifyChallenge, verifySignature, type WebhookDeps } from "./whatsapp/webhook";
import { classifyMediumFailure, connectMedium, mediumAdapter, type MediumPayload } from "./medium/adapter";

const TOKENS: WhatsAppTokens = { accessToken: "EAAG".padEnd(60, "x"), wabaId: "2000" };
const PHONE_ID = "1000";
const LIST = "bbbbbbbbbbbbbbbbbbbbbbbb";
const IMG = "11111111-1111-4111-8111-111111111111";
const ASSET = "aaaaaaaaaaaaaaaaaaaaaaaa";

const DEF: WhatsAppTemplateDef = {
  id: "t1",
  name: "new_post",
  language: "en_US",
  status: "APPROVED",
  category: "MARKETING",
  parameterFormat: "positional",
  header: { format: "IMAGE" },
  body: "Hi {{1}}, {{2}}",
  footer: "Reply STOP to unsubscribe",
  buttons: [{ type: "URL", text: "Read", url: "https://kulhad.example/{{1}}" }],
  unsupported: [],
};

const account = (meta: Record<string, unknown> = { templates: [DEF] }): AdapterAccount => ({
  id: "acc1",
  platform: "whatsapp",
  externalId: PHONE_ID,
  displayName: "Kulhad Café",
  handle: "+91 98200 00001",
  defaultLanguage: null,
  defaultHashtags: [],
  defaultSignature: "",
  platformMeta: meta,
});

const pkg = (wa: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  core: { topic: "Monsoon", language: "en", tone: "", audience: "" },
  text: { title: "Ginger chai is back", subtitle: "", shortSummary: "", body: "Body", callToAction: "" },
  seo: { metaDescription: "", slug: "", primaryKeyword: "", keywords: [] },
  taxonomy: { tags: [], hashtags: [], category: "", topics: [] },
  media: [{ id: IMG, assetId: ASSET, type: "image", mimeType: "image/jpeg", width: 1080, height: 1080, altText: "Chai", decorative: false, order: 0, caption: "", title: "", description: "" }],
  disclosure: { aiGenerated: false, sponsored: false, madeForKids: false },
  platformOverrides: {
    whatsapp: {
      listIds: [LIST],
      template: {
        name: "new_post",
        language: "en_US",
        variables: [
          { component: "body", key: "1", source: { kind: "contact", field: "name", fallback: "there" } },
          { component: "body", key: "2", source: { kind: "field", pointer: "/text/title" } },
          { component: "button", key: "0", source: { kind: "literal", value: "monsoon" } },
        ],
      },
      ...wa,
    },
  },
  localizations: {},
  provenance: {},
});

const ready: Record<string, PublishAsset> = {
  [ASSET]: { id: ASSET, kind: "image", status: "ready", mimeType: "image/jpeg", sizeBytes: 1000, variants: [{ key: "whatsapp.image", status: "ready", storageKey: "v/wa.jpg", mimeType: "image/jpeg", width: 1080, height: 1080, error: null }] },
};
const vopts = { language: "en", altPolicy: "warn" as const, assets: ready };

/** Contacts and per-recipient records in memory, with the same rules as the Mongo store. */
function memoryStore(contacts: WaRecipient[]) {
  const records = new Map<string, { status: string; wamid?: string; code?: string }>();
  const optedOut = new Set<string>();
  const key = (j: string, c: string) => `${j}|${c}`;
  const store: WhatsAppStore = {
    recipients: async (_ws, _lists, after, limit) => contacts.filter((c) => !optedOut.has(c.id) && (!after || c.id > after)).slice(0, limit),
    claim: async (m) => {
      if (records.has(key(m.jobId, m.contactId))) return false;
      records.set(key(m.jobId, m.contactId), { status: "sending" });
      return true;
    },
    settle: async (j, c, r: WaSettle) => {
      const rec = records.get(key(j, c));
      if (rec?.status !== "sending") return;
      if (r.status === "accepted") records.set(key(j, c), { status: "accepted", wamid: r.wamid });
      else if (r.status === "failed") records.set(key(j, c), { status: "failed", code: r.code });
      else records.set(key(j, c), { status: "unconfirmed" });
    },
    release: async (j, c) => {
      if (records.get(key(j, c))?.status === "sending") records.delete(key(j, c));
    },
    interrupted: async (j) => {
      let n = 0;
      for (const [k, v] of records) if (k.startsWith(`${j}|`) && v.status === "sending") (v.status = "unconfirmed"), n++;
      return n;
    },
    stats: async (j) => {
      const s: WaStats = { total: 0, sending: 0, accepted: 0, sent: 0, delivered: 0, read: 0, failed: 0, unconfirmed: 0 };
      for (const [k, v] of records) if (k.startsWith(`${j}|`)) (s[v.status as keyof WaStats]++, s.total++);
      return s;
    },
    optOut: async (c) => {
      optedOut.add(c);
    },
  };
  return { store, records, optedOut };
}

type Call = { method: string; path: string; body: Record<string, unknown> | null; form: FormData | null; auth: string };
type Answer = { status?: number; json: unknown } | "drop" | "refused";

function fakeWhatsApp(route: (c: Call, n: number) => Answer | undefined = () => undefined) {
  const calls: Call[] = [];
  let wamid = 0;
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const c: Call = {
      method: init?.method ?? "GET",
      path: u.pathname.replace(/^\/v\d+\.\d/, ""),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      form: init?.body instanceof FormData ? init.body : null,
      auth: headers.authorization ?? "",
    };
    calls.push(c);
    const a = route(c, calls.filter((x) => x.path === c.path).length);
    if (a === "drop") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
    if (a === "refused") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    if (a) return json(a.json, a.status ?? 200);
    if (c.path === `/${PHONE_ID}/media`) return json({ id: "media-1" });
    if (c.path === `/${PHONE_ID}/messages`) {
      const to = String(c.body?.to);
      return json({ messaging_product: "whatsapp", contacts: [{ input: to, wa_id: to }], messages: [{ id: `wamid.${++wamid}` }] });
    }
    if (c.path === `/${PHONE_ID}`) return json({ id: PHONE_ID, display_phone_number: "+91 98200 00001", verified_name: "Kulhad Café", quality_rating: "GREEN", status: "CONNECTED" });
    if (c.path === `/${TOKENS.wabaId}/phone_numbers`) return json({ data: [{ id: PHONE_ID }] });
    if (c.path === `/${TOKENS.wabaId}/message_templates`) {
      return json({
        data: [
          { id: "t1", name: "new_post", language: "en_US", status: "APPROVED", category: "MARKETING", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Hi {{1}}, {{2}}", example: { body_text: [["Asha", "New menu"]] } }, { type: "FOOTER", text: "Reply STOP to unsubscribe" }, { type: "BUTTONS", buttons: [{ type: "URL", text: "Read", url: "https://kulhad.example/{{1}}", example: ["https://kulhad.example/menu"] }] }] },
        ],
        paging: { cursors: { after: "x" } },
      });
    }
    return json({ error: { code: 100, message: `no route ${c.method} ${c.path}` } }, 400);
  }) as typeof fetch;
  const of = (path: string) => calls.filter((c) => c.path === path);
  return { fetchFn, calls, of };
}

const people = (n: number): WaRecipient[] => Array.from({ length: n }, (_, i) => ({ id: `c${String(i).padStart(3, "0")}`, phone: `+9198200${String(i).padStart(5, "0")}`, name: i % 2 ? "" : `Person ${i}` }));
const JOB = { id: "job1", postId: "post1", workspaceId: "ws1" };

function setup(contacts = people(3), route?: (c: Call, n: number) => Answer | undefined) {
  const fake = fakeWhatsApp(route);
  const mem = memoryStore(contacts);
  const ctx: AdapterContext = { fetch: fake.fetchFn, readMedia: async () => Buffer.from("jpg"), whatsapp: { config: { apiBase: "http://wa.test", version: "v25.0" }, store: mem.store } };
  const payload = whatsappAdapter.transform(pkg(), account(), vopts);
  return { ...fake, ...mem, ctx, payload };
}

describe("WhatsApp: building the template message", () => {
  it("fills header media, body and the URL button; the contact's name per person", () => {
    const { payload } = setup();
    expect(payload.template).toEqual({ name: "new_post", language: "en_US", named: false });
    expect(payload.header).toMatchObject({ kind: "image", storageKey: "v/wa.jpg" });
    expect(components(payload, "Asha", "media-1")).toEqual([
      { type: "header", parameters: [{ type: "image", image: { id: "media-1" } }] },
      { type: "body", parameters: [{ type: "text", text: "Asha" }, { type: "text", text: "Ginger chai is back" }] },
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "monsoon" }] },
    ]);
    expect((components(payload, "", "m") as Array<{ parameters: Array<{ text?: string }> }>)[1]!.parameters[0]!.text).toBe("there");
  });

  it("named templates send parameter names", () => {
    const named: WhatsAppTemplateDef = { ...DEF, parameterFormat: "named", header: null, body: "Hi {{first_name}}", buttons: [] };
    const p = whatsappAdapter.transform(pkg({ template: { name: "new_post", language: "en_US", variables: [{ component: "body", key: "first_name", source: { kind: "contact", field: "name", fallback: "friend" } }] } }), account({ templates: [named] }), vopts);
    expect(components(p, "Ravi", null)).toEqual([{ type: "body", parameters: [{ type: "text", parameter_name: "first_name", text: "Ravi" }] }]);
  });

  it("checks against the number's own templates", () => {
    const errs = (meta: Record<string, unknown>) => whatsappAdapter.validate(pkg(), account(meta), vopts).filter((f) => f.severity === "error").map((f) => f.code);
    expect(errs({ templates: [DEF] })).toEqual([]);
    expect(errs({ templates: [] })).toContain("whatsapp_template_missing");
    expect(errs({ templates: [{ ...DEF, status: "PAUSED" }] })).toContain("whatsapp_template_unusable");
    expect(() => whatsappAdapter.transform(pkg(), account({ templates: [] }), vopts)).toThrow(/doesn’t have the post’s template/);
  });

  it("waits for the WhatsApp copy of the image without using an attempt", () => {
    const pending = { [ASSET]: { ...ready[ASSET]!, variants: [{ ...ready[ASSET]!.variants[0]!, status: "processing" as const, storageKey: null }] } };
    try {
      whatsappAdapter.transform(pkg(), account(), { ...vopts, assets: pending });
      expect.fail("should wait");
    } catch (e) {
      expect(e).toMatchObject({ code: "media_processing", countsAsAttempt: false });
    }
  });
});

describe("WhatsApp: sending", () => {
  it("uploads the image once and sends one template per opted-in contact", async () => {
    const s = setup(people(3));
    const r = await whatsappAdapter.publish(s.payload, account(), TOKENS, "key-1", s.ctx, memoryProgress({}, JOB));
    expect(s.of(`/${PHONE_ID}/media`)).toHaveLength(1);
    const sends = s.of(`/${PHONE_ID}/messages`);
    expect(sends.map((c) => c.body!.to)).toEqual(["919820000000", "919820000001", "919820000002"]);
    expect(sends[0]!.body).toMatchObject({ messaging_product: "whatsapp", type: "template", template: { name: "new_post", language: { code: "en_US" } } });
    expect(sends[0]!.auth).toBe(`Bearer ${TOKENS.accessToken}`);
    expect(r).toMatchObject({ externalId: "wamid.1", url: null, extra: { recipients: 3, sent: 3, failed: 0 } });
  });

  it("a retried job never sends to the same person twice", async () => {
    const s = setup(people(4), (c, n) => (c.path.endsWith("/messages") && n === 3 ? { status: 500, json: { error: { code: 131000, message: "Something went wrong" } } } : undefined));
    const progress = memoryProgress({}, JOB);
    await expect(whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, progress)).rejects.toMatchObject({ errorClass: "retryable", code: "whatsapp_error" });
    expect(s.records.size).toBe(2); // the refused one was freed for the retry
    const r = await whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, progress);
    const tos = s.of(`/${PHONE_ID}/messages`).map((c) => c.body!.to);
    expect(tos).toEqual(["919820000000", "919820000001", "919820000002", "919820000002", "919820000003"]);
    expect(r.extra).toMatchObject({ recipients: 4, sent: 4 });
    expect(s.of(`/${PHONE_ID}/media`)).toHaveLength(1); // the uploaded image is reused
  });

  it("no answer: that person is unconfirmed and never resent; the rest carry on", async () => {
    const s = setup(people(3), (c, n) => (c.path.endsWith("/messages") && n === 2 ? "drop" : undefined));
    const progress = memoryProgress({}, JOB);
    await expect(whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, progress)).rejects.toMatchObject({ errorClass: "retryable" });
    const r = await whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, progress);
    expect(s.of(`/${PHONE_ID}/messages`).map((c) => c.body!.to)).toEqual(["919820000000", "919820000001", "919820000002"]);
    expect(r.notes).toEqual(["1 couldn’t be confirmed and weren’t sent again."]);
  });

  it("a worker that died mid-request: its open records become unconfirmed", async () => {
    const s = setup(people(2));
    await s.store.claim({ workspaceId: "ws1", jobId: JOB.id, postId: "p", accountId: "a", contactId: "c000", to: "+919820000000" });
    const r = await whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, memoryProgress({}, JOB));
    expect(s.of(`/${PHONE_ID}/messages`).map((c) => c.body!.to)).toEqual(["919820000001"]);
    expect(r.extra).toMatchObject({ unconfirmed: 1, sent: 1 });
  });

  it("errors about one person are recorded and sending goes on; 131050 opts them out", async () => {
    const s = setup(people(3), (c) => {
      if (!c.path.endsWith("/messages")) return undefined;
      if (c.body!.to === "919820000000") return { status: 400, json: { error: { code: 131026, message: "Message undeliverable" } } };
      if (c.body!.to === "919820000001") return { status: 400, json: { error: { code: 131050, message: "User has stopped marketing messages" } } };
      return undefined;
    });
    const r = await whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, memoryProgress({}, JOB));
    expect(r.extra).toMatchObject({ recipients: 3, sent: 1, failed: 2 });
    expect(r.notes).toEqual(["2 of 3 couldn’t be sent."]);
    expect(s.optedOut.has("c001")).toBe(true);
  });

  it("template and token errors stop the job; token errors flag the account", async () => {
    const tmpl = setup(people(2), (c) => (c.path.endsWith("/messages") ? { status: 404, json: { error: { code: 132001, message: "Template name does not exist in the translation" } } } : undefined));
    await expect(whatsappAdapter.publish(tmpl.payload, account(), TOKENS, "k", tmpl.ctx, memoryProgress({}, JOB))).rejects.toMatchObject({ errorClass: "permanent", code: "template_missing" });
    expect(tmpl.records.size).toBe(0);
    const tok = setup(people(2), (c) => (c.path.endsWith("/media") ? { status: 401, json: { error: { code: 190, message: "Error validating access token" } } } : undefined));
    const e = await whatsappAdapter.publish(tok.payload, account(), TOKENS, "k", tok.ctx, memoryProgress({}, JOB)).catch((x: PublishError) => x);
    expect(e).toMatchObject({ code: "token_rejected" });
    expect((e as PublishError).accountProblem).toMatch(/System User token/);
  });

  it("throughput limits pause without using an attempt", async () => {
    const s = setup(people(2), (c) => (c.path.endsWith("/messages") ? { status: 400, json: { error: { code: 130429, message: "Rate limit hit" } } } : undefined));
    await expect(whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, memoryProgress({}, JOB))).rejects.toMatchObject({ errorClass: "retryable", code: "rate_limited", countsAsAttempt: false });
  });

  it("fails when nobody can be reached, or everyone failed", async () => {
    const none = setup([]);
    await expect(whatsappAdapter.publish(none.payload, account(), TOKENS, "k", none.ctx, memoryProgress({}, JOB))).rejects.toMatchObject({ code: "no_recipients" });
    const bad = setup(people(2), (c) => (c.path.endsWith("/messages") ? { status: 400, json: { error: { code: 131026, message: "undeliverable" } } } : undefined));
    await expect(whatsappAdapter.publish(bad.payload, account(), TOKENS, "k", bad.ctx, memoryProgress({}, JOB))).rejects.toMatchObject({ code: "all_failed" });
  });

  it("long lists hand the worker back and continue from where they stopped", async () => {
    const s = setup(people(250));
    const progress = memoryProgress({}, JOB);
    const realNow = Date.now;
    let calls = 0;
    // Time runs out after 120 sends.
    const inner = s.fetchFn;
    s.ctx.fetch = (async (u: string | URL, i?: RequestInit) => {
      if (String(u).endsWith("/messages") && ++calls === 120) Date.now = () => realNow() + 10 * 60_000;
      return inner(u, i);
    }) as typeof fetch;
    try {
      await expect(whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, progress)).rejects.toMatchObject({ code: "sending_continuing", countsAsAttempt: false });
    } finally {
      Date.now = realNow;
    }
    expect(progress.state.cursor).toBe("c119");
    const r = await whatsappAdapter.publish(s.payload, account(), TOKENS, "k", s.ctx, progress);
    expect(r.extra).toMatchObject({ recipients: 250, sent: 250 });
  });
});

describe("WhatsApp: errors, templates, connect", () => {
  it("classifies the documented codes", () => {
    const c = (code: number, status = 400) => classifyWhatsAppFailure({ status, error: { code, message: "x" } });
    expect(c(190)).toMatchObject({ errorClass: "permanent", code: "token_rejected" });
    expect(c(131042).accountProblem).toMatch(/payment/);
    expect(c(80007)).toMatchObject({ errorClass: "retryable", countsAsAttempt: false });
    expect(c(131016, 503)).toMatchObject({ errorClass: "retryable" });
    expect(c(132015)).toMatchObject({ code: "template_paused" });
    expect(c(132000)).toMatchObject({ code: "template_refused" });
    expect(classifyWhatsAppFailure({ status: 0, error: null, network: "ECONNREFUSED" })).toMatchObject({ errorClass: "retryable", code: "network_unreachable" });
  });

  it("never puts the token in a message", () => {
    const e = classifyWhatsAppFailure({ status: 400, error: { code: 100, message: `Invalid access_token=${TOKENS.accessToken}` } });
    expect(e.message).not.toContain(TOKENS.accessToken);
  });

  it("reads Meta's template JSON, examples included", () => {
    const d = parseTemplate({ id: "9", name: "promo", language: "hi", status: "APPROVED", category: "MARKETING", parameter_format: "NAMED", components: [{ type: "HEADER", format: "TEXT", text: "Hello {{name}}", example: { header_text_named_params: [{ param_name: "name", example: "Asha" }] } }, { type: "BODY", text: "{{offer}}", example: { body_text_named_params: [{ param_name: "offer", example: "20% off" }] } }, { type: "CAROUSEL" }] });
    expect(d).toMatchObject({ parameterFormat: "named", header: { format: "TEXT", text: "Hello {{name}}" }, examples: { "header:name": "Asha", "body:offer": "20% off" }, unsupported: ["CAROUSEL"] });
  });

  it("connects: checks the number belongs to the account and syncs templates", async () => {
    const fake = fakeWhatsApp();
    const ctx: AdapterContext = { fetch: fake.fetchFn, readMedia: async () => Buffer.alloc(0), whatsapp: { config: { apiBase: "http://wa.test", version: "v25.0" } } };
    const a = await connectWhatsApp({ accessToken: TOKENS.accessToken, phoneNumberId: PHONE_ID, wabaId: TOKENS.wabaId }, ctx);
    expect(a).toMatchObject({ externalId: PHONE_ID, displayName: "Kulhad Café", handle: "+91 98200 00001", tokens: TOKENS });
    expect(a.templates).toHaveLength(1);
    expect(a.templates[0]).toMatchObject({ name: "new_post", examples: { "body:1": "Asha", "button:0": "https://kulhad.example/menu" } });
    const other = fakeWhatsApp((c) => (c.path.endsWith("/phone_numbers") ? { json: { data: [{ id: "999" }] } } : undefined));
    await expect(connectWhatsApp({ accessToken: TOKENS.accessToken, phoneNumberId: PHONE_ID, wabaId: TOKENS.wabaId }, { ...ctx, fetch: other.fetchFn })).rejects.toMatchObject({ code: "waba_mismatch" });
  });

  it("the health check refreshes templates", async () => {
    const fake = fakeWhatsApp();
    const r = await whatsappAdapter.verify(account(), TOKENS, { fetch: fake.fetchFn, readMedia: async () => Buffer.alloc(0), whatsapp: { config: { apiBase: "http://wa.test", version: "v25.0" } } });
    expect(r).toMatchObject({ ok: true, meta: { qualityRating: "GREEN", templates: [{ name: "new_post" }] } });
  });
});

describe("WhatsApp webhook", () => {
  const SECRET = "0123456789abcdef0123456789abcdef";
  it("verifies Meta's challenge and the body signature", () => {
    const q = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "a-long-verify-token", "hub.challenge": "123" });
    expect(verifyChallenge(q, "a-long-verify-token")).toBe("123");
    expect(verifyChallenge(q, "another-token-xxxx")).toBeNull();
    expect(verifyChallenge(q, undefined)).toBeNull();
    const body = Buffer.from('{"object":"whatsapp_business_account"}');
    const sig = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
    expect(verifySignature(body, sig, SECRET)).toBe(true);
    expect(verifySignature(Buffer.from("{}"), sig, SECRET)).toBe(false);
    expect(verifySignature(body, "sha256=zz", SECRET)).toBe(false);
    expect(verifySignature(body, sig, undefined)).toBe(false);
  });

  it("applies statuses, STOP replies and WhatsApp's marketing switch", async () => {
    const log: string[] = [];
    const deps: WebhookDeps = {
      workspacesFor: async () => ["ws1"],
      applyStatus: async (wamid, status, _at, error) => {
        log.push(`${wamid}:${status}${error ? `:${error.code}` : ""}`);
        return wamid === "unknown" ? null : { workspaceId: "ws1", contactId: "c1", jobId: "j1" };
      },
      optOutContact: async (c) => (log.push(`out:${c}`), true),
      optOutByPhone: async (_ws, phone, source) => (log.push(`out:${phone}:${source}`), 1),
      resumeByPhone: async (_ws, phone) => (log.push(`resume:${phone}`), 1),
    };
    const body = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: PHONE_ID },
                statuses: [
                  { id: "wamid.1", status: "delivered", timestamp: "1764800000" },
                  { id: "wamid.2", status: "failed", timestamp: "1764800000", errors: [{ code: 131050, title: "stopped" }] },
                  { id: "unknown", status: "read" },
                ],
                messages: [
                  { from: "919820000001", type: "text", text: { body: " Stop. " } },
                  { from: "919820000002", type: "button", button: { text: "Stop promotions", payload: "x" } },
                  { from: "919820000003", type: "text", text: { body: "stop by the café later?" } },
                ],
              },
            },
            { field: "user_preferences", value: { metadata: { phone_number_id: PHONE_ID }, user_preferences: [{ wa_id: "919820000004", value: "stop", category: "marketing_messages" }, { wa_id: "919820000005", value: "resume", category: "marketing_messages" }] } },
          ],
        },
      ],
    };
    const s = await handleWhatsAppWebhook(body, deps);
    expect(log).toEqual([
      "wamid.1:delivered",
      "wamid.2:failed:131050",
      "out:c1",
      "unknown:read",
      "out:+919820000001:stop_reply",
      "out:+919820000002:stop_reply",
      "out:+919820000004:user_preferences",
      "resume:+919820000005",
    ]);
    expect(s).toEqual({ statuses: 2, optOuts: 4, resumed: 1, ignored: 2 });
    expect(await handleWhatsAppWebhook({ object: "page", entry: body.entry }, deps)).toEqual({ statuses: 0, optOuts: 0, resumed: 0, ignored: 0 });
  });
});

// ---------- Medium ----------

function fakeMedium(route: (path: string, n: number) => { status: number; json: unknown } | "drop" | undefined = () => undefined) {
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace(/^\/v1/, "");
    calls.push({ method: init?.method ?? "GET", path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const a = route(path, calls.filter((c) => c.path === path).length);
    if (a === "drop") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
    const json = (j: unknown, status: number) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    if (a) return json(a.json, a.status);
    if (path === "/me") return json({ data: { id: "u1", username: "kulhad", name: "Kulhad Café", url: "https://medium.com/@kulhad", imageUrl: "https://img/u.png" } }, 200);
    if (path === "/images") return json({ data: { url: `https://cdn-images.medium.com/max/1/${calls.length}.jpg`, md5: "x" } }, 201);
    if (path === "/users/u1/posts") return json({ data: { id: "p1", url: "https://medium.com/@kulhad/monsoon-p1", publishStatus: "draft" } }, 201);
    return json({ errors: [{ message: "Not found", code: 6000 }] }, 404);
  }) as typeof fetch;
  const ctx: AdapterContext = { fetch: fetchFn, readMedia: async () => Buffer.from("jpg"), medium: { apiBase: "http://medium.test/v1" } };
  return { ctx, calls };
}

const mediumAccount = (mode: "api" | "handoff"): AdapterAccount => ({ ...account(), platform: "medium", externalId: "@kulhad", platformMeta: mode === "api" ? { mode, authorId: "u1" } : { mode } });
const mediumPkg = (tags: string[]) => ({
  ...pkg(),
  text: { title: "Monsoon menu", subtitle: "Chai season", shortSummary: "", body: "## Hot chai\n\nIt is back.", callToAction: "" },
  taxonomy: { tags, hashtags: [], category: "", topics: [] },
  media: [{ ...pkg().media[0]!, altText: "A cup of chai" }],
  core: { topic: "Monsoon", language: "en", tone: "", audience: "", canonicalUrl: "https://kulhad.example/monsoon" },
});
const mediumAssets: Record<string, PublishAsset> = { [ASSET]: { ...ready[ASSET]!, variants: [{ ...ready[ASSET]!.variants[0]!, key: "medium.image", storageKey: "v/m.jpg" }] } };

describe("Medium", () => {
  it("API profiles: uploads images, swaps them into the Markdown, creates the story", async () => {
    const m = fakeMedium();
    const payload = mediumAdapter.transform(mediumPkg(["chai", "food", "monsoon", "india"]), mediumAccount("api"), { ...vopts, assets: mediumAssets });
    expect(payload).toMatchObject({ mode: "api", publishStatus: "draft", canonicalUrl: "https://kulhad.example/monsoon", images: [{ variant: "medium.image" }] });
    const progress = memoryProgress({}, JOB);
    const r = await mediumAdapter.publish(payload, mediumAccount("api"), { token: "abc" }, "k", m.ctx, progress);
    const post = m.calls.find((c) => c.path === "/users/u1/posts")!.body!;
    expect(post).toMatchObject({ title: "Monsoon menu", contentFormat: "markdown", canonicalUrl: "https://kulhad.example/monsoon", publishStatus: "draft", tags: ["chai", "food", "monsoon", "india"] });
    expect(String(post.content)).toMatch(/!\[A cup of chai\]\(https:\/\/cdn-images\.medium\.com\/max\/1\/\d+\.jpg\)/);
    expect(String(post.content)).not.toContain("posthub-media://");
    expect(r).toMatchObject({ externalId: "p1", url: "https://medium.com/@kulhad/monsoon-p1" });
    expect(r.notes?.[0]).toMatch(/only the first 3 tags/);
  });

  it("warns that the API uses only 3 tags; hand-off profiles take 5", () => {
    const codes = (mode: "api" | "handoff") => mediumAdapter.validate(mediumPkg(["a", "b", "c", "d"]), mediumAccount(mode), { ...vopts, assets: mediumAssets }).map((f) => `${f.severity}:${f.code}`);
    expect(codes("api")).toContain("warning:medium_api_tags");
    expect(codes("handoff")).not.toContain("warning:medium_api_tags");
    expect(codes("handoff")).toContain("info:medium_handoff");
  });

  it("hand-off profiles stop at “your turn” without calling Medium", async () => {
    const m = fakeMedium();
    const payload = mediumAdapter.transform(mediumPkg([]), mediumAccount("handoff"), { ...vopts, assets: mediumAssets });
    await expect(mediumAdapter.publish(payload, mediumAccount("handoff"), {}, "k", m.ctx, memoryProgress({}, JOB))).rejects.toMatchObject({ errorClass: "ambiguous", code: "handoff" });
    expect(m.calls).toHaveLength(0);
  });

  it("a lost answer while creating is “check needed”, and is never sent again", async () => {
    const m = fakeMedium((p) => (p === "/users/u1/posts" ? "drop" : undefined));
    const payload = mediumAdapter.transform(mediumPkg([]), mediumAccount("api"), { ...vopts, assets: mediumAssets });
    const progress = memoryProgress({}, JOB);
    await expect(mediumAdapter.publish(payload, mediumAccount("api"), { token: "abc" }, "k", m.ctx, progress)).rejects.toMatchObject({ errorClass: "ambiguous", code: "no_response" });
    await expect(mediumAdapter.publish(payload, mediumAccount("api"), { token: "abc" }, "k", m.ctx, progress)).rejects.toMatchObject({ errorClass: "ambiguous" });
    expect(m.calls.filter((c) => c.path === "/users/u1/posts")).toHaveLength(1);
    expect(m.calls.filter((c) => c.path === "/images")).toHaveLength(1);
  });

  it("classifies Medium's answers", () => {
    expect(classifyMediumFailure({ status: 401, message: "Token was invalid" }, true)).toMatchObject({ code: "token_rejected" });
    expect(classifyMediumFailure({ status: 401, message: "" }, true).accountProblem).toMatch(/doesn’t issue new ones/);
    expect(classifyMediumFailure({ status: 400, message: "Title is required" }, true)).toMatchObject({ errorClass: "permanent" });
    expect(classifyMediumFailure({ status: 503, message: "" }, true)).toMatchObject({ errorClass: "ambiguous" });
    expect(classifyMediumFailure({ status: 503, message: "" }, false)).toMatchObject({ errorClass: "retryable" });
  });

  it("connects with a token (checked against /me) or without one", async () => {
    const m = fakeMedium();
    const api = await connectMedium({ profile: "@kulhad", token: "abcdefghijklmnopqrstuvwxyz" }, m.ctx);
    expect(api).toMatchObject({ externalId: "@kulhad", tokens: { token: "abcdefghijklmnopqrstuvwxyz" }, platformMeta: { mode: "api", authorId: "u1" } });
    const hand = await connectMedium({ profile: "@Kulhad", token: undefined }, m.ctx);
    expect(hand).toMatchObject({ externalId: "@kulhad", tokens: {}, platformMeta: { mode: "handoff" } });
    await expect(connectMedium({ profile: "@someone", token: "abcdefghijklmnopqrstuvwxyz" }, m.ctx)).rejects.toMatchObject({ code: "profile_mismatch" });
    const bad = fakeMedium((p) => (p === "/me" ? { status: 401, json: { errors: [{ message: "Token was invalid.", code: 6003 }] } } : undefined));
    await expect(connectMedium({ profile: "@kulhad", token: "abcdefghijklmnopqrstuvwxyz" }, bad.ctx)).rejects.toMatchObject({ code: "token_rejected" });
  });
});

export type { MediumPayload, WhatsAppPayload };
