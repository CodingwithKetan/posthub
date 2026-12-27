/**
 * The stats runner (Phase 11). The worker calls it on a timer:
 *   readDueStats   posts whose next read is due, account by account (each read follows the
 *                  1 hour / 1 day / 3 days / 7 days / 30 days schedule; Stories 1 and 20 hours)
 *   readFollowers  every account's follower count, once a day (the workspace's day)
 * A read the worker loses is tried again 30 minutes later (claimDueStats leases them).
 * A platform that is slow, refusing, or rate-limiting only delays its own numbers.
 */
import { FOLLOWER_PLATFORMS, localParts, type PlatformId } from "@posthub/core";
import {
  accountsDueFollowers,
  backfillPostStats,
  claimDueStats,
  getWorkspace,
  saveFollowers,
  saveRefreshedTokens,
  saveStatResult,
  statsAccount,
  unsealAccountTokens,
  whatsappJobStats,
  type DueAccount,
} from "@posthub/db";
import { getEnv } from "@posthub/env";
import { logger } from "@posthub/log";
import { PublishError, type AdapterContext } from "../adapter";
import { facebookStats, instagramStats } from "../meta/stats";
import { linkedinStats } from "../linkedin/stats";
import { getAdapter } from "../registry";
import { httpFakePostsReader, mtprotoPostsReader, telegramStats, type TelegramPostsReader } from "../telegram/stats";
import { youtubeStats } from "../youtube/stats";
import type { StatsAccount, StatsReader } from "./types";

export * from "./types";
export type { TelegramPostsReader } from "../telegram/stats";

const log = logger.child({ component: "stats" });

export type StatsDeps = {
  ctx: AdapterContext;
  /** Telegram post numbers (MTProto). Null: Telegram posts show followers only. */
  telegram: TelegramPostsReader | null;
  now?: () => Date;
};

/** The Telegram reader this server uses: the test double when configured, else MTProto with the app id. */
export function telegramPostsReaderFromEnv(): TelegramPostsReader | null {
  const env = getEnv();
  if (env.TELEGRAM_MTPROTO_FAKE_BASE) return httpFakePostsReader(env.TELEGRAM_MTPROTO_FAKE_BASE);
  if (env.TELEGRAM_API_ID && env.TELEGRAM_API_HASH) return mtprotoPostsReader(Number(env.TELEGRAM_API_ID), env.TELEGRAM_API_HASH);
  return null;
}

function readerFor(platform: PlatformId, deps: StatsDeps): StatsReader<never> | null {
  switch (platform) {
    case "telegram":
      return telegramStats(deps.telegram) as StatsReader<never>;
    case "facebook":
      return facebookStats as StatsReader<never>;
    case "instagram":
      return instagramStats as StatsReader<never>;
    case "youtube":
      return youtubeStats as StatsReader<never>;
    case "linkedin":
      return linkedinStats as StatsReader<never>;
    default:
      return null;
  }
}

/** Stats reads leave this share of YouTube's daily quota to uploads. */
const YOUTUBE_STATS_SHARE = 0.8;

async function youtubeQuotaLeft(ctx: AdapterContext): Promise<boolean> {
  if (!ctx.quota || !ctx.google) return true;
  const used = await ctx.quota.today().catch(() => null);
  return !used || used.units < ctx.google.dailyUnits * YOUTUBE_STATS_SHARE;
}

/** Tokens for a read, renewed first where they're short-lived (YouTube, LinkedIn). */
async function tokensFor(group: { workspaceId: string; accountId: string; platform: PlatformId }, account: StatsAccount, ctx: AdapterContext) {
  let tokens = await unsealAccountTokens<Record<string, unknown>>(group.workspaceId, group.accountId);
  const adapter = getAdapter(group.platform);
  const fresh = adapter ? await adapter.refreshToken(account, tokens as never, ctx) : null;
  if (fresh) {
    tokens = fresh.tokens as Record<string, unknown>;
    await saveRefreshedTokens(group.workspaceId, group.accountId, tokens, fresh.expiresAt);
  }
  return tokens;
}

export type GroupOutcome = "read" | "stopped" | "deferred" | "failed";

/** One account's due posts. */
export async function readStatsGroup(group: DueAccount, deps: StatsDeps): Promise<GroupOutcome> {
  const now = deps.now ?? (() => new Date());
  const saveAll = async (r: { status: "ok" | "partial" | "unavailable" | "error"; note: string }, final = false) => {
    for (const s of group.stats) await saveStatResult(s.id, { metrics: {}, ...r }, now(), { final });
  };
  const account = await statsAccount(group.workspaceId, group.accountId);
  if (!account) {
    await saveAll({ status: "unavailable", note: "The account was disconnected: these are the last numbers read." }, true);
    return "stopped";
  }
  if (account.platformMeta.sample === true) {
    await saveAll({ status: "unavailable", note: "Sample account: no numbers." }, true);
    return "stopped";
  }

  // WhatsApp: PostHub's own delivery and read receipts.
  if (group.platform === "whatsapp") {
    const byJob = await whatsappJobStats(group.stats.map((s) => s.publishJobId));
    for (const s of group.stats) {
      const w = byJob[s.publishJobId];
      await saveStatResult(s.id, w ? { status: "ok", metrics: { reach: w.delivered + w.read, views: w.read }, note: null } : { status: "unavailable", metrics: {}, note: "No messages were sent." }, now());
    }
    return "read";
  }

  const reader = readerFor(group.platform, deps);
  if (!reader) {
    await saveAll({ status: "unavailable", note: "This platform doesn’t share post numbers." }, true);
    return "stopped";
  }
  if (account.status === "expired") {
    await saveAll({ status: "error", note: `Reconnect ${account.displayName}: its access expired, so its numbers can’t be read.` });
    return "failed";
  }
  if (group.platform === "youtube" && !(await youtubeQuotaLeft(deps.ctx))) return "deferred";

  try {
    const tokens = await tokensFor(group, account, deps.ctx);
    const answer = await reader.posts(account, tokens as never, group.stats, deps.ctx);
    const seen = new Set<string>();
    for (const r of answer.reads) {
      seen.add(r.id);
      await saveStatResult(r.id, { metrics: r.metrics, status: r.status, note: r.note ?? null }, now(), { final: r.final });
    }
    // A target the reader said nothing about: try at the next step of the schedule.
    for (const s of group.stats) if (!seen.has(s.id)) await saveStatResult(s.id, { metrics: {}, status: "error", note: "The platform didn’t answer for this post." }, now());
    if (answer.tokens) await saveRefreshedTokens(group.workspaceId, group.accountId, answer.tokens as Record<string, unknown>);
    log.info({ accountId: group.accountId, platform: group.platform, posts: group.stats.length }, "stats read");
    return "read";
  } catch (err) {
    if (err instanceof PublishError && err.errorClass === "retryable") {
      // Rate limits and outages: the lease brings these back in 30 minutes.
      log.warn({ accountId: group.accountId, platform: group.platform, code: err.code }, "stats read put off");
      return "deferred";
    }
    if (err instanceof PublishError) {
      log.warn({ accountId: group.accountId, platform: group.platform, code: err.code }, "stats read failed");
      await saveAll({ status: "error", note: err.message });
      return "failed";
    }
    log.error({ accountId: group.accountId, platform: group.platform, err }, "stats read crashed");
    await saveAll({ status: "error", note: "Something went wrong reading the numbers. They’re read again later." });
    return "failed";
  }
}

/** Every due read, two accounts at a time. */
export async function readDueStats(deps: StatsDeps, limit = 500): Promise<{ accounts: number; posts: number }> {
  const now = deps.now ?? (() => new Date());
  const groups = await claimDueStats(now(), limit);
  let i = 0;
  const work = async () => {
    while (i < groups.length) {
      const g = groups[i++]!;
      try {
        await readStatsGroup(g, deps);
      } catch (err) {
        log.error({ accountId: g.accountId, err }, "stats group failed");
      }
    }
  };
  await Promise.all([work(), work()]);
  return { accounts: groups.length, posts: groups.reduce((n, g) => n + g.stats.length, 0) };
}

/** Today's follower count for every account that hasn't one yet. */
export async function readFollowers(deps: StatsDeps): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const zones = new Map<string, string>();
  const dayFor = async (workspaceId: string) => {
    if (!zones.has(workspaceId)) zones.set(workspaceId, (await getWorkspace(workspaceId).catch(() => null))?.settings.timezone || "UTC");
    return localParts(now(), zones.get(workspaceId)!).date;
  };
  const due = await accountsDueFollowers(FOLLOWER_PLATFORMS, dayFor);
  let saved = 0;
  for (const a of due) {
    try {
      const account = await statsAccount(a.workspaceId, a.accountId);
      const reader = readerFor(a.platform, deps);
      if (!account || !reader) continue;
      if (a.platform === "youtube" && !(await youtubeQuotaLeft(deps.ctx))) continue;
      const tokens = await tokensFor(a, account, deps.ctx);
      const n = await reader.followers(account, tokens as never, deps.ctx);
      if (n === null) continue;
      await saveFollowers(a, a.day, n, now());
      saved++;
    } catch (err) {
      // Tried again next hour.
      if (err instanceof PublishError) log.warn({ accountId: a.accountId, platform: a.platform, code: err.code }, "follower count failed");
      else log.error({ accountId: a.accountId, err }, "follower count crashed");
    }
  }
  return saved;
}

/** Posts published before Analytics existed (or whose record couldn't be made) get one. */
export const backfillStats = (now = new Date()) => backfillPostStats(new Date(now.getTime() - 30 * 86_400_000));
