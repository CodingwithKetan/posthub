import { z } from "zod";

/**
 * Server-side environment. Parsed lazily (first call to getEnv) so that `next build`
 * does not need production secrets, and parsed once so every process fails fast
 * with one readable error listing every missing/invalid variable.
 */
const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

export const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

  APP_URL: z.url(),
  APP_TIMEZONE: z.string().default("Asia/Kolkata"),

  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, "must start with mongodb:// or mongodb+srv://"),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, "must start with redis:// or rediss://"),

  NEXTAUTH_URL: z.url(),
  NEXTAUTH_SECRET: z.string().min(32, "must be at least 32 characters (openssl rand -base64 32)"),
  ALLOW_SIGNUP: bool.default(true),

  // "k1:<base64 32 bytes>,k2:<base64 32 bytes>". Old keys stay listed until re-encryption finishes.
  ENCRYPTION_KEYS: z.string().min(1),
  ENCRYPTION_PRIMARY_KEY_ID: z.string().regex(/^[a-z0-9]{1,16}$/),

  // Uploaded and AI-made media. "local" = a directory on disk (a Docker volume in compose).
  // An S3/R2 driver can be added behind the same interface (choice parked for now).
  STORAGE_DRIVER: z.enum(["local"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().min(1).default("./data/media"),
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(500).default(20),
  UPLOAD_VIDEO_MAX_MB: z.coerce.number().int().min(1).max(20_480).default(2048),
  // Base for signed public media links (Instagram and Medium fetch media by URL). Defaults to
  // APP_URL; set it to a tunnel (e.g. https://abc.ngrok.app) when developing on localhost.
  MEDIA_PUBLIC_BASE_URL: z.url().optional(),
  // Where PostHub's short links point (<base>/l/<code>): they count a click, then redirect. A short
  // domain of your own reads best; it must reach the web app. Defaults to APP_URL.
  SHORT_LINK_BASE_URL: z.url().optional(),
  // Parallel media jobs per worker. Video encoding uses every core, so 1 is usually right.
  MEDIA_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),

  // Publishing. Jobs in flight at once per worker (each account still gets one at a time).
  PUBLISH_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  // Telegram Bot API server. Change it only for a self-hosted Bot API server or the test double.
  TELEGRAM_API_BASE: z.url().default("https://api.telegram.org"),
  // Group member lists and channel post views use Telegram's client API (MTProto) with the
  // account's own bot, which needs an app id from my.telegram.org. Without them PostHub says what to set.
  TELEGRAM_API_ID: z.string().regex(/^\d{3,12}$/, "the numeric api_id from my.telegram.org").optional(),
  TELEGRAM_API_HASH: z.string().regex(/^[a-f0-9]{32}$/, "the 32-character api_hash from my.telegram.org").optional(),
  // Test double only (scripts/fake-telegram.mjs): read member lists and post views over HTTP instead of MTProto.
  TELEGRAM_MTPROTO_FAKE_BASE: z.url().optional(),

  // Meta (Facebook Pages + Instagram via Facebook Login). Without an app id and secret the
  // "Continue with Facebook" button explains what to set instead of starting a sign-in.
  META_APP_ID: z.string().regex(/^\d{5,20}$/, "the numeric App ID from developers.facebook.com").optional(),
  META_APP_SECRET: z.string().regex(/^[a-f0-9]{32}$/, "the 32-character App Secret").optional(),
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d$/, "like v25.0").default("v25.0"),
  // Change these only for the test double (scripts/fake-meta.mjs).
  META_GRAPH_BASE: z.url().default("https://graph.facebook.com"),
  META_GRAPH_VIDEO_BASE: z.url().default("https://graph-video.facebook.com"),
  META_OAUTH_BASE: z.url().default("https://www.facebook.com"),

  // Google (YouTube). Without a client id and secret "Continue with Google" explains what to set.
  GOOGLE_CLIENT_ID: z.string().regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, "the OAuth client ID, ending in .apps.googleusercontent.com").optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(10, "the OAuth client secret").optional(),
  // The Google Cloud project's YouTube quota (raise these only after Google grants more).
  YOUTUBE_DAILY_UNITS: z.coerce.number().int().min(100).default(10_000),
  YOUTUBE_DAILY_UPLOADS: z.coerce.number().int().min(1).default(100),
  // Change these only for the test double (scripts/fake-youtube.mjs).
  GOOGLE_AUTH_BASE: z.url().default("https://accounts.google.com"),
  GOOGLE_TOKEN_BASE: z.url().default("https://oauth2.googleapis.com"),
  YOUTUBE_API_BASE: z.url().default("https://www.googleapis.com"),

  // LinkedIn. Without a client id and secret "Continue with LinkedIn" explains what to set.
  // LINKEDIN_PAGES: the app has LinkedIn's Community Management API, so sign-in also asks for the
  // Company Pages the person administers. Without it only the person's own profile is offered.
  LINKEDIN_CLIENT_ID: z.string().regex(/^[A-Za-z0-9]{8,30}$/, "the Client ID from the app's Auth tab").optional(),
  LINKEDIN_CLIENT_SECRET: z.string().min(10, "the Primary Client Secret from the app's Auth tab").optional(),
  LINKEDIN_PAGES: bool.default(false),
  // The Marketing API version sent with every call (YYYYMM). LinkedIn supports each for a year.
  LINKEDIN_VERSION: z.string().regex(/^20\d{4}$/, "like 202611").default("202611"),
  // Change these only for the test double (scripts/fake-linkedin.mjs).
  LINKEDIN_AUTH_BASE: z.url().default("https://www.linkedin.com"),
  LINKEDIN_TOKEN_BASE: z.url().default("https://www.linkedin.com"),
  LINKEDIN_API_BASE: z.url().default("https://api.linkedin.com"),

  // WhatsApp Cloud API. Tokens are pasted per business number in the app; these are server-wide.
  // The webhook (delivery receipts, STOP replies) needs a verify token you make up, and the
  // App Secret of the Meta app the WhatsApp number belongs to (falls back to META_APP_SECRET).
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: z.string().min(16, "at least 16 characters; make up a random string").optional(),
  WHATSAPP_APP_SECRET: z.string().regex(/^[a-f0-9]{32}$/, "the 32-character App Secret").optional(),
  WHATSAPP_GRAPH_VERSION: z.string().regex(/^v\d+\.\d$/, "like v25.0").optional(),
  // Change these only for test doubles (scripts/fake-whatsapp.mjs, scripts/fake-medium.mjs).
  WHATSAPP_API_BASE: z.url().default("https://graph.facebook.com"),
  MEDIUM_API_BASE: z.url().default("https://api.medium.com/v1"),

  // A Cloudflare quick tunnel's metrics address (docker compose --profile tunnel). When set, the
  // public media base is read from it, so the random trycloudflare.com name needs no copying.
  MEDIA_TUNNEL_METRICS_URL: z.url().optional(),
  // Port of the worker's public media server (only signed media links, nothing else). 0 = off.
  PUBLIC_MEDIA_PORT: z.coerce.number().int().min(0).max(65535).default(0),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | undefined;

export function parseEnv(source: Record<string, string | undefined>): Env {
  // An empty value (`FOO=` in .env, or `${FOO:-}` in compose) means "not set".
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const result = EnvSchema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join("\n")}\nSee .env.example.`);
  }
  return result.data;
}

export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
