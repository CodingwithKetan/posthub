/**
 * Fetching a URL someone typed (a post's link, the image its page names) is a server-side
 * request forgery risk, so every fetch here:
 *  - is http/https on the default ports only, with no credentials in the URL
 *  - checks every DNS answer against private, loopback, link-local, CGNAT, multicast and reserved
 *    ranges (v4 and v6, including v4-mapped/NAT64), and connects to the address that was checked,
 *    so DNS rebinding can't swap it afterwards
 *  - follows redirects by hand (at most 3), checking each one again
 *  - has a total deadline and a byte cap, sends no cookies
 * Used by the composer's link previews (web, cached in Redis) and by LinkedIn, which builds no
 * link card itself: the worker reads the page's title, description and image when posting.
 */
import { lookup as dnsLookup } from "node:dns";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import net, { type LookupFunction } from "node:net";
import { Parser } from "htmlparser2";

export type LinkPreview = {
  url: string;
  title: string;
  description: string;
  image: string | null;
  siteName: string;
  domain: string;
};

/** A refusal or failure worth showing to a person, in words. */
export class SafeFetchError extends Error {}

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

const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, family: options.family ?? 0 }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = addresses as Array<{ address: string; family: number }>;
    // Every answer must be public: one private record is enough to refuse.
    if (!list.length || list.some((a) => !isPublicAddress(a.address))) return callback(new SafeFetchError("That address isn't on the public internet."), "", 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

/** Refuses anything that isn't a plain public http(s) URL, before any network access. */
export function checkPublicUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SafeFetchError("That isn't a valid link.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SafeFetchError("Only http and https links have previews.");
  if (u.username || u.password) throw new SafeFetchError("Links with a username or password aren't fetched.");
  if (u.port && !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443"))) throw new SafeFetchError("Only links on the standard ports are fetched.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !isPublicAddress(host)) throw new SafeFetchError("That address isn't on the public internet.");
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new SafeFetchError("That address isn't on the public internet.");
  return u;
}

const UA = "Mozilla/5.0 (compatible; PostHubLinkPreview/1.0)";

type GetOptions = {
  accept: string;
  /** Content types taken, checked on the answer. */
  typeOk: (contentType: string) => boolean;
  typeError: string;
  maxBytes: number;
  /** Pages: keep the first maxBytes (the <head> is near the top). Files: refuse anything bigger. */
  overflow: "truncate" | "refuse";
};

function getOnce(u: URL, deadline: number, o: GetOptions): Promise<{ status: number; location?: string; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      u,
      {
        method: "GET",
        lookup: safeLookup,
        headers: { "user-agent": UA, accept: o.accept, "accept-encoding": "identity", "accept-language": "en,*;q=0.5" },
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
          return reject(new SafeFetchError(`The page answered ${status}.`));
        }
        if (!o.typeOk(contentType)) {
          res.resume();
          return reject(new SafeFetchError(o.typeError));
        }
        const declared = Number(res.headers["content-length"] ?? 0);
        if (o.overflow === "refuse" && declared > o.maxBytes) {
          res.destroy();
          return reject(new SafeFetchError("The file is too large."));
        }
        const chunks: Buffer[] = [];
        let n = 0;
        let over = false;
        res.on("data", (c: Buffer) => {
          n += c.length;
          chunks.push(c);
          // Pages stop once there's enough; files stop as soon as they're over the cap.
          if (n > o.maxBytes || (o.overflow === "truncate" && n >= o.maxBytes)) {
            over = n > o.maxBytes;
            res.destroy();
          }
        });
        res.on("close", () => {
          if (over && o.overflow === "refuse") return reject(new SafeFetchError("The file is too large."));
          resolve({ status, contentType, body: Buffer.concat(chunks).subarray(0, o.maxBytes) });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new SafeFetchError("The page took too long to answer.")));
    req.on("error", (e) => reject(e instanceof SafeFetchError ? e : new SafeFetchError("The page couldn't be reached.")));
    req.end();
  });
}

/** GET with the guards above, following up to 3 checked redirects. Returns the final URL too. */
async function safeGet(raw: string, timeoutMs: number, o: GetOptions): Promise<{ url: URL; contentType: string; body: Buffer }> {
  let u = checkPublicUrl(raw.trim());
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop <= 3; hop++) {
    const res = await getOnce(u, deadline, o);
    if (res.location === undefined) return { url: u, contentType: res.contentType, body: res.body };
    if (hop === 3) break;
    u = checkPublicUrl(new URL(res.location, u).toString());
  }
  throw new SafeFetchError("Too many redirects.");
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

/** A web page's Open Graph preview. 6 s, 512 KB read at most, HTML only. Throws SafeFetchError. */
export async function fetchPagePreview(raw: string): Promise<LinkPreview> {
  const res = await safeGet(raw, 6000, {
    accept: "text/html,application/xhtml+xml",
    typeOk: (t) => /^(text\/html|application\/xhtml\+xml)/i.test(t),
    typeError: "That link isn't a web page.",
    maxBytes: 512 * 1024,
    overflow: "truncate",
  });
  const head = parseHead(decodeBody(res.body, res.contentType), res.url);
  return { url: res.url.toString(), domain: res.url.hostname.replace(/^www\./, ""), ...head };
}

/** An image a page names (its og:image): JPEG, PNG or GIF, at most `maxBytes`. Throws SafeFetchError. */
export async function fetchPublicImage(raw: string, maxBytes = 5 * 1024 * 1024): Promise<{ bytes: Buffer; mimeType: "image/jpeg" | "image/png" | "image/gif" }> {
  const res = await safeGet(raw, 15_000, {
    accept: "image/jpeg,image/png,image/gif",
    typeOk: (t) => /^image\/(jpeg|jpg|png|gif)\b/i.test(t),
    typeError: "That isn't a JPEG, PNG or GIF image.",
    maxBytes,
    overflow: "refuse",
  });
  const t = res.contentType.toLowerCase();
  const mimeType = t.includes("png") ? "image/png" : t.includes("gif") ? "image/gif" : "image/jpeg";
  return { bytes: res.body, mimeType };
}
