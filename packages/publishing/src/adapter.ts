/**
 * The platform adapter contract. Core code (planner, processor, worker, web routes) only ever
 * talks to adapters through this interface and the registry, so adding a platform means adding a
 * folder here and one line in registry.ts, nothing else.
 *
 * Adapters never invent content: `transform` turns the Content Package (via renderPost, the same
 * function previews and checks use) into the platform's request, and nothing more.
 */
import type { AltTextPolicy, ErrorClass, Finding, PlatformId, UtmRender } from "@posthub/core";

/** What an adapter may know about an account. Never tokens: those are passed separately. */
export type AdapterAccount = {
  id: string;
  platform: PlatformId;
  externalId: string;
  displayName: string;
  handle: string | null;
  defaultLanguage: string | null;
  defaultHashtags: string[];
  defaultSignature: string;
  platformMeta: Record<string, unknown>;
  /** UTM parameters for links to the workspace's own domains (null: none), from utmFor(). */
  utm?: UtmRender | null;
  /** Swaps a link for a PostHub short link that counts clicks (null: links stay as they are). */
  shortLink?: ((url: string) => string) | null;
};

/** A stored media file and its per-platform copies (server-side shape: includes storage keys). */
export type PublishAsset = {
  id: string;
  kind: "image" | "video" | "caption";
  status: "processing" | "ready" | "failed";
  /** The stored original (caption files are uploaded as they are). */
  storageKey?: string;
  mimeType: string;
  sizeBytes: number;
  format?: string;
  video?: { videoCodec?: string; audioCodec?: string | null; fps?: number; container?: string; bitrateKbps?: number; durationSec?: number } | null;
  variants: Array<{ key: string; status: "pending" | "processing" | "ready" | "failed"; storageKey: string | null; mimeType: string | null; width: number | null; height: number | null; error: string | null }>;
};

export type AdapterContext = {
  /** Injected so tests can stand in for the platform's HTTP API. */
  fetch: typeof fetch;
  /** Reads a stored file (a platform copy) for upload. */
  readMedia: (storageKey: string) => Promise<Buffer>;
  /** The same file as a file-backed Blob (big videos aren't read into memory). Optional. */
  openMedia?: (storageKey: string, mimeType: string) => Promise<Blob>;
  /** Base URL of the Telegram Bot API (self-hosted Bot API server, tests). */
  apiBase?: string;
  /** Meta Graph API settings (Facebook Pages and Instagram). */
  meta?: MetaConfig;
  /**
   * A public, expiring link to a platform copy of a media file, for platforms that download media
   * themselves (Instagram). Null when there is no internet-reachable address (localhost, no tunnel).
   */
  publicMediaUrl?: (assetId: string, variant: string) => Promise<string | null>;
  /** Waits between polls of a platform's processing status; tests make it instant. */
  sleep?: (ms: number) => Promise<void>;
  /** Google / YouTube settings. */
  google?: GoogleConfig;
  /** The YouTube project quota: what's spent today, and recording each call's cost. */
  quota?: QuotaMeter;
  /** WhatsApp Cloud API settings, and the contact store it sends to. */
  whatsapp?: { config: WhatsAppConfig; store?: WhatsAppStore };
  /** Medium API settings. */
  medium?: { apiBase: string };
  /** LinkedIn settings. */
  linkedin?: LinkedInConfig;
  /**
   * A link's Open Graph preview and the image it names, fetched with SSRF guards (net/safe-fetch).
   * LinkedIn builds no link card itself, so its adapter reads them when posting.
   */
  linkPreview?: (url: string) => Promise<{ title: string; description: string; image: string | null }>;
  fetchImage?: (url: string) => Promise<{ bytes: Buffer; mimeType: string }>;
  /** Where short links live (<base>/l/<code>): SHORT_LINK_BASE_URL, else APP_URL. None: no short links. */
  shortLinkBase?: string;
};

export type LinkedInConfig = {
  /** Where the browser signs in (www.linkedin.com). */
  authBase: string;
  /** The token endpoint's host (www.linkedin.com). */
  tokenBase: string;
  /** The REST API (api.linkedin.com). */
  apiBase: string;
  /** LinkedIn-Version header, YYYYMM. */
  version: string;
  clientId?: string;
  clientSecret?: string;
  /** The app has the Community Management API: also offer Company Pages. */
  pages: boolean;
  /** Overrides the scopes asked for (rarely needed). */
  scopes?: string[];
  /** Video upload: how long one attempt uploads before handing the worker back. Tests make it small. */
  uploadSliceMs?: number;
};

export type WhatsAppConfig = { apiBase: string; version: string };

export type WaRecipient = { id: string; phone: string; name: string };
export type WaSettle = { status: "accepted"; wamid: string; waId?: string | null } | { status: "failed"; code: string; message: string } | { status: "unconfirmed"; message: string };
export type WaStats = { total: number; sending: number; accepted: number; sent: number; delivered: number; read: number; failed: number; unconfirmed: number };

/**
 * Where WhatsApp sending keeps its per-recipient records (Mongo in the app, memory in tests).
 * `claim` writes a record before the request and returns false if one exists: that is what makes
 * a retried job skip everyone already sent to.
 */
export type WhatsAppStore = {
  recipients(workspaceId: string, listIds: string[], afterId: string | null, limit: number): Promise<WaRecipient[]>;
  claim(m: { workspaceId: string; jobId: string; postId: string; accountId: string; contactId: string; to: string }): Promise<boolean>;
  settle(jobId: string, contactId: string, r: WaSettle): Promise<void>;
  release(jobId: string, contactId: string): Promise<void>;
  interrupted(jobId: string): Promise<number>;
  stats(jobId: string): Promise<WaStats>;
  optOut(contactId: string): Promise<void>;
};

export type GoogleConfig = {
  authBase: string;
  tokenBase: string;
  apiBase: string;
  clientId?: string;
  clientSecret?: string;
  dailyUnits: number;
  dailyUploads: number;
  /** Upload chunk size (a multiple of 256 KiB). Tests make it small. */
  chunkBytes?: number;
};

export type QuotaMeter = {
  today(): Promise<{ units: number; uploads: number }>;
  spend(units: number, uploads?: number): Promise<void>;
};

export type MetaConfig = {
  graphBase: string;
  videoBase: string;
  oauthBase: string;
  version: string;
  appId?: string;
  appSecret?: string;
};

/**
 * Steps of a multi-step publish already done, kept on the job across attempts. An adapter saves
 * each step as it completes, so a retry resumes (and can check whether the last step happened)
 * instead of starting over.
 */
export type JobProgress = {
  state: Record<string, unknown>;
  save(patch: Record<string, unknown>): Promise<void>;
  /** The job being published, for adapters that keep their own records per job (WhatsApp recipients). */
  job?: { id: string; postId: string; workspaceId: string };
};

/** For tests and single-step adapters: progress that lives only in memory. */
export const memoryProgress = (state: Record<string, unknown> = {}, job?: JobProgress["job"]): JobProgress => ({
  state,
  job,
  save: async (patch) => {
    Object.assign(state, patch);
  },
});

export type Limits = {
  /** Gap kept between two posts to the same account. */
  minIntervalMs: number;
  /** How long one publish request may take before it counts as "no answer". */
  publishTimeoutMs: number;
};

/** `notes`: it went out, but not exactly as planned (e.g. the first comment failed). */
export type PublishResult = { externalId: string; url: string | null; extra?: Record<string, unknown>; notes?: string[] };

/**
 * `expiresAt`: when the stored access stops working (null: it doesn't expire). The health check
 * turns a date within a week into "Expires soon".
 */
export type HealthResult =
  | { ok: true; scopes?: string[]; expiresAt?: Date | null; /** Fresh platform data to store (WhatsApp templates). */ meta?: Record<string, unknown> }
  | { ok: false; reason: string }
  | { ok: null; reason: string };

export type ConnectedAccount = {
  externalId: string;
  displayName: string;
  handle: string | null;
  tokens: Record<string, unknown>;
  tokenExpiresAt: Date | null;
  scopes: string[];
  platformMeta: Record<string, unknown>;
};

/**
 * A publish failure, already classified. `accountProblem` means the account itself is broken
 * (token rejected, bot removed): the account is flagged so the UI asks for a reconnect.
 */
export class PublishError extends Error {
  readonly errorClass: ErrorClass;
  readonly code: string;
  readonly retryAfterMs?: number;
  /** False for waiting that isn't a real attempt (media still being made). */
  readonly countsAsAttempt: boolean;
  readonly accountProblem?: string;
  /** Platform copies that must be made before this can go out. */
  readonly needsVariants?: Array<{ assetId: string; variant: string }>;
  constructor(
    errorClass: ErrorClass,
    code: string,
    message: string,
    opts: { retryAfterMs?: number; countsAsAttempt?: boolean; accountProblem?: string; needsVariants?: Array<{ assetId: string; variant: string }> } = {},
  ) {
    super(message);
    this.name = "PublishError";
    this.errorClass = errorClass;
    this.code = code;
    this.retryAfterMs = opts.retryAfterMs;
    this.countsAsAttempt = opts.countsAsAttempt ?? true;
    this.accountProblem = opts.accountProblem;
    this.needsVariants = opts.needsVariants;
  }
}

export type ValidateOptions = {
  language: string;
  altPolicy: AltTextPolicy;
  assets: Record<string, PublishAsset | undefined>;
  /** When the platform should make the post public itself (YouTube's scheduled publishing). */
  publishAt?: Date | null;
};

export interface PlatformAdapter<Payload = unknown, Tokens = Record<string, unknown>> {
  readonly platform: PlatformId;
  getLimits(): Limits;
  /** Checks for this account (the account's signature and hashtags count). Errors block publishing. */
  validate(pkg: unknown, account: AdapterAccount, opts: ValidateOptions): Finding[];
  /** Package → request. Throws PublishError when media isn't ready or can't be used. */
  transform(pkg: unknown, account: AdapterAccount, opts: ValidateOptions): Payload;
  /**
   * Send it. Must throw PublishError, classified: retryable only if nothing can have been
   * posted; ambiguous if it might have been. The idempotency key goes to the platform where the
   * API takes one, and into logs either way.
   */
  publish(payload: Payload, account: AdapterAccount, tokens: Tokens, idempotencyKey: string, ctx: AdapterContext, progress: JobProgress): Promise<PublishResult>;
  /** Is the stored credential still good, and does it still have the rights it needs? */
  verify(account: AdapterAccount, tokens: Tokens, ctx: AdapterContext): Promise<HealthResult>;
  /** Renew a token before it expires. Null when the platform's tokens don't expire. */
  refreshToken(account: AdapterAccount, tokens: Tokens, ctx: AdapterContext): Promise<{ tokens: Tokens; expiresAt: Date | null } | null>;
}
