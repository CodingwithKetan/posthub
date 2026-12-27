/**
 * Telegram (Bot API). The reference adapter: the bot is an admin of a channel (or a member of a
 * group) and posts as the channel. Text uses HTML parse mode (renderPost escapes it); photos and
 * videos are uploaded from storage, so no public URL is needed.
 *
 * The Bot API has no idempotency key. Safety against double posts comes from the job state
 * machine: a request that may have gone out is never retried automatically.
 */
import { checkPost, invalid, renderPost, type Finding } from "@posthub/core";
import { PublishError, type AdapterAccount, type AdapterContext, type ConnectedAccount, type HealthResult, type PlatformAdapter, type PublishAsset, type ValidateOptions } from "../adapter";
import { TELEGRAM_DEFAULT_BASE, telegramCall } from "./api";

export type TelegramTokens = { botToken: string };

export type TelegramItem = { kind: "photo" | "video"; storageKey: string; mimeType: string; fileName: string; width: number; height: number; durationSec?: number };
export type TelegramPayload = { chatId: string; html: string; disableLinkPreview: boolean; items: TelegramItem[] };

type TgUser = { id: number; is_bot: boolean; username?: string; first_name: string };
type TgChat = { id: number; type: "private" | "group" | "supergroup" | "channel"; title?: string; username?: string };
type TgMember = {
  status: "creator" | "administrator" | "member" | "restricted" | "left" | "kicked";
  can_post_messages?: boolean;
  can_edit_messages?: boolean;
  can_delete_messages?: boolean;
  can_send_messages?: boolean;
};
type TgMessage = { message_id: number; chat: TgChat };

const TEXT_TIMEOUT = 20_000;
const MEDIA_TIMEOUT = 180_000;

const base = (ctx: AdapterContext) => ctx.apiBase ?? TELEGRAM_DEFAULT_BASE;

/** What a member record means for posting. Null when the bot may post. */
function rightsProblem(chat: Pick<TgChat, "type">, m: TgMember, botName: string): string | null {
  if (chat.type === "channel") {
    if (m.status === "creator") return null;
    if (m.status !== "administrator") return `@${botName} isn’t an admin of this channel. In the channel, open Administrators → Add admin, pick @${botName} and allow “Post messages”.`;
    if (m.can_post_messages === false) return `@${botName} is an admin but can’t post. Turn on “Post messages” for it in the channel’s admin settings.`;
    return null;
  }
  if (m.status === "left" || m.status === "kicked") return `@${botName} isn’t in this group. Add it to the group first.`;
  if (m.status === "restricted" && m.can_send_messages === false) return `@${botName} isn’t allowed to send messages in this group.`;
  return null;
}

const rightsList = (m: TgMember) =>
  m.status === "creator"
    ? ["post_messages", "edit_messages", "delete_messages"]
    : [m.can_post_messages !== false ? "post_messages" : "", m.can_edit_messages ? "edit_messages" : "", m.can_delete_messages ? "delete_messages" : ""].filter(Boolean);

/** A link to the message: public channels by username, private supergroups/channels by id (members only). */
export function telegramMessageUrl(account: Pick<AdapterAccount, "externalId" | "handle">, messageId: number): string | null {
  if (account.handle?.startsWith("@")) return `https://t.me/${account.handle.slice(1)}/${messageId}`;
  if (account.externalId.startsWith("-100")) return `https://t.me/c/${account.externalId.slice(4)}/${messageId}`;
  return null;
}

/** The test message sent while connecting, so people can see the bot really can post. */
export const CONNECT_TEST_MESSAGE = "✅ PostHub is connected. Posts you schedule in PostHub will appear here. You can delete this message.";

/**
 * Connect a chat: check the token, find the chat, check the bot's rights, then send a test
 * message. Every failure becomes a plain-language 400 for the form.
 */
export async function connectTelegram(input: { botToken: string; chat: string }, ctx: AdapterContext): Promise<ConnectedAccount> {
  const call = <T>(method: string, body: Record<string, unknown>) => telegramCall<T>({ base: base(ctx), token: input.botToken, method, body, timeoutMs: TEXT_TIMEOUT, fetch: ctx.fetch });
  const explain = (err: unknown, fallback: string): never => {
    if (err instanceof PublishError) {
      if (err.code === "token_rejected") throw invalid("Telegram didn’t accept this bot token. Copy it again from @BotFather (it looks like 123456789:AAH…).", { botToken: "Telegram didn’t accept this token" });
      if (err.code === "network_unreachable" || err.code === "no_response" || err.code === "gateway_error") throw invalid("Couldn’t reach Telegram just now. Try again in a minute.");
      if (err.code === "no_rights" || /chat not found/i.test(err.message)) throw invalid(fallback, { chat: "Not found, or the bot isn’t in it" });
      throw invalid(`${fallback} ${err.message}`);
    }
    throw err;
  };

  const me = await call<TgUser>("getMe", {}).catch((e) => explain(e, "Couldn’t check the bot token."));
  const botName = me.username ?? "your bot";
  const chat = await call<TgChat>("getChat", { chat_id: input.chat }).catch((e) =>
    explain(e, `Telegram can’t find ${input.chat}, or @${botName} isn’t in it. Add the bot to the channel as an admin first, then try again.`),
  );
  if (chat.type === "private") throw invalid("That’s a person’s chat. Connect a channel or a group.", { chat: "Use a channel or group" });
  const member = await call<TgMember>("getChatMember", { chat_id: chat.id, user_id: me.id }).catch((e) => explain(e, "Couldn’t check the bot’s rights in this chat."));
  const problem = rightsProblem(chat, member, botName);
  if (problem) throw invalid(problem, { chat: "The bot can’t post here yet" });
  const test = await call<TgMessage>("sendMessage", { chat_id: chat.id, text: CONNECT_TEST_MESSAGE }).catch((e) => explain(e, "The bot couldn’t send a test message."));

  return {
    externalId: String(chat.id),
    displayName: chat.title ?? (chat.username ? `@${chat.username}` : String(chat.id)),
    handle: chat.username ? `@${chat.username}` : null,
    tokens: { botToken: input.botToken },
    tokenExpiresAt: null,
    scopes: rightsList(member),
    platformMeta: { chatType: chat.type, botId: me.id, botUsername: me.username ?? null, testMessageId: test.message_id },
  };
}

function mediaFor(post: ReturnType<typeof renderPost>, assets: Record<string, PublishAsset | undefined>): TelegramItem[] {
  const items: TelegramItem[] = [];
  const waiting: Array<{ assetId: string; variant: string }> = [];
  post.media.forEach((m, i) => {
    const n = `${m.type === "video" ? "Video" : "Image"} ${i + 1}`;
    if (!m.target || !m.variant) throw new PublishError("permanent", "media_unsupported", `${n} can’t be posted to Telegram.`);
    const asset = assets[m.assetId];
    if (!asset) throw new PublishError("permanent", "media_missing", `${n} was deleted from the media library.`);
    if (asset.status === "failed") throw new PublishError("permanent", "media_failed", `${n} couldn’t be processed, so it can’t be posted.`);
    const v = asset.variants.find((x) => x.key === m.variant);
    if (v?.status === "failed") throw new PublishError("permanent", "media_failed", `The Telegram copy of ${n.toLowerCase()} couldn’t be made: ${v.error ?? "unknown error"}.`);
    if (asset.status !== "ready" || !v || v.status !== "ready" || !v.storageKey) {
      waiting.push({ assetId: m.assetId, variant: m.variant });
      return;
    }
    const ext = (v.mimeType ?? asset.mimeType).split("/")[1]?.replace("jpeg", "jpg") ?? "bin";
    items.push({
      kind: m.type === "video" ? "video" : "photo",
      storageKey: v.storageKey,
      mimeType: v.mimeType ?? asset.mimeType,
      fileName: `${m.type}-${i + 1}.${ext}`,
      width: v.width ?? m.width,
      height: v.height ?? m.height,
      ...(m.durationSec ? { durationSec: Math.round(m.durationSec) } : {}),
    });
  });
  if (waiting.length) {
    throw new PublishError("retryable", "media_processing", "Waiting for the Telegram copy of the media to be made.", { retryAfterMs: 30_000, countsAsAttempt: false, needsVariants: waiting });
  }
  return items;
}

const renderOptions = (account: AdapterAccount, opts: ValidateOptions) => ({
  language: opts.language,
  altPolicy: opts.altPolicy,
  account: { signature: account.defaultSignature, hashtags: account.defaultHashtags },
  utm: account.utm ?? null,
  shortLink: account.shortLink ?? null,
  assets: Object.fromEntries(
    Object.entries(opts.assets).map(([id, a]) => [id, a ? { sizeBytes: a.sizeBytes, ...(a.video ? { video: { ...a.video, durationSec: a.video.durationSec } } : {}) } : undefined]),
  ),
});

export const telegramAdapter: PlatformAdapter<TelegramPayload, TelegramTokens> = {
  platform: "telegram",

  getLimits: () => ({ minIntervalMs: 3_000, publishTimeoutMs: MEDIA_TIMEOUT }),

  validate(pkg, account, opts): Finding[] {
    return checkPost(pkg, "telegram", renderOptions(account, opts) as never).findings;
  },

  transform(pkg, account, opts): TelegramPayload {
    const post = renderPost(pkg, "telegram", renderOptions(account, opts) as never);
    const items = mediaFor(post, opts.assets);
    const html = (post.html ?? "").trim();
    if (!html && !items.length) throw new PublishError("permanent", "empty", "There’s nothing to post: no text and no media.");
    return { chatId: account.externalId, html, disableLinkPreview: post.settings.disableLinkPreview === true, items };
  },

  async publish(payload, account, tokens, _idempotencyKey, ctx) {
    const call = <T>(method: string, body: Record<string, unknown> | FormData, timeoutMs: number) =>
      telegramCall<T>({ base: base(ctx), token: tokens.botToken, method, body, timeoutMs, fetch: ctx.fetch });
    const caption = payload.html ? { caption: payload.html, parse_mode: "HTML" } : {};

    let messageIds: number[];
    if (!payload.items.length) {
      const m = await call<TgMessage>(
        "sendMessage",
        { chat_id: payload.chatId, text: payload.html, parse_mode: "HTML", link_preview_options: { is_disabled: payload.disableLinkPreview } },
        TEXT_TIMEOUT,
      );
      messageIds = [m.message_id];
    } else {
      const form = new FormData();
      form.set("chat_id", payload.chatId);
      const files = await Promise.all(payload.items.map(async (it) => new Blob([new Uint8Array(await ctx.readMedia(it.storageKey))], { type: it.mimeType })));
      if (payload.items.length === 1) {
        const it = payload.items[0]!;
        form.set(it.kind, files[0]!, it.fileName);
        for (const [k, v] of Object.entries(caption)) form.set(k, v);
        if (it.kind === "video") {
          form.set("supports_streaming", "true");
          form.set("width", String(it.width));
          form.set("height", String(it.height));
          if (it.durationSec) form.set("duration", String(it.durationSec));
        }
        const m = await call<TgMessage>(it.kind === "video" ? "sendVideo" : "sendPhoto", form, MEDIA_TIMEOUT);
        messageIds = [m.message_id];
      } else {
        // An album: the caption goes on the first item, which Telegram shows under the album.
        const media = payload.items.map((it, i) => ({
          type: it.kind,
          media: `attach://file${i}`,
          ...(i === 0 ? caption : {}),
          ...(it.kind === "video" ? { supports_streaming: true, width: it.width, height: it.height, ...(it.durationSec ? { duration: it.durationSec } : {}) } : {}),
        }));
        form.set("media", JSON.stringify(media));
        payload.items.forEach((it, i) => form.set(`file${i}`, files[i]!, it.fileName));
        const ms = await call<TgMessage[]>("sendMediaGroup", form, MEDIA_TIMEOUT);
        messageIds = ms.map((m) => m.message_id);
      }
    }
    const first = messageIds[0]!;
    return { externalId: String(first), url: telegramMessageUrl(account, first), extra: { messageIds } };
  },

  async verify(account, tokens, ctx): Promise<HealthResult> {
    const call = <T>(method: string, body: Record<string, unknown>) => telegramCall<T>({ base: base(ctx), token: tokens.botToken, method, body, timeoutMs: TEXT_TIMEOUT, fetch: ctx.fetch });
    try {
      const me = await call<TgUser>("getMe", {});
      const member = await call<TgMember>("getChatMember", { chat_id: account.externalId, user_id: me.id });
      const chatType = (account.platformMeta.chatType as TgChat["type"] | undefined) ?? "channel";
      const problem = rightsProblem({ type: chatType }, member, me.username ?? "the bot");
      return problem ? { ok: false, reason: problem } : { ok: true, scopes: rightsList(member) };
    } catch (err) {
      if (err instanceof PublishError) {
        if (err.accountProblem) return { ok: false, reason: err.accountProblem };
        return { ok: null, reason: err.message };
      }
      throw err;
    }
  },

  // Bot tokens don't expire; they only stop working if revoked in @BotFather.
  refreshToken: async () => null,
};
