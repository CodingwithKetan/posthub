/**
 * Reading post numbers and follower counts back from a platform (Phase 11 Analytics). One reader
 * per platform, next to its adapter. Readers only read: nothing here can post or change anything.
 */
import type { Metrics } from "@posthub/core";
import type { DueStat } from "@posthub/db";
import type { AdapterAccount, AdapterContext } from "../adapter";

/** The account as a reader sees it: the adapter's view plus the rights it was granted. */
export type StatsAccount = AdapterAccount & { scopes: string[] };

export type StatRead = {
  /** The PostStat id this answers. */
  id: string;
  metrics: Partial<Metrics>;
  status: "ok" | "partial" | "unavailable" | "error";
  note?: string | null;
  /** No more reads: the post is gone from the platform. */
  final?: boolean;
};

export type StatsAnswer<Tokens> = {
  reads: StatRead[];
  /** Tokens to keep (Telegram's MTProto session). */
  tokens?: Tokens;
};

export interface StatsReader<Tokens = Record<string, unknown>> {
  /** Every target belongs to `account`. The answer has one read per target it could say anything about. */
  posts(account: StatsAccount, tokens: Tokens, targets: DueStat[], ctx: AdapterContext): Promise<StatsAnswer<Tokens>>;
  /** Followers (subscribers, members) now, or null when the platform won't say. */
  followers(account: StatsAccount, tokens: Tokens, ctx: AdapterContext): Promise<number | null>;
}

/** Said when an account was connected before PostHub asked for the stats permission. */
export const RECONNECT_NOTE = "Reconnect this account to see all its numbers.";

export const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
