import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { parseKeys } from "@posthub/crypto";
import { getEnv } from "@posthub/env";

/**
 * Public, expiring links to one platform copy of one media file. Instagram (and Medium) fetch
 * media by URL, so these must work without a session. The link names the asset and the variant,
 * expires (1 hour by default), and carries an HMAC over both plus the expiry.
 *
 * The signing key is derived (HKDF) from the primary encryption key with its own label, so no
 * extra secret is needed and it can't be used to decrypt anything. Rotating the encryption key
 * invalidates outstanding links, which is fine for links that live an hour.
 * Originals are never served by these links; only variants, which never carry metadata.
 */
const MAX_TTL_SEC = 7 * 24 * 3600;

let cachedKey: Buffer | undefined;
function signingKey(): Buffer {
  if (cachedKey) return cachedKey;
  const env = getEnv();
  const master = parseKeys(env.ENCRYPTION_KEYS).get(env.ENCRYPTION_PRIMARY_KEY_ID);
  if (!master) throw new Error("Primary encryption key missing");
  cachedKey = Buffer.from(hkdfSync("sha256", master, "posthub", "media-url-signing-v1", 32));
  return cachedKey;
}

const mac = (assetId: string, variant: string, exp: number) => createHmac("sha256", signingKey()).update(`${assetId}\n${variant}\n${exp}`).digest("base64url");

export function publicMediaBase(): string {
  const env = getEnv();
  return (env.MEDIA_PUBLIC_BASE_URL ?? env.APP_URL).replace(/\/+$/, "");
}

/**
 * The base the outside world can reach. With a Cloudflare quick tunnel, its random hostname is
 * read from cloudflared's metrics server (cached for a minute); otherwise the configured base.
 */
let tunnelCache: { base: string | null; at: number } | undefined;
export async function resolvePublicMediaBase(fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<string> {
  const env = getEnv();
  if (env.MEDIA_TUNNEL_METRICS_URL) {
    if (!tunnelCache || now - tunnelCache.at > 60_000) {
      let base: string | null = null;
      try {
        const res = await fetchImpl(`${env.MEDIA_TUNNEL_METRICS_URL.replace(/\/+$/, "")}/quicktunnel`, { signal: AbortSignal.timeout(3_000) });
        const host = ((await res.json()) as { hostname?: string }).hostname;
        if (host && /^[a-z0-9.-]+$/i.test(host)) base = `https://${host}`;
      } catch {
        base = null;
      }
      tunnelCache = { base, at: now };
    }
    if (tunnelCache.base) return tunnelCache.base;
  }
  return publicMediaBase();
}

/**
 * Where platforms should download media from, and whether they can. A tunnel, or a
 * MEDIA_PUBLIC_BASE_URL someone set on purpose, is trusted; the APP_URL fallback only counts when
 * it's a public https address (so a localhost setup says "start the tunnel" instead of failing
 * later at Instagram).
 */
export async function publicMediaTarget(fetchImpl: typeof fetch = fetch): Promise<{ base: string; reachable: boolean }> {
  const env = getEnv();
  const base = await resolvePublicMediaBase(fetchImpl);
  if (env.MEDIA_TUNNEL_METRICS_URL && tunnelCache?.base === base) return { base, reachable: true };
  if (env.MEDIA_PUBLIC_BASE_URL) return { base, reachable: true };
  return { base, reachable: isInternetReachable(base) };
}

/** True when a base URL could be fetched by a server on the internet (https, not a local name). */
export function isInternetReachable(base: string): boolean {
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".")) return false;
  if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(h) || h.startsWith("[")) return false;
  return true;
}

export function signedMediaUrl(assetId: string, variant: string, ttlSec = 3600, now = Date.now(), base = publicMediaBase()): { url: string; expiresAt: Date } {
  const exp = Math.floor(now / 1000) + Math.min(Math.max(60, ttlSec), MAX_TTL_SEC);
  const url = `${base.replace(/\/+$/, "")}/m/${assetId}/${encodeURIComponent(variant)}?e=${exp}&s=${mac(assetId, variant, exp)}`;
  return { url, expiresAt: new Date(exp * 1000) };
}

export function verifyMediaSignature(assetId: string, variant: string, e: string | null, s: string | null, now = Date.now()): boolean {
  if (!e || !s || !/^\d{9,11}$/.test(e) || !/^[A-Za-z0-9_-]{43}$/.test(s)) return false;
  const exp = Number(e);
  const nowSec = Math.floor(now / 1000);
  if (exp < nowSec || exp > nowSec + MAX_TTL_SEC) return false;
  const want = Buffer.from(mac(assetId, variant, exp));
  const got = Buffer.from(s);
  return want.length === got.length && timingSafeEqual(want, got);
}
