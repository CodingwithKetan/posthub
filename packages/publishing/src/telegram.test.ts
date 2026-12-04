import { describe, expect, it } from "vitest";
import { AppError } from "@posthub/core";
import { PublishError, memoryProgress, type AdapterAccount, type AdapterContext, type PublishAsset } from "./adapter";
import { CONNECT_TEST_MESSAGE, connectTelegram, telegramAdapter, telegramMessageUrl } from "./telegram/adapter";
import { classifyTelegramFailure } from "./telegram/api";

const TOKEN = "123456789:AAH" + "x".repeat(32);

/** A stand-in for the Bot API: answers by method name and records every call. */
function fakeApi(answers: Record<string, (body: unknown) => { status?: number; json?: unknown } | Error>) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = u.split("/").pop()!;
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, url: u, body });
    const a = answers[method]?.(body) ?? { status: 404, json: { ok: false, error_code: 404, description: "Not Found" } };
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.json), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const ctx: AdapterContext = { fetch: fetchFn, readMedia: async (k) => Buffer.from(`bytes-of-${k}`), apiBase: "http://tg.test" };
  return { ctx, calls };
}
const ok = (result: unknown) => () => ({ json: { ok: true, result } });
const tgErr = (code: number, description: string, parameters?: unknown) => () => ({ status: code, json: { ok: false, error_code: code, description, parameters } });

const account: AdapterAccount = {
  id: "a1",
  platform: "telegram",
  externalId: "-1001234567001",
  displayName: "Kulhad Café updates",
  handle: "@kulhadcafe",
  defaultLanguage: null,
  defaultHashtags: [],
  defaultSignature: "",
  platformMeta: { chatType: "channel" },
};

const pkg = (media: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  core: { language: "en" },
  text: { title: "Monsoon menu", body: "**Chai** is back <3 & so are pakoras." },
  media,
  platformOverrides: {},
  localizations: {},
  ...extra,
});
const photo = (id: string, assetId: string) => ({ id, assetId, type: "image", mimeType: "image/jpeg", width: 1080, height: 1350, altText: "Chai", decorative: false, order: Number(id.slice(-1)) });
const asset = (id: string, variant: Partial<PublishAsset["variants"][number]> = {}): PublishAsset => ({
  id,
  kind: "image",
  status: "ready",
  mimeType: "image/jpeg",
  sizeBytes: 50_000,
  variants: [{ key: "telegram.photo", status: "ready", storageKey: `k/${id}.jpg`, mimeType: "image/jpeg", width: 1080, height: 1350, error: null, ...variant }],
});
const opts = (assets: Record<string, PublishAsset> = {}) => ({ language: "en", altPolicy: "block" as const, assets });

describe("Telegram error classification", () => {
  it.each([
    [{ status: 429, body: { ok: false as const, error_code: 429, description: "Too Many Requests: retry after 7", parameters: { retry_after: 7 } } }, "retryable", "rate_limited"],
    [{ status: 401, body: { ok: false as const, error_code: 401, description: "Unauthorized" } }, "permanent", "token_rejected"],
    [{ status: 404, body: { ok: false as const, error_code: 404, description: "Not Found" } }, "permanent", "token_rejected"],
    [{ status: 403, body: { ok: false as const, error_code: 403, description: "Forbidden: bot was kicked from the channel chat" } }, "permanent", "bot_removed"],
    [{ status: 400, body: { ok: false as const, error_code: 400, description: "Bad Request: chat not found" } }, "permanent", "no_rights"],
    [{ status: 400, body: { ok: false as const, error_code: 400, description: "Bad Request: group chat was upgraded to a supergroup chat", parameters: { migrate_to_chat_id: -100999 } } }, "permanent", "chat_migrated"],
    [{ status: 400, body: { ok: false as const, error_code: 400, description: "Bad Request: can't parse entities: unclosed tag" } }, "permanent", "content_refused"],
    [{ status: 400, body: { ok: false as const, error_code: 400, description: "Bad Request: file is too big" } }, "permanent", "media_refused"],
    [{ status: 500, body: { ok: false as const, error_code: 500, description: "Internal Server Error" } }, "retryable", "telegram_error"],
    [{ status: 502, body: null }, "ambiguous", "gateway_error"],
    [{ status: 200, body: null }, "ambiguous", "unreadable_answer"],
    [{ network: "ECONNREFUSED" }, "retryable", "network_unreachable"],
    [{ network: "ENOTFOUND" }, "retryable", "network_unreachable"],
    [{ network: "UND_ERR_CONNECT_TIMEOUT" }, "retryable", "network_unreachable"],
    [{ network: "TIMEOUT" }, "ambiguous", "no_response"],
    [{ network: "ECONNRESET" }, "ambiguous", "no_response"],
    [{ network: "UND_ERR_SOCKET" }, "ambiguous", "no_response"],
  ])("%j → %s %s", (input, cls, code) => {
    const e = classifyTelegramFailure(input);
    expect([e.errorClass, e.code]).toEqual([cls, code]);
  });
  it("uses Telegram's retry_after, and flags the account when the bot lost access", () => {
    expect(classifyTelegramFailure({ status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 7 } } }).retryAfterMs).toBe(7250);
    expect(classifyTelegramFailure({ status: 403, body: { ok: false, error_code: 403, description: "Forbidden: bot is not a member of the channel chat" } }).accountProblem).toMatch(/Add it back as an admin/);
    expect(classifyTelegramFailure({ status: 400, body: { ok: false, error_code: 400, description: "Bad Request: message is too long" } }).accountProblem).toBeUndefined();
  });
  it("never repeats a token that appears in Telegram's text", () => {
    const e = classifyTelegramFailure({ status: 400, body: { ok: false, error_code: 400, description: `Bad Request: weird ${TOKEN}` } });
    expect(e.message).not.toContain(TOKEN);
  });
});

describe("Telegram transform", () => {
  it("text post: HTML from the package, link preview setting kept", () => {
    const p = telegramAdapter.transform(pkg([], { platformOverrides: { telegram: { disableLinkPreview: true } } }), account, opts());
    expect(p).toEqual({ chatId: "-1001234567001", html: "<b>Chai</b> is back &lt;3 &amp; so are pakoras.", disableLinkPreview: true, items: [] });
  });
  it("adds the account's signature and hashtags", () => {
    const p = telegramAdapter.transform(pkg(), { ...account, defaultSignature: "— Kulhad Café", defaultHashtags: ["KulhadCafe"] }, opts());
    expect(p.html).toBe("<b>Chai</b> is back &lt;3 &amp; so are pakoras.\n\n— Kulhad Café\n\n#KulhadCafe");
  });
  it("uses the ready Telegram copy of each photo, in order", () => {
    const p = telegramAdapter.transform(pkg([photo("m2", "b"), photo("m1", "a")]), account, opts({ a: asset("a"), b: asset("b") }));
    expect(p.items.map((i) => i.storageKey)).toEqual(["k/a.jpg", "k/b.jpg"]);
    expect(p.items[0]).toMatchObject({ kind: "photo", fileName: "image-1.jpg", mimeType: "image/jpeg" });
  });
  it("waits (without using an attempt) while a copy is being made, and says which", () => {
    try {
      telegramAdapter.transform(pkg([photo("m1", "a")]), account, opts({ a: asset("a", { status: "pending", storageKey: null }) }));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(PublishError);
      expect(e).toMatchObject({ errorClass: "retryable", code: "media_processing", countsAsAttempt: false, needsVariants: [{ assetId: "a", variant: "telegram.photo" }] });
    }
  });
  it("asks for a copy that was never made", () => {
    const a = { ...asset("a"), variants: [] };
    expect(() => telegramAdapter.transform(pkg([photo("m1", "a")]), account, opts({ a }))).toThrow(/Waiting for the Telegram copy/);
  });
  it("fails for good when a copy failed or the file was deleted", () => {
    expect(() => telegramAdapter.transform(pkg([photo("m1", "a")]), account, opts({ a: asset("a", { status: "failed", error: "corrupt" }) }))).toThrow(/couldn’t be made: corrupt/);
    expect(() => telegramAdapter.transform(pkg([photo("m1", "a")]), account, opts({}))).toThrow(/deleted/);
  });
  it("refuses an empty post", () => {
    expect(() => telegramAdapter.transform(pkg([], { text: { body: "" } }), account, opts())).toThrow(/nothing to post/);
  });
  it("validates for this account: the signature can push it over the caption limit", () => {
    const long = pkg([photo("m1", "a")], { text: { body: "x".repeat(1020) } });
    const errs = (a: AdapterAccount) => telegramAdapter.validate(long, a, opts({ a: asset("a") })).filter((f) => f.severity === "error").map((f) => f.code);
    expect(errs(account)).toEqual([]);
    expect(errs({ ...account, defaultSignature: "— Kulhad Café" })).toContain("text_too_long");
  });
});

describe("Telegram publish", () => {
  it("text: sendMessage with HTML parse mode, and a link to the message", async () => {
    const { ctx, calls } = fakeApi({ sendMessage: ok({ message_id: 42, chat: { id: -1001234567001, type: "channel" } }) });
    const payload = telegramAdapter.transform(pkg(), account, opts());
    const r = await telegramAdapter.publish(payload, account, { botToken: TOKEN }, "post_x_acct_y", ctx, memoryProgress());
    expect(r).toEqual({ externalId: "42", url: "https://t.me/kulhadcafe/42", extra: { messageIds: [42] } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ chat_id: "-1001234567001", text: payload.html, parse_mode: "HTML", link_preview_options: { is_disabled: false } });
  });
  it("one photo: sendPhoto upload with the caption", async () => {
    const { ctx, calls } = fakeApi({ sendPhoto: ok({ message_id: 7, chat: {} }) });
    const payload = telegramAdapter.transform(pkg([photo("m1", "a")]), account, opts({ a: asset("a") }));
    await telegramAdapter.publish(payload, account, { botToken: TOKEN }, "k", ctx, memoryProgress());
    const form = calls[0]!.body as FormData;
    expect(calls[0]!.method).toBe("sendPhoto");
    expect(form.get("caption")).toBe(payload.html);
    expect(form.get("parse_mode")).toBe("HTML");
    expect(await (form.get("photo") as Blob).text()).toBe("bytes-of-k/a.jpg");
  });
  it("album: sendMediaGroup, caption only on the first item", async () => {
    const { ctx, calls } = fakeApi({ sendMediaGroup: ok([{ message_id: 10 }, { message_id: 11 }]) });
    const payload = telegramAdapter.transform(pkg([photo("m1", "a"), photo("m2", "b")]), account, opts({ a: asset("a"), b: asset("b") }));
    const r = await telegramAdapter.publish(payload, account, { botToken: TOKEN }, "k", ctx, memoryProgress());
    const form = calls[0]!.body as FormData;
    const media = JSON.parse(String(form.get("media")));
    expect(media).toEqual([
      { type: "photo", media: "attach://file0", caption: payload.html, parse_mode: "HTML" },
      { type: "photo", media: "attach://file1" },
    ]);
    expect(form.get("file1")).toBeInstanceOf(Blob);
    expect(r.extra).toEqual({ messageIds: [10, 11] });
  });
  it("a rate limit comes back retryable with Telegram's wait", async () => {
    const { ctx } = fakeApi({ sendMessage: tgErr(429, "Too Many Requests: retry after 3", { retry_after: 3 }) });
    await expect(telegramAdapter.publish(telegramAdapter.transform(pkg(), account, opts()), account, { botToken: TOKEN }, "k", ctx, memoryProgress())).rejects.toMatchObject({ errorClass: "retryable", retryAfterMs: 3250 });
  });
  it("a dropped connection is ambiguous, never retryable", async () => {
    const reset = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    const { ctx } = fakeApi({ sendMessage: () => reset });
    await expect(telegramAdapter.publish(telegramAdapter.transform(pkg(), account, opts()), account, { botToken: TOKEN }, "k", ctx, memoryProgress())).rejects.toMatchObject({ errorClass: "ambiguous" });
  });
  it("links: private channels by id, basic groups have none", () => {
    expect(telegramMessageUrl({ externalId: "-1009876543210", handle: null }, 5)).toBe("https://t.me/c/9876543210/5");
    expect(telegramMessageUrl({ externalId: "-4012345", handle: null }, 5)).toBeNull();
  });
});

describe("Telegram connect", () => {
  const happy = {
    getMe: ok({ id: 555, is_bot: true, username: "kulhad_bot", first_name: "Kulhad" }),
    getChat: ok({ id: -1001234567001, type: "channel", title: "Kulhad Café updates", username: "kulhadcafe" }),
    getChatMember: ok({ status: "administrator", can_post_messages: true, can_edit_messages: true, can_delete_messages: false }),
    sendMessage: ok({ message_id: 1, chat: {} }),
  };
  it("checks the token, the chat and the bot's rights, then sends a test message", async () => {
    const { ctx, calls } = fakeApi(happy);
    const a = await connectTelegram({ botToken: TOKEN, chat: "@kulhadcafe" }, ctx);
    expect(calls.map((c) => c.method)).toEqual(["getMe", "getChat", "getChatMember", "sendMessage"]);
    expect(calls[3]!.body).toEqual({ chat_id: -1001234567001, text: CONNECT_TEST_MESSAGE });
    expect(a).toMatchObject({ externalId: "-1001234567001", displayName: "Kulhad Café updates", handle: "@kulhadcafe", tokens: { botToken: TOKEN }, scopes: ["post_messages", "edit_messages"] });
    expect(a.platformMeta).toMatchObject({ chatType: "channel", botUsername: "kulhad_bot" });
  });
  it.each([
    [{ getMe: tgErr(401, "Unauthorized") }, /didn’t accept this bot token/],
    [{ getChat: tgErr(400, "Bad Request: chat not found") }, /can’t find @kulhadcafe/],
    [{ getChat: ok({ id: 9, type: "private", first_name: "Asha" }) }, /person’s chat/],
    [{ getChatMember: ok({ status: "member" }) }, /isn’t an admin of this channel/],
    [{ getChatMember: ok({ status: "administrator", can_post_messages: false }) }, /Turn on “Post messages”/],
    [{ getMe: () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }) }, /Couldn’t reach Telegram/],
  ])("explains what's wrong: %#", async (override, message) => {
    const { ctx, calls } = fakeApi({ ...happy, ...override });
    const err = await connectTelegram({ botToken: TOKEN, chat: "@kulhadcafe" }, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe("invalid");
    expect((err as AppError).message).toMatch(message);
    expect((err as AppError).message).not.toContain(TOKEN);
    expect(calls.some((c) => c.method === "sendMessage")).toBe(false);
  });
  it("a group needs the bot as a member, not necessarily admin", async () => {
    const { ctx } = fakeApi({ ...happy, getChat: ok({ id: -100555, type: "supergroup", title: "Team" }), getChatMember: ok({ status: "member" }) });
    await expect(connectTelegram({ botToken: TOKEN, chat: "-100555" }, ctx)).resolves.toMatchObject({ handle: null, displayName: "Team" });
  });
  it("health check: a removed bot is reported with what to do", async () => {
    const { ctx } = fakeApi({ ...happy, getChatMember: tgErr(403, "Forbidden: bot was kicked from the channel chat") });
    await expect(telegramAdapter.verify(account, { botToken: TOKEN }, ctx)).resolves.toMatchObject({ ok: false, reason: expect.stringMatching(/Add it back as an admin/) });
    const down = fakeApi({ getMe: () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }) });
    await expect(telegramAdapter.verify(account, { botToken: TOKEN }, down.ctx)).resolves.toMatchObject({ ok: null });
  });
});
