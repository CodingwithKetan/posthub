/**
 * Member lists of the workspace's own Telegram groups (Phase 10).
 *
 * The Bot API can't list members, so this uses Telegram's client API (MTProto, through teleproto)
 * logged in as the SAME bot the group is connected with. Telegram only lets an admin list a group's
 * members (channels.getParticipants answers CHAT_ADMIN_REQUIRED otherwise), and PostHub checks
 * that the bot is an admin through the Bot API before it starts. So a list can only be read for a
 * group the workspace connected and its bot administers.
 *
 * What comes back is what Telegram shows an admin bot: id, name, @username, role, join date, and a
 * phone number only when the member's own privacy settings show it (rarely, for a bot).
 *
 * The MTProto session (an auth key for the bot) is kept sealed with the account's other tokens, so
 * the bot doesn't log in again on every read (Telegram rate-limits bot logins).
 */
import type { MemberRole } from "@posthub/core";
import { PublishError } from "../adapter";
import { telegramCall } from "./api";

export type ReadMember = {
  userId: string;
  firstName: string;
  lastName: string;
  username: string | null;
  phone: string | null;
  isBot: boolean;
  isPremium: boolean;
  isDeleted: boolean;
  role: MemberRole;
  joinedAt: Date | null;
};

export type ReadInput = {
  botToken: string;
  /** The Bot API chat id: -100… for supergroups, -… for basic groups. */
  chatId: string;
  /** A saved MTProto session for this bot, if any. */
  session?: string | null;
};

export type ReadResult = {
  /** Members Telegram says the group has (null if it didn't say). */
  total: number | null;
  /** How many were handed to onBatch. */
  read: number;
  /** The session to keep for next time (MTProto only). */
  session?: string | null;
};

export interface MembersReader {
  readonly kind: "mtproto" | "fake";
  read(input: ReadInput, onBatch: (rows: ReadMember[]) => Promise<void>): Promise<ReadResult>;
}

const BATCH = 200;

/** Telegram's error names, in words for the Members page. */
export function classifyMembersError(name: string, seconds?: number): PublishError {
  const n = name.toUpperCase();
  if (n.startsWith("FLOOD_WAIT") || n === "FLOOD") {
    const s = seconds ?? (Number(/(\d+)/.exec(n)?.[1]) || 60);
    return new PublishError("retryable", "flood_wait", `Telegram asked to wait ${s >= 120 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`} before reading this group again.`, { retryAfterMs: s * 1000 });
  }
  if (n === "CHAT_ADMIN_REQUIRED") return new PublishError("permanent", "not_admin", "The bot must be an admin of this group to read its members. Make it an admin, then try again.");
  if (n === "CHANNEL_PRIVATE" || n === "CHAT_ID_INVALID" || n === "PEER_ID_INVALID" || n === "CHANNEL_INVALID") return new PublishError("permanent", "not_in_group", "The bot isn’t in this group any more, or Telegram can’t find the group. Add the bot back and reconnect.");
  if (n === "ACCESS_TOKEN_INVALID" || n === "ACCESS_TOKEN_EXPIRED" || n === "AUTH_KEY_UNREGISTERED" || n === "USER_DEACTIVATED" || n === "BOT_METHOD_INVALID") return new PublishError("permanent", "token_rejected", "Telegram didn’t accept the bot for this. If the token was changed in @BotFather, reconnect the group.");
  if (n === "API_ID_INVALID" || n === "API_ID_PUBLISHED_FLOOD") return new PublishError("permanent", "not_configured", "Telegram rejected this server’s TELEGRAM_API_ID / TELEGRAM_API_HASH. Check them at my.telegram.org.");
  if (n === "CHANNEL_MONOFORUM_UNSUPPORTED") return new PublishError("permanent", "unsupported", "Telegram doesn’t list members for this kind of chat.");
  return new PublishError("retryable", "telegram_error", `Telegram couldn’t list the members just now (${name}). Try again later.`);
}

/** Before anything else: the bot must still be an admin (or the owner) of the group. */
export async function checkBotIsAdmin(base: string, botToken: string, chatId: string, f: typeof fetch): Promise<void> {
  const call = <T>(method: string, body: Record<string, unknown>) => telegramCall<T>({ base, token: botToken, method, body, timeoutMs: 15_000, fetch: f });
  let me: { id: number; username?: string };
  let member: { status: string };
  try {
    me = await call<{ id: number; username?: string }>("getMe", {});
    member = await call<{ status: string }>("getChatMember", { chat_id: chatId, user_id: me.id });
  } catch (err) {
    if (err instanceof PublishError) {
      if (err.code === "token_rejected") throw new PublishError("permanent", "token_rejected", "Telegram didn’t accept the bot token. Reconnect the group.");
      if (/chat not found|not a member|kicked/i.test(err.message) || err.code === "no_rights") throw classifyMembersError("CHANNEL_PRIVATE");
    }
    throw err;
  }
  if (member.status !== "administrator" && member.status !== "creator") {
    throw new PublishError("permanent", "not_admin", `@${me.username ?? "The bot"} isn’t an admin of this group, so PostHub won’t read its members. Make it an admin (no extra rights needed), then try again.`);
  }
}

// ---------- MTProto (teleproto) ----------

type TpUser = { id: { toString(): string }; firstName?: string; lastName?: string; username?: string; usernames?: Array<{ username: string; active?: boolean }>; phone?: string; bot?: boolean; premium?: boolean; deleted?: boolean; participant?: { className?: string; date?: number } };

export function roleOf(className: string | undefined): MemberRole {
  switch (className) {
    case "ChannelParticipantCreator":
    case "ChatParticipantCreator":
      return "creator";
    case "ChannelParticipantAdmin":
    case "ChatParticipantAdmin":
      return "admin";
    case "ChannelParticipantBanned":
      return "restricted";
    default:
      return "member";
  }
}

export function memberFromTelegram(u: TpUser): ReadMember {
  const username = u.username ?? u.usernames?.find((x) => x.active !== false)?.username ?? null;
  const date = u.participant?.date;
  return {
    userId: u.id.toString(),
    firstName: (u.firstName ?? "").slice(0, 128),
    lastName: (u.lastName ?? "").slice(0, 128),
    username,
    phone: u.phone ? `+${u.phone.replace(/^\+/, "")}` : null,
    isBot: !!u.bot,
    isPremium: !!u.premium,
    isDeleted: !!u.deleted,
    role: roleOf(u.participant?.className),
    joinedAt: date ? new Date(date * 1000) : null,
  };
}

export function mtprotoReader(apiId: number, apiHash: string): MembersReader {
  return {
    kind: "mtproto",
    async read(input, onBatch) {
      // Loaded here so the web app and tests that never read members don't load it.
      const { TelegramClient, sessions, Logger, errors, helpers } = await import("teleproto");
      const client = new TelegramClient(new sessions.StringSession(input.session ?? ""), apiId, apiHash, {
        connectionRetries: 3,
        // Waits up to a minute are slept through; longer ones come back as FLOOD_WAIT.
        floodSleepThreshold: 60,
        // Silent: its log lines can carry request details. Errors come back as exceptions.
        baseLogger: new Logger("none" as ConstructorParameters<typeof Logger>[0]),
        autoReconnect: false,
      });
      const fail = (err: unknown): never => {
        if (err instanceof PublishError) throw err;
        if (err instanceof errors.FloodWaitError) throw classifyMembersError("FLOOD_WAIT", err.seconds);
        if (err instanceof errors.RPCError) throw classifyMembersError(err.errorMessage);
        throw new PublishError("retryable", "telegram_unreachable", "Couldn’t reach Telegram to read the members. Try again in a minute.");
      };
      try {
        await client.start({ botAuthToken: input.botToken }).catch(fail);
        const peer = await client.getInputEntity(helpers.returnBigInt(input.chatId)).catch(fail);
        let total: number | null = null;
        let read = 0;
        let batch: ReadMember[] = [];
        const iter = client.iterParticipants(peer, { showTotal: true });
        try {
          for await (const u of iter) {
            total ??= (iter as unknown as { total?: number }).total ?? null;
            batch.push(memberFromTelegram(u as unknown as TpUser));
            if (batch.length >= BATCH) {
              await onBatch(batch);
              read += batch.length;
              batch = [];
            }
          }
        } catch (err) {
          fail(err);
        }
        if (batch.length) {
          await onBatch(batch);
          read += batch.length;
        }
        total ??= (iter as unknown as { total?: number }).total || null;
        const saved = client.session.save();
        return { total, read, session: typeof saved === "string" ? saved : null };
      } finally {
        await client.destroy().catch(() => undefined);
      }
    },
  };
}

// ---------- the test double (scripts/fake-telegram.mjs) ----------

type FakePage = { ok: boolean; error?: string; seconds?: number; total?: number; users?: Array<Omit<ReadMember, "joinedAt"> & { joinedAt: string | null }> };

/** Reads over HTTP from the fake Telegram server, with the same paging and errors. */
export function httpFakeReader(base: string, f: typeof fetch = fetch): MembersReader {
  const root = base.replace(/\/+$/, "");
  return {
    kind: "fake",
    async read(input, onBatch) {
      let offset = 0;
      let total: number | null = null;
      let read = 0;
      for (;;) {
        const u = `${root}/mtproto/bot${input.botToken}/participants?${new URLSearchParams({ chat: input.chatId, offset: String(offset), limit: String(BATCH) })}`;
        let page: FakePage;
        try {
          const res = await f(u, { signal: AbortSignal.timeout(20_000) });
          page = (await res.json()) as FakePage;
        } catch {
          throw new PublishError("retryable", "telegram_unreachable", "Couldn’t reach Telegram to read the members. Try again in a minute.");
        }
        if (!page.ok) throw classifyMembersError(page.error ?? "UNKNOWN", page.seconds);
        total = page.total ?? total;
        const rows = (page.users ?? []).map((x) => ({ ...x, joinedAt: x.joinedAt ? new Date(x.joinedAt) : null }));
        if (!rows.length) break;
        await onBatch(rows);
        read += rows.length;
        offset += rows.length;
      }
      return { total, read, session: null };
    },
  };
}
