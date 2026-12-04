import "server-only";
import { createHash } from "node:crypto";
import { AppError, invalid } from "@posthub/core";
import { logger } from "@posthub/log";
import { SafeFetchError, checkPublicUrl, fetchPagePreview, type LinkPreview } from "@posthub/publishing";
import { getRedis } from "./redis";

/**
 * Open Graph preview of a link: what Facebook, LinkedIn, Telegram and WhatsApp show under a post.
 * The fetch itself, and its server-side request forgery guards, live in @posthub/publishing
 * (net/safe-fetch.ts), shared with the worker. Here: a Redis cache, 6 hours (failures 10 minutes).
 */
export type { LinkPreview };
export { isPublicAddress, parseHead } from "@posthub/publishing";

export async function fetchLinkPreview(raw: string): Promise<LinkPreview> {
  let u: URL;
  try {
    u = checkPublicUrl(raw.trim());
  } catch (err) {
    // Refused before any network access: a user-facing 400, never cached.
    if (err instanceof SafeFetchError) throw invalid(err.message);
    throw err;
  }
  const cacheKey = `og:${createHash("sha256").update(u.toString()).digest("hex")}`;
  const redis = getRedis();
  const cached = await redis.get(cacheKey).catch(() => null);
  if (cached) {
    const c = JSON.parse(cached) as { ok: true; preview: LinkPreview } | { ok: false; message: string };
    if (c.ok) return c.preview;
    throw invalid(c.message);
  }
  try {
    const preview = await fetchPagePreview(u.toString());
    await redis.set(cacheKey, JSON.stringify({ ok: true, preview }), "EX", 6 * 3600).catch(() => undefined);
    return preview;
  } catch (err) {
    const message = err instanceof SafeFetchError ? err.message : "The page couldn't be reached.";
    if (!(err instanceof SafeFetchError)) logger.warn({ err: err instanceof Error ? err.message : String(err) }, "link preview failed");
    await redis.set(cacheKey, JSON.stringify({ ok: false, message }), "EX", 600).catch(() => undefined);
    if (err instanceof AppError) throw err;
    throw invalid(message);
  }
}
