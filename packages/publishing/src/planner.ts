/**
 * Plan a publish: what blocks it, and for each account when it goes out, in which language,
 * and what to warn about. The same plan is shown in the dialog (dry run) and then saved, so
 * what people see is what happens. Validation happens here, before anything is queued.
 */
import {
  getAt,
  insidePostingWindow,
  YOUTUBE_LEAD_NOTE,
  youtubeJobUnits,
  youtubeQuotaDay,
  localDayBounds,
  localParts,
  packageLanguages,
  spreadOffsets,
  unreviewed,
  utmFor,
  zonedTimeToUtc,
  type AltTextPolicy,
  type PlatformId,
  type Provenance,
  type PublishWhen,
  type UtmSettings,
} from "@posthub/core";
import type { AccountDTO } from "@posthub/db";
import type { AdapterAccount, PublishAsset } from "./adapter";
import { canPublishTo, getAdapter, notYetMessage } from "./registry";

export type PlanItem = {
  accountId: string;
  platform: PlatformId;
  displayName: string;
  runAt: Date;
  offsetMs: number;
  /** YouTube: the video is uploaded early (at runAt) as private, and YouTube makes it public now. */
  publishAt: Date | null;
  language: string;
  notes: string[];
  warnings: string[];
  errors: string[];
};

export type Plan = { ok: boolean; blockers: string[]; scheduledAt: Date | null; items: PlanItem[] };

export type PlanInput = {
  pkg: Record<string, unknown>;
  draftPlatforms: PlatformId[];
  draftIssueCount: number;
  accountIds: string[];
  /** The workspace's accounts among accountIds (others are reported missing). */
  accounts: AccountDTO[];
  when: PublishWhen;
  spread: boolean;
  workspace: {
    timezone: string;
    jitterMinutes: { min: number; max: number };
    altTextPolicy: AltTextPolicy;
    /** AI-written fields must be reviewed first (default true). */
    requireAiReview?: boolean;
    utm?: UtmSettings;
  };
  /**
   * Rescheduling a post: each account keeps the spread offset it had (instead of new random ones),
   * and the daily limit doesn't count the post's own jobs.
   */
  fixedOffsets?: Record<string, number>;
  assets: Record<string, PublishAsset | undefined>;
  /** Jobs already planned for an account between two instants (for daily limits). */
  countJobs: (accountId: string, start: Date, end: Date) => Promise<number>;
  /** Checks the caller ran (banned claims, invented links…). */
  extraBlockers?: string[];
  /**
   * Whether platforms that download media themselves (Instagram) can reach this server's signed
   * media links. False on localhost without a tunnel. Undefined: not checked.
   */
  publicMedia?: boolean;
  /** Platforms whose app settings are missing on this server (e.g. no META_APP_ID). */
  unconfigured?: PlatformId[];
  /** Platform data of the chosen accounts (WhatsApp templates, Medium mode), by account id. */
  accountMeta?: Record<string, Record<string, unknown>>;
  /** Who the post's WhatsApp lists reach. Undefined: not checked. */
  whatsappAudience?: { reachable: number; total: number; optedOut: number; missing: number };
  /** The YouTube project's quota used today, and its limits. Undefined: not checked. */
  youtubeQuota?: { units: number; uploads: number; dailyUnits: number; dailyUploads: number };
  now?: Date;
  rand?: () => number;
};

export const toAdapterAccount = (a: AccountDTO, platformMeta: Record<string, unknown> = {}, utm?: UtmSettings): AdapterAccount => ({
  id: a.id,
  platform: a.platform,
  externalId: a.externalId,
  displayName: a.displayName,
  handle: a.handle,
  defaultLanguage: a.defaultLanguage,
  defaultHashtags: a.defaultHashtags,
  defaultSignature: a.defaultSignature,
  platformMeta,
  utm: utmFor(utm, a.platform, a),
});

/** AI-written fields with a value that nobody has read and accepted. */
export function unreviewedFields(pkg: Record<string, unknown>): string[] {
  const prov = (pkg.provenance ?? {}) as Provenance;
  return unreviewed(prov).filter((ptr) => {
    if (ptr.endsWith("/decorative") || ptr === "/disclosure/aiGenerated") return false;
    const v = getAt(pkg, ptr);
    return !(v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0));
  });
}

/** How early a scheduled public YouTube video is uploaded, so it's processed by its time. */
export const YOUTUBE_LEAD_MS = 2 * 3600_000;

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const describeWindows = (ws: AccountDTO["postingWindows"]) => ws.map((w) => `${w.days.map((d) => DAY_NAMES[d]).join(", ")} ${w.start}–${w.end}`).join("; ");

/** The next time after the account's full day: its first posting window, else the same clock time. */
function nextDayTime(after: Date, tz: string, windows: AccountDTO["postingWindows"], clock: string): Date {
  let day = localDayBounds(after, tz).end;
  for (let i = 0; i < 14; i++) {
    const { date, weekday } = localParts(day, tz);
    if (!windows.length) return zonedTimeToUtc(date, clock, tz);
    const w = windows.filter((x) => x.days.includes(weekday)).sort((a, b) => a.start.localeCompare(b.start))[0];
    if (w) return zonedTimeToUtc(date, w.start, tz);
    day = localDayBounds(day, tz).end;
  }
  return zonedTimeToUtc(localParts(day, tz).date, clock, tz);
}

export async function planPublish(input: PlanInput): Promise<Plan> {
  const now = input.now ?? new Date();
  const blockers = [...(input.extraBlockers ?? [])];

  if (input.draftIssueCount > 0) blockers.push(`The post has ${input.draftIssueCount} problem${input.draftIssueCount === 1 ? "" : "s"} to fix first.`);
  const pending = input.workspace.requireAiReview === false ? [] : unreviewedFields(input.pkg);
  if (pending.length) blockers.push(`${pending.length} AI-written field${pending.length === 1 ? " hasn’t" : "s haven’t"} been reviewed. Read each one and mark it as good, or edit it.`);

  let scheduledAt: Date | null = null;
  let base = now;
  if (input.when.kind === "at") {
    scheduledAt = zonedTimeToUtc(input.when.date, input.when.time, input.when.timezone);
    if (scheduledAt.getTime() < now.getTime() - 60_000) blockers.push("That time has already passed. Pick a later time, or publish now.");
    if (scheduledAt.getTime() > now.getTime() + 366 * 86_400_000) blockers.push("Schedule within the next year.");
    base = scheduledAt.getTime() < now.getTime() ? now : scheduledAt;
  }

  const byId = new Map(input.accounts.map((a) => [a.id, a]));
  const missing = input.accountIds.filter((id) => !byId.has(id));
  if (missing.length) blockers.push(`${missing.length === 1 ? "One account isn’t" : `${missing.length} accounts aren’t`} in this workspace any more.`);
  const chosen = input.accountIds.map((id) => byId.get(id)).filter((a): a is AccountDTO => !!a);
  if (!chosen.length) blockers.push("Pick at least one account.");

  const { primary, all } = packageLanguages(input.pkg);
  const offsets = input.fixedOffsets
    ? chosen.map((a) => input.fixedOffsets![a.id] ?? 0)
    : input.spread && chosen.length > 1
      ? spreadOffsets(chosen.length, input.workspace.jitterMinutes, input.rand)
      : chosen.map(() => 0);

  const items: PlanItem[] = [];
  // YouTube quota this plan would use today, on top of what's already spent.
  const ytToday = youtubeQuotaDay(now);
  let ytUnits = input.youtubeQuota?.units ?? 0;
  let ytUploads = input.youtubeQuota?.uploads ?? 0;
  for (const [i, a] of chosen.entries()) {
    const errors: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    const tz = a.timezone ?? input.workspace.timezone;

    if (!input.draftPlatforms.includes(a.platform)) errors.push("This post isn’t set up for this platform. Turn the platform on in the post first.");
    if (!canPublishTo(a.platform)) errors.push(notYetMessage(a.platform));
    if (a.isSample) errors.push("This is a sample account from the development seed. It can’t publish; connect a real one.");
    if (a.status === "expired" || a.status === "error") errors.push(`Reconnect this account first.${a.statusReason ? ` ${a.statusReason}` : ""}`);
    if (input.unconfigured?.includes(a.platform)) errors.push("This server isn’t set up for this platform yet (its app id and secret are missing).");
    if (a.platform === "instagram" && input.publicMedia === false) {
      errors.push("Instagram downloads photos and videos from a public https address, and this server has none. Start the tunnel (docker compose --profile tunnel up) or set MEDIA_PUBLIC_BASE_URL.");
    }

    let language = primary;
    if (a.defaultLanguage && a.defaultLanguage !== primary) {
      if (all.includes(a.defaultLanguage)) language = a.defaultLanguage;
      else warnings.push(`This account posts in ${a.defaultLanguage}, but the post has no ${a.defaultLanguage} version. It goes out in ${primary}.`);
    }

    const adapter = getAdapter(a.platform);
    if (adapter && !errors.length) {
      const findings = adapter.validate(input.pkg, toAdapterAccount(a, input.accountMeta?.[a.id] ?? {}, input.workspace.utm), { language, altPolicy: input.workspace.altTextPolicy, assets: input.assets, publishAt: scheduledAt });
      for (const f of findings) {
        if (f.severity === "error") errors.push(f.message);
        else if (f.severity === "warning") warnings.push(f.message);
      }
    }

    let offsetMs = offsets[i] ?? 0;
    let runAt = new Date(base.getTime() + offsetMs);
    if (offsetMs > 0) notes.push(`Goes out ${Math.round(offsetMs / 60_000) || "<1"} min after the first account, so the same text doesn’t land everywhere at once.`);

    if (a.dailyCap) {
      // Held to the next day while the account's day is full (Phase 1's promise for daily limits).
      for (let tries = 0; tries < 30; tries++) {
        const day = localDayBounds(runAt, tz);
        const n = await input.countJobs(a.id, day.start, day.end);
        if (n < a.dailyCap) break;
        const clock = localParts(new Date(base.getTime()), tz).time;
        const moved = new Date(nextDayTime(runAt, tz, a.postingWindows, clock).getTime() + offsetMs);
        if (tries === 0) notes.push(`Daily limit of ${a.dailyCap} reached on ${localParts(runAt, tz).date}, so it’s held to ${localParts(moved, tz).date} ${localParts(moved, tz).time}.`);
        runAt = moved;
      }
      offsetMs = runAt.getTime() - base.getTime();
    }

    if (!insidePostingWindow(runAt, tz, a.postingWindows)) warnings.push(`Outside this account’s posting hours (${describeWindows(a.postingWindows)}, ${tz}).`);

    if (a.platform === "whatsapp" && input.whatsappAudience) {
      const au = input.whatsappAudience;
      if (au.missing) errors.push(`${au.missing === 1 ? "One of the chosen contact lists was" : `${au.missing} of the chosen contact lists were`} deleted. Pick the lists again.`);
      if (au.reachable === 0) errors.push(au.total ? "Nobody to send to: everyone on the chosen lists has opted out." : "Nobody to send to: the chosen contact lists are empty.");
      else notes.push(`Goes to ${au.reachable.toLocaleString("en-US")} opted-in contact${au.reachable === 1 ? "" : "s"}${au.optedOut ? `; ${au.optedOut.toLocaleString("en-US")} who opted out are skipped` : ""}.`);
      if (chosen.filter((c) => c.platform === "whatsapp").length > 1) warnings.push("More than one WhatsApp number is picked: each sends to the same lists, so people get the message once from each number.");
    }
    if (a.platform === "medium" && (input.accountMeta?.[a.id]?.mode ?? "handoff") !== "api") {
      notes.push("No Medium API token: at the time, the post waits for you to paste it into Medium and share the story’s link.");
    }

    let publishAt: Date | null = null;
    if (a.platform === "youtube") {
      const yt = (f: string) => getAt(input.pkg, `/platformOverrides/youtube/${f}`);
      const privacy = (yt("privacyStatus") as string | undefined) ?? "private";
      // A scheduled public video: upload it up to 2 hours early as private, YouTube makes it public
      // on time (already processed). Unlisted and private videos simply go out at the time.
      if (privacy === "public" && yt("useNativeSchedule") !== false && runAt.getTime() - now.getTime() > 5 * 60_000) {
        publishAt = runAt;
        runAt = new Date(Math.max(now.getTime(), runAt.getTime() - YOUTUBE_LEAD_MS));
        notes.push(YOUTUBE_LEAD_NOTE);
      }
      if (input.youtubeQuota && youtubeQuotaDay(runAt) === ytToday) {
        const q = input.youtubeQuota;
        const captions = ((input.pkg.media ?? []) as Array<{ type?: string; captions?: unknown[] }>).find((m) => m.type === "video")?.captions?.length ?? 0;
        const need = youtubeJobUnits({ thumbnail: !!(yt("thumbnailAssetId") ?? ((input.pkg.media ?? []) as Array<{ thumbnailAssetId?: string }>).find((m) => m.thumbnailAssetId)), captions, playlists: ((yt("playlistIds") as string[] | undefined) ?? []).length });
        ytUnits += need;
        ytUploads += 1;
        if (ytUploads > q.dailyUploads || ytUnits > q.dailyUnits) {
          warnings.push(`The YouTube quota for today is used up (${Math.min(ytUploads - 1, q.dailyUploads)}/${q.dailyUploads} uploads, ${Math.max(0, ytUnits - need).toLocaleString("en-US")}/${q.dailyUnits.toLocaleString("en-US")} units). It waits and goes out after midnight Pacific Time.`);
        }
      }
    }

    items.push({ accountId: a.id, platform: a.platform, displayName: a.displayName, runAt, offsetMs, publishAt, language, notes, warnings: [...new Set(warnings)], errors: [...new Set(errors)] });
  }

  return { ok: blockers.length === 0 && items.length > 0 && items.every((x) => x.errors.length === 0), blockers, scheduledAt, items };
}
