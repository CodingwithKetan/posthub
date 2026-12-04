import "server-only";
import { Readable } from "node:stream";
import type { NextRequest } from "next/server";
import { getStorage } from "@posthub/media";

/**
 * Stream a stored file with HTTP Range support (browsers need it to play and seek video; Safari
 * won't play video without it). Never sniffable, never scriptable.
 */
export async function serveStored(req: NextRequest, key: string, mimeType: string, cacheControl: string): Promise<Response> {
  const storage = getStorage();
  const size = await storage.size(key);
  const base: Record<string, string> = {
    "content-type": mimeType,
    "accept-ranges": "bytes",
    "cache-control": cacheControl,
    "content-disposition": "inline",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  };
  const range = req.headers.get("range");
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
    }
    start = Math.max(0, start);
    const body = Readable.toWeb(storage.stream(key, { start, end })) as unknown as ReadableStream;
    return new Response(body, { status: 206, headers: { ...base, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}` } });
  }
  const body = Readable.toWeb(storage.stream(key)) as unknown as ReadableStream;
  return new Response(body, { status: 200, headers: { ...base, "content-length": String(size) } });
}
