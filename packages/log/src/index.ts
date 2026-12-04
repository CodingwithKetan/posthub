import { AsyncLocalStorage } from "node:async_hooks";
import pino, { type DestinationStream, type Logger } from "pino";

/**
 * Structured JSON logging with two guarantees:
 *  1. Every line logged inside withLogContext() carries its correlationId (per request / per job).
 *  2. Secrets never reach the output: keys that look secret are replaced, and token-shaped
 *     substrings are masked inside any string (messages, error text, URLs).
 */

export type LogContext = { correlationId: string; [key: string]: string | number | undefined };

const storage = new AsyncLocalStorage<LogContext>();

export function withLogContext<T>(ctx: LogContext, fn: () => T): T {
  const parent = storage.getStore();
  return storage.run({ ...parent, ...ctx }, fn);
}

export function getLogContext(): LogContext | undefined {
  return storage.getStore();
}

// ---------- scrubbing ----------
const REDACTED = "[redacted]";

const SECRET_KEY = /(token|tokens|secret|password|passwordhash|apikey|api_key|authorization|cookie|credentials?)$/i;
const SECRET_KEY_PREFIX = /^encrypted/i;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(?<!\d)\d{6,12}:[A-Za-z0-9_-]{30,}/g, REDACTED], // Telegram bot token (also inside api.telegram.org/bot<token>/ URLs)
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, `Bearer ${REDACTED}`],
  [/\bEAA[A-Za-z0-9]{20,}\b/g, REDACTED], // Meta access tokens
  [/\bya29\.[A-Za-z0-9._-]+/g, REDACTED], // Google access tokens
  [/\b1\/\/[A-Za-z0-9._-]{20,}/g, REDACTED], // Google refresh tokens
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, REDACTED], // OpenAI / Anthropic style keys
  [/\bAIza[A-Za-z0-9_-]{30,}/g, REDACTED], // Google API keys
  // Credentials as URL or form parameters, also when quoted in an error message ("… access_token=…").
  [/((?:[?&]|\b)(?:access_token|refresh_token|input_token|fb_exchange_token|appsecret_proof|token|key|api_key|client_secret|code)=)[^&\s"'”]+/gi, `$1${REDACTED}`],
];

export function scrubString(input: string): string {
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export function scrub(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[depth limit]";
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (value instanceof Error) {
    return { type: value.name, message: scrubString(value.message), stack: value.stack && scrubString(value.stack) };
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY.test(k) || SECRET_KEY_PREFIX.test(k) ? REDACTED : scrub(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function createLogger(options: { level?: string; name?: string } = {}, destination?: DestinationStream): Logger {
  return pino(
    {
      name: options.name,
      level: options.level ?? process.env.LOG_LEVEL ?? "info",
      base: { pid: process.pid },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: "msg",
      mixin: () => storage.getStore() ?? {},
      formatters: {
        level: (label) => ({ level: label }),
        log: (obj) => scrub(obj) as Record<string, unknown>,
      },
      hooks: {
        logMethod(args, method) {
          // Scrub interpolated message strings too: log.info("calling %s", url)
          const cleaned = args.map((a) => (typeof a === "string" ? scrubString(a) : a)) as typeof args;
          return method.apply(this, cleaned);
        },
      },
    },
    destination,
  );
}

export const logger = createLogger({ name: process.env.LOG_NAME ?? "posthub" });
export type { Logger };
