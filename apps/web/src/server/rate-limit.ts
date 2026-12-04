import "server-only";
import { AppError } from "@posthub/core";
import { logger } from "@posthub/log";
import { getRedis } from "./redis";

export type RateLimit = { name: string; limit: number; windowSec: number };

/**
 * Fixed-window counter in Redis. Simple and predictable; good enough to stop brute force
 * and runaway scripts. If Redis is unreachable we allow the request and log it: an outage
 * of the limiter should not take the app down.
 */
export async function assertRateLimit(rl: RateLimit, subject: string): Promise<void> {
  const windowStart = Math.floor(Date.now() / 1000 / rl.windowSec);
  const key = `rl:${rl.name}:${subject}:${windowStart}`;
  let count: number;
  try {
    const res = await getRedis().multi().incr(key).expire(key, rl.windowSec, "NX").exec();
    count = Number(res?.[0]?.[1] ?? 0);
  } catch (err) {
    logger.error({ err, limiter: rl.name }, "rate limiter unavailable, allowing request");
    return;
  }
  if (count > rl.limit) {
    const minutes = Math.max(1, Math.ceil(rl.windowSec / 60));
    throw new AppError("rate_limited", `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, 429);
  }
}

export function clientIp(headers: Headers | Record<string, string | string[] | undefined>): string {
  const get = (k: string) => (headers instanceof Headers ? headers.get(k) : ([headers[k]].flat()[0] ?? null));
  // Only the first hop: set by our own reverse proxy in production.
  return get("x-forwarded-for")?.split(",")[0]?.trim() || get("x-real-ip") || "unknown";
}
