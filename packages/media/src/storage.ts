import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { notFound } from "@posthub/core";
import { getEnv } from "@posthub/env";

/**
 * Media storage. Local disk for now (S3/R2 is parked; a driver for it implements this same
 * interface). Keys are generated here, never taken from the client, and every key is checked
 * against one pattern before it touches the filesystem.
 *
 *   <workspace>/<yyyy>/<mm>/<uuid>.<ext>               original
 *   <workspace>/<yyyy>/<mm>/<uuid>.<suffix>.<ext>      derived file (poster, platform copy)
 */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  /** Moves a finished local file into storage (used after ffmpeg writes to a temp path). */
  putFile(key: string, file: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  size(key: string): Promise<number>;
  /** Inclusive byte range, as in HTTP Range. */
  stream(key: string, range?: { start: number; end: number }): Readable;
  delete(key: string): Promise<void>;
  /** A path ffmpeg can read. Local driver: the file itself. A remote driver would download first. */
  localPath(key: string): Promise<string>;
  /** Scratch directory for uploads in progress and ffmpeg output. */
  tempPath(ext?: string): Promise<string>;
}

export const MEDIA_EXTS = ["jpg", "png", "webp", "gif", "mp4", "mov", "webm", "srt", "vtt"] as const;
export type MediaExt = (typeof MEDIA_EXTS)[number];

const KEY_RE = /^[a-f0-9]{24}\/\d{4}\/\d{2}\/[a-f0-9-]{36}(\.[a-z0-9-]{1,60})?\.(jpg|png|webp|gif|mp4|mov|webm|srt|vtt)$/;
export const isStorageKey = (k: string) => KEY_RE.test(k);

export function newStorageKey(workspaceId: string, ext: MediaExt): string {
  const now = new Date();
  return `${workspaceId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}.${ext}`;
}

/** A file derived from an original, next to it: "…/<uuid>.poster.jpg", "…/<uuid>.instagram-image-a0-8000.jpg". */
export function derivedKey(original: string, suffix: string, ext: MediaExt): string {
  const safe = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  const base = original.replace(/(\.[a-z0-9-]{1,60})?\.(jpg|png|webp|gif|mp4|mov|webm|srt|vtt)$/, "");
  const key = `${base}.${safe}.${ext}`;
  if (!KEY_RE.test(key)) throw new Error("Invalid derived storage key");
  return key;
}

/** A record that points at a file that isn't there (deleted, or another machine's disk) is a 404, not a crash. */
function missing(err: NodeJS.ErrnoException): never {
  if (err.code === "ENOENT") throw notFound("Stored file");
  throw err;
}

export class TooLargeError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`Upload is larger than ${maxBytes} bytes`);
  }
}

/** Write a stream to a temp file, stopping as soon as it passes maxBytes. Hashes as it goes. */
export async function streamToFile(input: Readable, file: string, maxBytes: number): Promise<{ bytes: number; sha256: string }> {
  let n = 0;
  const hash = createHash("sha256");
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      n += chunk.length;
      if (n > maxBytes) return cb(new TooLargeError(maxBytes));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(input, counter, createWriteStream(file, { mode: 0o640 }));
  } catch (err) {
    await unlink(file).catch(() => undefined);
    throw err;
  }
  return { bytes: n, sha256: hash.digest("hex") };
}

function localStorage(root: string): Storage {
  const tmpDir = path.join(root, ".tmp");
  const resolve = (key: string) => {
    if (!KEY_RE.test(key)) throw new Error("Invalid storage key");
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) throw new Error("Invalid storage key");
    return full;
  };
  const ensureDir = (full: string) => mkdir(path.dirname(full), { recursive: true });
  return {
    async put(key, data) {
      const full = resolve(key);
      await ensureDir(full);
      // Write then rename, so a crash never leaves a half-written file under the real name.
      const tmp = `${full}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      await writeFile(tmp, data, { mode: 0o640 });
      await rename(tmp, full);
    },
    async putFile(key, file) {
      const full = resolve(key);
      await ensureDir(full);
      try {
        await rename(file, full);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
        const tmp = `${full}.${process.pid}.tmp`;
        await copyFile(file, tmp);
        await rename(tmp, full);
        await unlink(file).catch(() => undefined);
      }
    },
    get: async (key) => readFile(resolve(key)).catch(missing),
    size: async (key) => (await stat(resolve(key)).catch(missing)).size,
    stream: (key, range) => createReadStream(resolve(key), range ? { start: range.start, end: range.end } : undefined),
    async delete(key) {
      await unlink(resolve(key)).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
      });
    },
    localPath: async (key) => resolve(key),
    async tempPath(ext = "tmp") {
      await mkdir(tmpDir, { recursive: true });
      return path.join(tmpDir, `${randomUUID()}.${ext.replace(/[^a-z0-9]/g, "")}`);
    },
  };
}

let cached: Storage | undefined;
export function getStorage(): Storage {
  if (cached) return cached;
  const env = getEnv();
  cached = localStorage(path.resolve(env.STORAGE_LOCAL_DIR));
  return cached;
}
