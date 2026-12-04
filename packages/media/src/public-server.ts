import http from "node:http";
import { getMediaAssetById } from "@posthub/db";
import { logger } from "@posthub/log";
import { verifyMediaSignature } from "./signing";
import { getStorage } from "./storage";

/**
 * A tiny HTTP server that serves ONLY signed media links (/m/<asset>/<variant>?e=&s=), the same
 * links the web app serves. A tunnel (Cloudflare quick tunnel in development) points here instead
 * of at the web app, so nothing else (sign-in, the API) is exposed to the internet.
 * Every failure is the same 404, so nothing can be probed.
 */
/** Extra endpoints on the same server (the WhatsApp webhook). Returns true when it answered. */
export type PublicRoute = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean>;

export function startPublicMediaServer(port: number, routes: PublicRoute[] = []): http.Server {
  const log = logger.child({ component: "public-media" });
  const storage = getStorage();
  const server = http.createServer(async (req, res) => {
    const notFound = () => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
    };
    try {
      const url = new URL(req.url ?? "/", "http://x");
      for (const route of routes) if (await route(req, res, url)) return;
      if (req.method !== "GET" && req.method !== "HEAD") return notFound();
      if (url.pathname === "/healthz") {
        res.writeHead(200, { "content-type": "text/plain" });
        return res.end("ok");
      }
      const m = /^\/m\/([a-f0-9]{24})\/([^/]+)$/.exec(url.pathname);
      if (!m) return notFound();
      const [, id, rawVariant] = m;
      const variant = decodeURIComponent(rawVariant!);
      if (!verifyMediaSignature(id!, variant, url.searchParams.get("e"), url.searchParams.get("s"))) return notFound();
      const asset = await getMediaAssetById(id!);
      const v = asset?.variants.find((x) => x.key === variant);
      if (!v || v.status !== "ready" || !v.storageKey || !v.mimeType) return notFound();
      const size = await storage.size(v.storageKey);
      const remaining = Math.max(0, Number(url.searchParams.get("e")) - Math.floor(Date.now() / 1000));
      const headers: Record<string, string | number> = {
        "content-type": v.mimeType,
        "cache-control": `public, max-age=${Math.min(remaining, 3600)}`,
        "accept-ranges": "bytes",
        "x-content-type-options": "nosniff",
      };
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start > end || start >= size) {
          res.writeHead(416, { "content-range": `bytes */${size}` });
          return res.end();
        }
        res.writeHead(206, { ...headers, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}` });
        if (req.method === "HEAD") return res.end();
        return storage.stream(v.storageKey, { start, end }).on("error", () => res.destroy()).pipe(res);
      }
      res.writeHead(200, { ...headers, "content-length": size });
      if (req.method === "HEAD") return res.end();
      storage.stream(v.storageKey).on("error", () => res.destroy()).pipe(res);
      log.info({ assetId: id, variant }, "served public media");
    } catch (err) {
      log.warn({ err }, "public media request failed");
      if (!res.headersSent) notFound();
      else res.destroy();
    }
  });
  server.listen(port, "0.0.0.0", () => log.info({ port }, "public media server listening"));
  return server;
}
