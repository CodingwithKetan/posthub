/**
 * Zod schemas for every API input in Phase 1. Shared by route handlers (server-side
 * validation, the one that counts) and forms (early feedback).
 */
import { z } from "zod";
import { Email, LanguageTag, ObjectId, TimeZone } from "./primitives";
import { ROLES } from "./rbac";
import { AccountUtmInput, UtmSettingsInput } from "./utm";
import { ShortLinkSettingsInput } from "./analytics";

const Hashtag = z
  .string()
  .trim()
  .transform((s) => s.replace(/^#+/, ""))
  .pipe(z.string().regex(/^[\p{L}\p{M}\p{N}_]{1,100}$/u, "Hashtags use letters, numbers and _ only"));

const dedupe = <T extends string>(items: T[]) => {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = i.toLocaleLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

// ---------- auth ----------
export const SignUpInput = z.object({
  name: z.string().trim().min(1, "Enter your name").max(80),
  email: Email,
  password: z.string().min(10, "Use at least 10 characters").max(200),
});
export type SignUpInput = z.infer<typeof SignUpInput>;

/** Usernames are optional; lowercase letters, digits, dot, dash and underscore. */
export const Username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/, "Use 2–32 letters, digits, dots, dashes or underscores");

/** `login` is an email address or a username; the repo decides which by the "@". */
export const SignInInput = z.object({
  login: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(200),
});

// ---------- accounts ----------
export const ACCOUNT_STATUSES = ["active", "expiring", "expired", "error"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM");

export const PostingWindow = z
  .object({
    days: z.array(z.int().min(0).max(6)).min(1).max(7), // 0 = Sunday
    start: HHMM,
    end: HHMM,
  })
  .refine((w) => w.start < w.end, { message: "End time must be after start time", path: ["end"] })
  .transform((w) => ({ ...w, days: [...new Set(w.days)].sort() }));
export type PostingWindow = z.infer<typeof PostingWindow>;

const Label = z.string().trim().min(1).max(32);

export const AccountSettingsInput = z
  .object({
    displayName: z.string().trim().min(1).max(120),
    labels: z.array(Label).max(20).transform(dedupe),
    defaultLanguage: LanguageTag.nullable(),
    defaultTags: z.array(z.string().trim().min(1).max(50)).max(30).transform(dedupe),
    defaultHashtags: z.array(Hashtag).max(30).transform(dedupe),
    defaultSignature: z.string().max(500),
    timezone: TimeZone.nullable(),
    postingWindows: z.array(PostingWindow).max(14),
    dailyCap: z.int().min(1).max(500).nullable(),
    /** UTM overrides for this account's links (empty fields use the workspace's). */
    utm: AccountUtmInput,
  })
  .partial();
export type AccountSettingsInput = z.infer<typeof AccountSettingsInput>;

export const AccountGroupInput = z.object({
  name: z.string().trim().min(1, "Name the group").max(80),
  description: z.string().trim().max(200).default(""),
  accountIds: z
    .array(ObjectId)
    .max(500)
    .transform((ids) => [...new Set(ids)]),
});
export type AccountGroupInput = z.infer<typeof AccountGroupInput>;

// ---------- workspace ----------
export const WorkspaceSettingsInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    timezone: TimeZone,
    requireApproval: z.boolean(),
    /** Every AI-written field must be read and accepted before publishing (the brief's review toggle). */
    requireAiReview: z.boolean(),
    utm: UtmSettingsInput,
    /** PostHub short links that count clicks (see analytics.ts). */
    shortLinks: ShortLinkSettingsInput,
    altTextPolicy: z.enum(["block", "warn"]),
    stripMediaMetadata: z.boolean(),
    jitterMinutes: z
      .object({ min: z.int().min(0).max(120), max: z.int().min(0).max(120) })
      .refine((j) => j.min <= j.max, { message: "Minimum can’t be more than maximum", path: ["max"] }),
  })
  .partial();
export type WorkspaceSettingsInput = z.infer<typeof WorkspaceSettingsInput>;

export const AddMemberInput = z.object({ email: Email, role: z.enum(ROLES) });
export const ChangeRoleInput = z.object({ role: z.enum(ROLES) });
