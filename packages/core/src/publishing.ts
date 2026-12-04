/**
 * Publishing vocabulary shared by the web app, the worker and the adapters: job and post states,
 * the publish request, time-zone arithmetic, the spread between accounts and retry backoff.
 * Pure functions only, so all of it is unit-tested without a database or a clock.
 */
import { z } from "zod";
import { ObjectId, TimeZone } from "./primitives";

// ---------- states ----------

/**
 * One PublishJob per (post × account).
 *   awaiting_approval  the post waits for an approver
 *   scheduled          waiting for its time
 *   queued             handed to the queue (the worker hasn't started it)
 *   publishing         the worker is talking to the platform
 *   retrying           a retryable error; waiting for the next attempt
 *   published          the platform confirmed it
 *   failed             a permanent error, or retries ran out
 *   needs_verification the request may or may not have reached the platform; a person decides
 *   canceled           stopped before it was sent
 */
export const JOB_STATUSES = ["awaiting_approval", "scheduled", "queued", "publishing", "retrying", "published", "failed", "needs_verification", "canceled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const POST_STATUSES = ["pending_approval", "scheduled", "publishing", "published", "partially_published", "failed", "needs_verification", "canceled"] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

/**
 * retryable  nothing was posted and trying again may work (rate limit, 5xx, network down)
 * permanent  trying again won't help (bad token, content refused, file too big)
 * ambiguous  the request may have been posted (timeout after sending). Never retried automatically.
 */
export const ERROR_CLASSES = ["retryable", "permanent", "ambiguous"] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];

/** Jobs the worker may still act on. */
export const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["scheduled", "queued", "publishing", "retrying"];
/** Jobs nobody has tried to send yet: these can be canceled or taken back to drafts safely. */
export const UNSTARTED_JOB_STATUSES: readonly JobStatus[] = ["awaiting_approval", "scheduled", "canceled"];

/** One post's state, from its jobs' states. Order matters: the first rule that matches wins. */
export function postStatusFrom(statuses: readonly JobStatus[]): PostStatus {
  const live: JobStatus[] = statuses.filter((s) => s !== "canceled");
  if (!live.length) return "canceled";
  if (live.includes("awaiting_approval")) return "pending_approval";
  const has = (s: JobStatus) => live.includes(s);
  if (live.some((s) => ACTIVE_JOB_STATUSES.includes(s))) {
    const started = live.some((s) => s !== "scheduled");
    return started ? "publishing" : "scheduled";
  }
  if (has("needs_verification")) return "needs_verification";
  if (has("failed")) return has("published") ? "partially_published" : "failed";
  return "published";
}

// ---------- retry policy ----------

export const MAX_PUBLISH_ATTEMPTS = 5;

/** 1 min, 4 min, 16 min, 1 h: exponential with ±20% jitter so many failures don't retry together. */
export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(60_000 * 4 ** Math.max(0, attempt - 1), 3_600_000);
  return Math.round(base * (0.8 + rand() * 0.4));
}

// ---------- time zones ----------

const partsIn = (d: Date, tz: string) => {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: +p.year!, mo: +p.month!, d: +p.day!, h: +p.hour!, mi: +p.minute!, s: +p.second!, wd: p.weekday! };
};

/** The zone's offset from UTC at that instant, in minutes. */
export function zoneOffsetMinutes(at: Date, tz: string): number {
  const p = partsIn(at, tz);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/**
 * A wall-clock time in a zone → the instant. For a time skipped by a DST jump it moves forward
 * (02:30 on a spring-forward night is 03:30); for a repeated time it takes the first one.
 */
export function zonedTimeToUtc(date: string, time: string, tz: string): Date {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const tm = /^(\d{2}):(\d{2})$/.exec(time);
  if (!dm || !tm) throw new Error("Expected YYYY-MM-DD and HH:mm");
  const wall = Date.UTC(+dm[1]!, +dm[2]! - 1, +dm[3]!, +tm[1]!, +tm[2]!);
  // The zone's offsets half a day either side (zones change offset at most once a day).
  const before = wall - zoneOffsetMinutes(new Date(wall - 43_200_000), tz) * 60_000;
  const after = wall - zoneOffsetMinutes(new Date(wall + 43_200_000), tz) * 60_000;
  const reads = (t: number) => {
    const l = localParts(new Date(t), tz);
    return l.date === date && l.time === time;
  };
  const valid = [before, after].filter(reads);
  if (valid.length) return new Date(Math.min(...valid));
  // Skipped by a forward jump: the old offset lands just after the jump.
  return new Date(before);
}

/** The instant as wall-clock date and time in a zone. */
export function localParts(at: Date, tz: string): { date: string; time: string; weekday: number } {
  const p = partsIn(at, tz);
  const pad = (n: number) => String(n).padStart(2, "0");
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.wd);
  return { date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.mi)}`, weekday };
}

/** Start and end (exclusive) of the local day that contains `at`. */
export function localDayBounds(at: Date, tz: string): { start: Date; end: Date } {
  const { date } = localParts(at, tz);
  const start = zonedTimeToUtc(date, "00:00", tz);
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const end = zonedTimeToUtc(next.toISOString().slice(0, 10), "00:00", tz);
  return { start, end };
}

/** Is this instant inside one of the account's posting windows? No windows means always. */
export function insidePostingWindow(at: Date, tz: string, windows: ReadonlyArray<{ days: number[]; start: string; end: string }>): boolean {
  if (!windows.length) return true;
  const { time, weekday } = localParts(at, tz);
  return windows.some((w) => w.days.includes(weekday) && time >= w.start && time < w.end);
}

// ---------- spread across accounts ----------

/**
 * Offsets (ms) so the same text doesn't land on many accounts in the same instant: the first
 * account goes at the chosen time, each other one a random min…max minutes later, and no two
 * within 30 seconds of each other.
 */
export function spreadOffsets(count: number, minutes: { min: number; max: number }, rand: () => number = Math.random): number[] {
  if (count <= 0) return [];
  const out = [0];
  const lo = minutes.min * 60_000;
  const hi = Math.max(lo, minutes.max * 60_000);
  for (let i = 1; i < count; i++) {
    let v = Math.round(lo + rand() * (hi - lo));
    for (let tries = 0; tries < 20 && out.some((o) => Math.abs(o - v) < 30_000); tries++) v = Math.round(lo + rand() * (hi - lo));
    while (out.some((o) => Math.abs(o - v) < 30_000)) v += 30_000; // range too small: push later
    out.push(v);
  }
  return out;
}

// ---------- the publish request ----------

export const PublishWhen = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("now") }),
  z.object({
    kind: z.literal("at"),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time"),
    timezone: TimeZone,
  }),
]);
export type PublishWhen = z.infer<typeof PublishWhen>;

export const PublishInput = z.object({
  draftId: ObjectId,
  accountIds: z
    .array(ObjectId)
    .min(1, "Pick at least one account")
    .max(50, "At most 50 accounts per post")
    .transform((ids) => [...new Set(ids)]),
  when: PublishWhen,
  /** Spread accounts over the workspace's delay range. Ignored with one account. */
  spread: z.boolean().default(true),
  /** Set by the browser once per dialog, so a double click or a retried request makes one post. */
  requestId: z.uuid(),
  /** Check everything and return the plan, without creating anything. */
  dryRun: z.boolean().default(false),
});
export type PublishInput = z.infer<typeof PublishInput>;

export const ResolveJobInput = z.object({
  outcome: z.enum(["posted", "not_posted"]),
  url: z.url({ protocol: /^https?$/ }).max(500).optional(),
});
export type ResolveJobInput = z.infer<typeof ResolveJobInput>;

export const SendBackInput = z.object({ note: z.string().trim().max(500).default("") });

/** Move a scheduled post (calendar drag, or "Move…"): the new time for its first account. */
export const RescheduleInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time"),
  timezone: TimeZone,
  /** Only check (for the calendar's "is this a good place?" before dropping). */
  dryRun: z.boolean().default(false),
});
export type RescheduleInput = z.infer<typeof RescheduleInput>;

/** A comment on a post (approvers and editors talking about it). */
export const PostCommentInput = z.object({ body: z.string().trim().min(1, "Write something").max(2000, "At most 2,000 characters") });

export const TelegramConnectInput = z.object({
  botToken: z
    .string()
    .trim()
    .regex(/^\d{6,12}:[A-Za-z0-9_-]{30,}$/, "That doesn’t look like a bot token. It looks like 123456789:AAH…, from @BotFather."),
  chat: z
    .string()
    .trim()
    .min(2, "Enter the channel’s @username or chat ID")
    .max(200)
    .transform(normalizeTelegramChat)
    .refine((c) => c !== null, "Use the channel’s @username, its t.me link, or a chat ID like -1001234567890")
    .transform((c) => c!),
});
export type TelegramConnectInput = z.infer<typeof TelegramConnectInput>;

/** The Pages and Instagram accounts picked after "Continue with Facebook". */
export const MetaConnectInput = z.object({
  pendingId: z.string().regex(/^[a-f0-9]{24}$/, "This sign-in has expired. Start again."),
  picks: z
    .array(z.object({ platform: z.enum(["facebook", "instagram"]), externalId: z.string().regex(/^\d{1,30}$/) }))
    .min(1, "Pick at least one Page or Instagram account")
    .max(100),
});
export type MetaConnectInput = z.infer<typeof MetaConnectInput>;

export const LinkedInConnectInput = z.object({
  pendingId: z.string().regex(/^[a-f0-9]{24}$/, "This sign-in has expired. Start again."),
  picks: z
    .array(z.object({ kind: z.enum(["person", "organization"]), externalId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }))
    .min(1, "Pick your profile or at least one Page")
    .max(100),
});
export type LinkedInConnectInput = z.infer<typeof LinkedInConnectInput>;

/** "@name", "t.me/name", "https://t.me/name" or a numeric id → what the Bot API takes. */
export function normalizeTelegramChat(raw: string): string | null {
  const s = raw.trim();
  if (/^-?\d{5,20}$/.test(s)) return s;
  const m = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i.exec(s) ?? /^@?([A-Za-z][A-Za-z0-9_]{3,31})$/.exec(s);
  return m ? `@${m[1]}` : null;
}

// ---------- YouTube quota ----------
// The YouTube Data API gives each Google Cloud project two daily allowances, shared by every
// channel connected through it: 100 uploads (videos.insert), and 10,000 units for every other
// call. Both reset at midnight Pacific Time. Every call costs at least 1 unit, even a failed one.
export const YOUTUBE_QUOTA_ZONE = "America/Los_Angeles";
export const YOUTUBE_COST = { read: 1, thumbnail: 50, caption: 400, playlistItem: 50 } as const;

/** The quota day (Pacific date, YYYY-MM-DD) a moment belongs to. */
export const youtubeQuotaDay = (at: Date) => localParts(at, YOUTUBE_QUOTA_ZONE).date;

/** When the quota day containing `at` ends. */
export const youtubeQuotaResetsAt = (at: Date) => localDayBounds(at, YOUTUBE_QUOTA_ZONE).end;

/** Units one upload is expected to use besides the upload itself (checks, thumbnail, captions, playlists). */
export function youtubeJobUnits(o: { thumbnail: boolean; captions: number; playlists: number }): number {
  // Status checks while YouTube processes the video: a few, at 1 unit each.
  return 10 + (o.thumbnail ? YOUTUBE_COST.thumbnail : 0) + o.captions * YOUTUBE_COST.caption + o.playlists * YOUTUBE_COST.playlistItem;
}

/** The plan's note for a scheduled public YouTube video (the post page shows it in the status line instead). */
export const YOUTUBE_LEAD_NOTE = "Uploaded ahead of time as private; YouTube makes it public at the scheduled time.";

// ---------- Phase 7 ----------

/** WhatsApp Cloud API: a System User token, the business number's id and its WhatsApp Business Account id. */
export const WhatsAppConnectInput = z.object({
  accessToken: z
    .string()
    .trim()
    .min(50, "That looks too short for an access token. Copy the System User token from Business Settings.")
    .max(1000)
    .regex(/^[A-Za-z0-9_-]+$/, "An access token is letters and digits only, with no spaces."),
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, "The phone number ID is digits only. It’s in WhatsApp Manager → API setup, not the phone number itself."),
  wabaId: z.string().trim().regex(/^\d{5,30}$/, "The WhatsApp Business Account ID is digits only."),
});
export type WhatsAppConnectInput = z.infer<typeof WhatsAppConnectInput>;

/** Medium: the profile, and an integration token if the account still has one. */
export const MediumConnectInput = z.object({
  profile: z
    .string()
    .trim()
    .max(200)
    .transform(normalizeMediumProfile)
    .refine((p) => p !== null, "Use the profile’s @username or its medium.com link")
    .transform((p) => p!),
  token: z
    .string()
    .trim()
    .max(200)
    .refine((t) => t === "" || /^[A-Za-z0-9]{20,100}$/.test(t), "An integration token is letters and digits only.")
    .optional()
    .transform((t) => t || undefined),
});
export type MediumConnectInput = z.infer<typeof MediumConnectInput>;

/** "@name", "medium.com/@name", "https://name.medium.com" → "@name". */
export function normalizeMediumProfile(raw: string): string | null {
  const s = raw.trim().replace(/\/+$/, "");
  const m =
    /^(?:https?:\/\/)?(?:www\.)?medium\.com\/@([A-Za-z0-9._-]{1,50})$/i.exec(s) ??
    /^(?:https?:\/\/)?([A-Za-z0-9-]{1,50})\.medium\.com$/i.exec(s) ??
    /^@?([A-Za-z0-9._-]{1,50})$/.exec(s);
  return m ? `@${m[1]}` : null;
}

/** A hand-off job (Medium without a token) is done: the person pasted the story's link. */
export const CompleteHandoffInput = z.object({
  url: z
    .url({ protocol: /^https$/, error: "Paste the story’s https link" })
    .max(500)
    .refine((u) => /^https:\/\/([a-z0-9-]+\.)*medium\.com\//i.test(u) || !/medium\.com/i.test(u), "That isn’t a Medium story link"),
});
export type CompleteHandoffInput = z.infer<typeof CompleteHandoffInput>;

/** Lead code of a job waiting for a person to post it by hand (Medium without a token). */
export const HANDOFF_CODE = "handoff";
