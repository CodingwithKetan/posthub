import "server-only";
import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import net, { type LookupFunction } from "node:net";
import { Parser } from "htmlparser2";
import { AppError, invalid } from "@posthub/core";
import { logger } from "@posthub/log";
import { getRedis } from "./redis";

/**
 * Open Graph preview of a link: what Facebook, Telegram and WhatsApp show under a post.
 *
 * Fetching a URL someone typed is a server-side request forgery risk, so:
 *  - http/https on the default ports only, no credentials in the URL
 *  - every DNS answer is checked against private, loopback, link-local, CGNAT, multicast and
 *    reserved ranges (v4 and v6, including v4-mapped/NAT64), and the connection goes to the
 *    address that was checked, so DNS rebinding can't swap it afterwards
 *  - redirects are followed by hand (max 3), each one checked again
 *  - 6 s total, 512 KB read at most, HTML only, no cookies sent
 * Results are cached in Redis for 6 hours (failures for 10 minutes).
 */
export type LinkPreview = {
  url: string;
  title: string;
  description: string;
  image: string | null;
  siteName: string;
  domain: string;
};

const blocked = new net.BlockList();
for (const [net4, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net4, prefix, "ipv4");
for (const [net6, prefix] of [
  ["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["2001:db8::", 32], ["100::", 64], ["2001::", 23],
] as const) blocked.addSubnet(net6, prefix, "ipv6");

/** True when the address is somewhere a public website can be. */
export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family !== 6) return false;
  const lower = address.toLowerCase();
  // v4 inside v6 (::ffff:a.b.c.d, NAT64 64:ff9b::a.b.c.d): judge the v4 part.
  const embedded = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (embedded) return isPublicAddress(embedded[1]!);
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const a = parseInt(hex[1]!, 16);
    const b = parseInt(hex[2]!, 16);
    return isPublicAddress(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
  }
  return !blocked.check(address, "ipv6");
}

class PreviewError extends Error {}

const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, family: options.family ?? 0 }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = addresses as Array<{ address: string; family: number }>;
    // Every answer must be public: one private record is enough to refuse.
    if (!list.length || list.some((a) => !isPublicAddress(a.address))) return callback(new PreviewError("That address isn't on the public internet."), "", 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new PreviewError("That isn't a valid link.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new PreviewError("Only http and https links have previews.");
  if (u.username || u.password) throw new PreviewError("Links with a username or password aren't fetched.");
  if (u.port && !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443"))) throw new PreviewError("Only links on the standard ports are fetched.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !isPublicAddress(host)) throw new PreviewError("That address isn't on the public internet.");
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new PreviewError("That address isn't on the public internet.");
  return u;
}

const MAX_BYTES = 512 * 1024;
const UA = "Mozilla/5.0 (compatible; PostHubLinkPreview/1.0)";

function getOnce(u: URL, deadline: number): Promise<{ status: number; location?: string; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      u,
      {
        method: "GET",
        lookup: safeLookup,
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml", "accept-encoding": "identity", "accept-language": "en,*;q=0.5" },
        timeout: Math.max(500, deadline - Date.now()),
      },
      (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers["content-type"] ?? "");
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location, contentType, body: Buffer.alloc(0) });
        }
        if (status !== 200) {
          res.resume();
          return reject(new PreviewError(`The page answered ${status}.`));
        }
        if (!/^(text\/html|application\/xhtml\+xml)/i.test(contentType)) {
          res.resume();
          return reject(new PreviewError("That link isn't a web page."));
        }
        const chunks: Buffer[] = [];
        let n = 0;
        res.on("data", (c: Buffer) => {
          n += c.length;
          chunks.push(c);
          // The <head> is near the top; stop reading once there's enough.
          if (n >= MAX_BYTES) res.destroy();
        });
        res.on("close", () => resolve({ status, contentType, body: Buffer.concat(chunks).subarray(0, MAX_BYTES) }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new PreviewError("The page took too long to answer.")));
    req.on("error", (e) => reject(e instanceof PreviewError ? e : new PreviewError("The page couldn't be reached.")));
    req.end();
  });
}

function decodeBody(body: Buffer, contentType: string): string {
  const cs = /charset=([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase() ?? "utf-8";
  try {
    return new TextDecoder(cs, { fatal: false }).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

/** Reads <head> metadata with a real HTML parser and stops at <body>. */
export function parseHead(html: string, base: URL): Omit<LinkPreview, "url" | "domain"> {
  const meta: Record<string, string> = {};
  let title = "";
  let inTitle = false;
  let done = false;
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (done) return;
        if (name === "body") done = true;
        if (name === "title") inTitle = true;
        if (name === "meta") {
          const key = (attrs.property ?? attrs.name ?? "").toLowerCase().trim();
          if (key && attrs.content !== undefined && !(key in meta)) meta[key] = attrs.content.trim();
        }
      },
      ontext(t) {
        if (inTitle && !done) title += t;
      },
      onclosetag(name) {
        if (name === "title") inTitle = false;
        if (name === "head") done = true;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  let image: string | null = null;
  const rawImage = meta["og:image:secure_url"] || meta["og:image"] || meta["og:image:url"] || meta["twitter:image"] || meta["twitter:image:src"];
  if (rawImage) {
    try {
      const u = new URL(rawImage, base);
      if (u.protocol === "https:" || u.protocol === "http:") image = u.toString();
    } catch {
      image = null;
    }
  }
  return {
    title: clip((meta["og:title"] || meta["twitter:title"] || title).replace(/\s+/g, " ").trim(), 300),
    description: clip((meta["og:description"] || meta["twitter:description"] || meta.description || "").replace(/\s+/g, " ").trim(), 600),
    image,
    siteName: clip(meta["og:site_name"] || "", 100),
  };
}

export async function fetchLinkPreview(raw: string): Promise<LinkPreview> {
  let u: URL;
  try {
    u = checkUrl(raw.trim());
  } catch (err) {
    // Refused before any network access: a user-facing 400, never cached.
    if (err instanceof PreviewError) throw invalid(err.message);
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
  const deadline = Date.now() + 6000;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const res = await getOnce(u, deadline);
      if (res.location !== undefined) {
        if (hop === 3) throw new PreviewError("Too many redirects.");
        u = checkUrl(new URL(res.location, u).toString());
        continue;
      }
      const head = parseHead(decodeBody(res.body, res.contentType), u);
      const preview: LinkPreview = { url: u.toString(), domain: u.hostname.replace(/^www\./, ""), ...head };
      await redis.set(cacheKey, JSON.stringify({ ok: true, preview }), "EX", 6 * 3600).catch(() => undefined);
      return preview;
    }
    throw new PreviewError("Too many redirects.");
  } catch (err) {
    const message = err instanceof PreviewError ? err.message : "The page couldn't be reached.";
    if (!(err instanceof PreviewError)) logger.warn({ err: err instanceof Error ? err.message : String(err) }, "link preview failed");
    await redis.set(cacheKey, JSON.stringify({ ok: false, message }), "EX", 600).catch(() => undefined);
    if (err instanceof AppError) throw err;
    throw invalid(message);
  }
}
