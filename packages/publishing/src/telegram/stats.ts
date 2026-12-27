/**
 * Telegram numbers.
 *
 * Followers: the Bot API's getChatMemberCount (subscribers of a channel, members of a group).
 *
 * Post numbers: the Bot API has none. Telegram's client API (MTProto) does: channels.getMessages,
 * which bots may call, gives a channel post's views and forwards, and reactions and replies in
 * channels and supergroups. It logs in as the same bot as the member lists (Phase 10) and keeps
 * the same session. Without TELEGRAM_API_ID / TELEGRAM_API_HASH there are no post numbers.
 */
import { PublishError } from "../adapter";
import { telegramCall, TELEGRAM_DEFAULT_BASE } from "./api";
import { num, type StatRead, type StatsReader } from "../stats/types";

export type TgMessageStats = { id: number; views: number | null; forwards: number | null; reactions: number | null; replies: number | null };

export interface TelegramPostsReader {
  readonly kind: "mtproto" | "fake";
  /** The messages Telegram still has; a deleted one is left out. */
  read(input: { botToken: string; chatId: string; session?: string | null; ids: number[] }): Promise<{ messages: TgMessageStats[]; session: string | null }>;
}

type Tokens = { botToken: string; mtprotoSession?: string | null };

/** Telegram's error names → what the stats runner does with them. */
export function classifyStatsError(name: string, seconds?: number): PublishError {
  const n = name.toUpperCase();
  if (n.startsWith("FLOOD_WAIT") || n === "FLOOD") {
    const s = seconds ?? (Number(/(\d+)/.exec(n)?.[1]) || 60);
    return new PublishError("retryable", "flood_wait", `Telegram asked to wait ${s} seconds.`, { retryAfterMs: s * 1000 });
  }
  if (n === "CHANNEL_PRIVATE" || n === "CHAT_ID_INVALID" || n === "PEER_ID_INVALID" || n === "CHANNEL_INVALID") return new PublishError("permanent", "not_in_chat", "The bot isn’t in this chat any more, so Telegram won’t share its numbers.");
  if (n === "ACCESS_TOKEN_INVALID" || n === "ACCESS_TOKEN_EXPIRED" || n === "AUTH_KEY_UNREGISTERED" || n === "USER_DEACTIVATED") return new PublishError("permanent", "token_rejected", "Telegram didn’t accept the bot. If its token was changed in @BotFather, reconnect.");
  if (n === "API_ID_INVALID" || n === "API_ID_PUBLISHED_FLOOD") return new PublishError("permanent", "not_configured", "Telegram rejected this server’s TELEGRAM_API_ID / TELEGRAM_API_HASH.");
  if (n === "MSG_ID_INVALID" || n === "MESSAGE_IDS_EMPTY") return new PublishError("permanent", "not_found", "Telegram can’t find this message any more.");
  return new PublishError("retryable", "telegram_error", `Telegram couldn’t give the numbers just now (${name}).`);
}

type TpMessage = { id?: number; className?: string; views?: number; forwards?: number; reactions?: { results?: Array<{ count?: number }> }; replies?: { replies?: number } };

export function mtprotoPostsReader(apiId: number, apiHash: string): TelegramPostsReader {
  return {
    kind: "mtproto",
    async read(input) {
      const { TelegramClient, sessions, Logger, errors, helpers } = await import("teleproto");
      const client = new TelegramClient(new sessions.StringSession(input.session ?? ""), apiId, apiHash, {
        connectionRetries: 3,
        floodSleepThreshold: 30,
        baseLogger: new Logger("none" as ConstructorParameters<typeof Logger>[0]),
        autoReconnect: false,
      });
      const fail = (err: unknown): never => {
        if (err instanceof PublishError) throw err;
        if (err instanceof errors.FloodWaitError) throw classifyStatsError("FLOOD_WAIT", err.seconds);
        if (err instanceof errors.RPCError) throw classifyStatsError(err.errorMessage);
        throw new PublishError("retryable", "telegram_unreachable", "Couldn’t reach Telegram for the numbers.");
      };
      try {
        await client.start({ botAuthToken: input.botToken }).catch(fail);
        const peer = await client.getInputEntity(helpers.returnBigInt(input.chatId)).catch(fail);
        const found = (await client.getMessages(peer, { ids: input.ids }).catch(fail)) as unknown as Array<TpMessage | undefined>;
        const messages = found
          .filter((m): m is TpMessage => !!m && m.className !== "MessageEmpty" && typeof m.id === "number")
          .map((m) => ({
            id: m.id!,
            views: num(m.views),
            forwards: num(m.forwards),
            reactions: m.reactions?.results ? m.reactions.results.reduce((a, r) => a + (num(r.count) ?? 0), 0) : null,
            replies: num(m.replies?.replies),
          }));
        const saved = client.session.save();
        return { messages, session: typeof saved === "string" ? saved : null };
      } finally {
        await client.destroy().catch(() => undefined);
      }
    },
  };
}

/** The test double (scripts/fake-telegram.mjs): the same answers over HTTP. */
export function httpFakePostsReader(base: string, f: typeof fetch = fetch): TelegramPostsReader {
  const root = base.replace(/\/+$/, "");
  return {
    kind: "fake",
    async read(input) {
      let body: { ok: boolean; error?: string; seconds?: number; messages?: TgMessageStats[] };
      try {
        const res = await f(`${root}/mtproto/bot${input.botToken}/messages?${new URLSearchParams({ chat: input.chatId, ids: input.ids.join(",") })}`, { signal: AbortSignal.timeout(20_000) });
        body = (await res.json()) as typeof body;
      } catch {
        throw new PublishError("retryable", "telegram_unreachable", "Couldn’t reach Telegram for the numbers.");
      }
      if (!body.ok) throw classifyStatsError(body.error ?? "UNKNOWN", body.seconds);
      return { messages: body.messages ?? [], session: null };
    },
  };
}

const messageIdsOf = (externalId: string, extra: Record<string, unknown>): number[] => {
  const ids = Array.isArray(extra.messageIds) ? extra.messageIds.map(Number).filter(Number.isFinite) : [];
  return ids.length ? ids : [Number(externalId)].filter(Number.isFinite);
};

export function telegramStats(reader: TelegramPostsReader | null): StatsReader<Tokens> {
  return {
    async posts(account, tokens, targets) {
      const chatType = account.platformMeta.chatType;
      const all = (note: string) => ({ reads: targets.map((t): StatRead => ({ id: t.id, metrics: {}, status: "unavailable", note })) });
      if (chatType === "group") return all("Telegram keeps post numbers for channels and supergroups, not basic groups.");
      if (!reader) return all("Set TELEGRAM_API_ID and TELEGRAM_API_HASH on the server to read Telegram views (see docs/platforms/analytics.md).");
      const want = targets.map((t) => ({ t, ids: messageIdsOf(t.externalId, t.ref.extra ?? {}) }));
      const ids = [...new Set(want.flatMap((w) => w.ids))].slice(0, 100);
      let got: Awaited<ReturnType<TelegramPostsReader["read"]>>;
      try {
        got = await reader.read({ botToken: tokens.botToken, chatId: account.externalId, session: tokens.mtprotoSession ?? null, ids });
      } catch (err) {
        if (err instanceof PublishError && err.errorClass === "permanent" && err.code !== "token_rejected") {
          return { reads: targets.map((t): StatRead => ({ id: t.id, metrics: {}, status: "error", note: err.message })) };
        }
        throw err;
      }
      const byId = new Map(got.messages.map((m) => [m.id, m]));
      const reads = want.map(({ t, ids: mine }): StatRead => {
        const ms = mine.map((i) => byId.get(i)).filter((m): m is TgMessageStats => !!m);
        if (!ms.length) return { id: t.id, metrics: {}, status: "unavailable", note: "This message was deleted from Telegram.", final: true };
        // An album is several messages: views are the most any of them has; reactions add up.
        const most = (k: "views" | "forwards" | "replies") => ms.reduce<number | null>((a, m) => (m[k] === null ? a : Math.max(a ?? 0, m[k]!)), null);
        const reactions = ms.reduce<number | null>((a, m) => (m.reactions === null ? a : (a ?? 0) + m.reactions), null);
        const views = most("views");
        return {
          id: t.id,
          metrics: { views, forwards: most("forwards"), reactions, comments: most("replies") },
          // Groups have no view counts: reactions and replies are all Telegram keeps there.
          status: views === null && chatType !== "channel" ? "partial" : "ok",
          note: views === null && chatType !== "channel" ? "Telegram counts views in channels only." : null,
        };
      });
      const session = got.session && got.session !== tokens.mtprotoSession ? got.session : null;
      return { reads, tokens: session ? { ...tokens, mtprotoSession: session } : undefined };
    },

    async followers(account, tokens, ctx) {
      const n = await telegramCall<number>({ base: ctx.apiBase ?? TELEGRAM_DEFAULT_BASE, token: tokens.botToken, method: "getChatMemberCount", body: { chat_id: account.externalId }, timeoutMs: 15_000, fetch: ctx.fetch });
      return num(n);
    },
  };
}
