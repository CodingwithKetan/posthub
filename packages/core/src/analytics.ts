/**
 * Analytics (Phase 11): what each published post did, each account's followers over time, and
 * clicks on PostHub's own short links. Pure code: the schedule for reading a post's numbers, the
 * metric names, the short-link settings and the analytics page's query.
 *
 * A metric is null when the platform doesn't give it (Medium gives nothing, Telegram has no
 * likes, a Facebook post without the insights permission has no views). Null is never shown as 0.
 */
import { z } from "zod";
import { PLATFORMS, type PlatformId } from "./platforms";
import { ObjectId } from "./primitives";

export const METRICS = ["views", "reach", "likes", "comments", "shares", "saves", "reactions", "forwards", "clicks"] as const;
export type MetricKey = (typeof METRICS)[number];
/** One post's numbers on one account. null: the platform doesn't give this one. */
export type Metrics = Record<MetricKey, number | null>;

export const EMPTY_METRICS: Metrics = Object.fromEntries(METRICS.map((m) => [m, null])) as Metrics;

export const METRIC_LABELS: Record<MetricKey, string> = {
  views: "Views",
  reach: "Reach",
  likes: "Likes",
  comments: "Comments",
  shares: "Shares",
  saves: "Saves",
  reactions: "Reactions",
  forwards: "Forwards",
  clicks: "Clicks on the platform",
};

/** Engagements: everything a person did with the post (not views or reach). Null when none is known. */
export function engagements(m: Partial<Metrics>): number | null {
  const parts = [m.likes, m.comments, m.shares, m.saves, m.reactions, m.forwards].filter((v): v is number => typeof v === "number");
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

/** Sum metric by metric; a metric stays null only when every post had it null. */
export function addMetrics(a: Partial<Metrics>, b: Partial<Metrics>): Metrics {
  const out = { ...EMPTY_METRICS };
  for (const k of METRICS) {
    const x = a[k] ?? null;
    const y = b[k] ?? null;
    out[k] = x === null && y === null ? null : (x ?? 0) + (y ?? 0);
  }
  return out;
}

export const STAT_STATUSES = ["pending", "ok", "partial", "unavailable", "error"] as const;
export type StatStatus = (typeof STAT_STATUSES)[number];

/**
 * When a post's numbers are read, counted from when it went out: soon after (first reactions),
 * the next day, then a few times as the numbers settle. After the last read they stay as they are.
 * Instagram Stories disappear after 24 hours and so do their numbers: read twice before that.
 */
export const STAT_SCHEDULE_MS = [1, 24, 72, 7 * 24, 30 * 24].map((h) => h * 3_600_000);
export const STORY_STAT_SCHEDULE_MS = [1, 20].map((h) => h * 3_600_000);

/** The next read after `fetches` reads, or null when the schedule is done. */
export function nextStatFetch(publishedAt: Date, fetches: number, kind: "post" | "story" = "post"): Date | null {
  const s = kind === "story" ? STORY_STAT_SCHEDULE_MS : STAT_SCHEDULE_MS;
  const at = s[fetches];
  return at === undefined ? null : new Date(publishedAt.getTime() + at);
}

/** Platforms PostHub reads post numbers for (WhatsApp's come from its own receipts; Medium has no stats API). */
export const STATS_PLATFORMS: readonly PlatformId[] = ["telegram", "facebook", "instagram", "linkedin", "youtube", "whatsapp"];
/** Platforms with a follower (or subscriber, or member) count. */
export const FOLLOWER_PLATFORMS: readonly PlatformId[] = ["telegram", "facebook", "instagram", "linkedin", "youtube"];

export const FOLLOWER_LABEL: Record<PlatformId, string> = {
  telegram: "Subscribers",
  facebook: "Followers",
  instagram: "Followers",
  linkedin: "Followers",
  youtube: "Subscribers",
  whatsapp: "Opted-in contacts",
  medium: "Followers",
};

// ---------- short links ----------

/**
 * Links in a post can go out as PostHub short links (<base>/l/<code>) that count a click and
 * redirect. Instagram is off by default: links in captions can't be tapped there.
 */
export const ShortLinkSettingsInput = z.object({
  enabled: z.boolean(),
  platforms: z.object(Object.fromEntries(PLATFORMS.map((p) => [p, z.boolean()])) as Record<PlatformId, z.ZodBoolean>),
});
export type ShortLinkSettings = z.infer<typeof ShortLinkSettingsInput>;

export const SHORT_LINK_DEFAULTS: ShortLinkSettings = {
  enabled: true,
  platforms: { telegram: true, facebook: true, instagram: false, linkedin: true, youtube: true, whatsapp: true, medium: true },
};

/** Whether links on this platform become short links. */
export function shortLinksOn(settings: Partial<ShortLinkSettings> | null | undefined, platform: PlatformId): boolean {
  const s = { ...SHORT_LINK_DEFAULTS, ...(settings ?? {}) };
  return s.enabled && (s.platforms?.[platform] ?? SHORT_LINK_DEFAULTS.platforms[platform]);
}

export const SHORT_CODE_RE = /^[A-Za-z0-9]{7}$/;

/**
 * Not a person: link-preview fetchers (Telegram, Facebook, LinkedIn, WhatsApp, Slack…), search
 * engines and scripts. Their requests are redirected like anyone's but not counted as clicks.
 */
export function isBotUserAgent(ua: string | null | undefined): boolean {
  if (!ua || ua.length < 8) return true;
  return /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|facebookcatalog|meta-externalagent|whatsapp|telegram|linkedin|embedly|vkshare|skypeuripreview|bitlybot|discord|slack|curl\/|wget\/|python-|go-http-client|okhttp|node-fetch|undici|axios|headless|lighthouse|pingdom|uptime/i.test(ua);
}

// ---------- the analytics page ----------

export const ANALYTICS_PERIODS = ["7d", "30d", "90d", "month"] as const;
export type AnalyticsPeriod = (typeof ANALYTICS_PERIODS)[number];

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12");

export const AnalyticsQuery = z.object({
  period: z.enum(ANALYTICS_PERIODS).default("30d"),
  /** With period=month: which month (in the workspace's time zone). Defaults to this month. */
  month: Month.optional(),
  platform: z.enum(PLATFORMS).optional(),
  accountId: ObjectId.optional(),
  /** An account group (a client). */
  groupId: ObjectId.optional(),
});
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>;

/** A month's first and last day ("2026-12" → ["2026-12-01", "2026-12-31"]). */
export function monthDays(month: string): [string, string] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [`${month}-01`, `${month}-${String(last).padStart(2, "0")}`];
}

/** The month before ("2026-01" → "2025-12"). */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** Days from first to last, inclusive ("YYYY-MM-DD"). */
export function daysBetween(first: string, last: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${last}T00:00:00Z`);
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= end && out.length < 400; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/**
 * True when an account was connected before PostHub asked for the stats permissions: its
 * numbers are partial until it is reconnected. Accounts without a recorded scope list say nothing.
 */
export function statsNeedReconnect(platform: PlatformId, scopes: readonly string[], linkedinKind?: "person" | "organization" | null): boolean {
  if (!scopes.length) return false;
  if (platform === "facebook") return !scopes.includes("read_insights");
  if (platform === "instagram") return !scopes.includes("instagram_manage_insights");
  // Only apps with the Community Management API (whose sign-in asks for r_basicprofile) can read them.
  if (platform === "linkedin" && linkedinKind === "person") return scopes.includes("r_basicprofile") && !scopes.includes("r_member_postAnalytics");
  return false;
}
