import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { AppError, invalid, parseSubtitles, sniffSubtitles } from "@posthub/core";
import { createMediaAsset, getWorkspace, listMediaAssets, type MediaAssetDTO } from "@posthub/db";
import { getEnv } from "@posthub/env";
import { TooLargeError, enqueueMedia, getStorage, inspectImage, newStorageKey, sniffVideo, streamToFile, stripImageMetadata } from "@posthub/media";
import { route } from "@/server/route";

const MB = 1024 * 1024;
/** Caption files are text; this is thousands of cues. */
const CAPTION_MAX = 5 * MB;
const CAPTION_MIME = { srt: "application/x-subrip", vtt: "text/vtt" } as const;
const VIDEO_MIME = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" } as const;

/** Status of several assets at once (the composer polls this while videos and platform copies are being made). */
export const GET = route({}, async ({ ctx, req }) => {
  const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").filter(Boolean);
  return { assets: await listMediaAssets(ctx.workspace.id, ids) };
});

/**
 * Upload an image or a video. The body is the file itself (Content-Type: the file's type,
 * X-File-Name: its name, URL-encoded), streamed to disk, never held in memory. What the file is
 * comes from its own bytes, not from its name or the declared type.
 *   Images: checked by decoding, and stored without location/camera metadata unless the workspace
 *           turned that off. Ready at once.
 *   Videos: stored, then probed and cleaned by the worker (status "processing" until then).
 *   Caption files (.srt, .vtt, UTF-8): checked by parsing, for YouTube. Ready at once.
 * A multipart form with a "file" field is still accepted for images (scripts and curl).
 */
export const POST = route({ permission: "post:write", rateLimit: { name: "upload", limit: 60, windowSec: 60 } }, async ({ ctx, req }) => {
  const env = getEnv();
  const imageMax = env.UPLOAD_MAX_MB * MB;
  const videoMax = env.UPLOAD_VIDEO_MAX_MB * MB;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > Math.max(imageMax, videoMax) + 64 * 1024) throw new AppError("invalid", `Files can be up to ${env.UPLOAD_VIDEO_MAX_MB} MB.`, 413);
  const settings = (await getWorkspace(ctx.workspace.id)).settings;
  const strip = settings.stripMediaMetadata ?? true;
  const storage = getStorage();

  async function saveImage(raw: Buffer, name: string): Promise<MediaAssetDTO> {
    if (raw.length > imageMax) throw invalid(`Images can be up to ${env.UPLOAD_MAX_MB} MB.`);
    const info = await inspectImage(raw);
    const data = strip && info.hasMetadata ? await stripImageMetadata(raw, info.format) : raw;
    const storageKey = newStorageKey(ctx.workspace.id, info.ext);
    await storage.put(storageKey, data);
    return createMediaAsset({
      workspaceId: ctx.workspace.id,
      createdBy: ctx.user.id,
      kind: "image",
      storageKey,
      mimeType: info.mimeType,
      sizeBytes: data.length,
      width: info.width,
      height: info.height,
      sha256: data === raw ? info.sha256 : createHash("sha256").update(data).digest("hex"),
      originalName: name.slice(0, 200),
      source: "upload",
      metadataStripped: strip || !info.hasMetadata,
    });
  }

  /** A caption file, if the bytes are one. Null if they aren't (so it's tried as an image). */
  async function saveCaption(raw: Buffer, name: string, sha256: string): Promise<MediaAssetDTO | null> {
    if (raw.length > CAPTION_MAX) return null;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      if (/\.(srt|vtt)$/i.test(name)) throw invalid("Save the caption file as UTF-8 text, then upload it again.");
      return null;
    }
    const format = sniffSubtitles(text);
    if (!format) {
      if (/\.(srt|vtt)$/i.test(name)) throw invalid(parseSubtitles(text, /\.vtt$/i.test(name) ? "vtt" : "srt").errors[0] ?? "This isn’t a caption file YouTube can read.");
      return null;
    }
    const facts = parseSubtitles(text, format);
    if (facts.errors.length) throw invalid(`This caption file has problems: ${facts.errors.slice(0, 3).join(" ")}`);
    const storageKey = newStorageKey(ctx.workspace.id, format);
    await storage.put(storageKey, raw);
    return createMediaAsset({
      workspaceId: ctx.workspace.id,
      createdBy: ctx.user.id,
      kind: "caption",
      storageKey,
      mimeType: CAPTION_MIME[format],
      sizeBytes: raw.length,
      width: 0,
      height: 0,
      sha256,
      originalName: name.slice(0, 200),
      source: "upload",
      caption: { format, cues: facts.cues, endSec: facts.endSec },
    });
  }

  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => {
      throw invalid("Send the image as a form upload.");
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw invalid("Choose an image to upload.");
    return { asset: await saveImage(Buffer.from(await file.arrayBuffer()), file.name) };
  }

  if (!req.body) throw invalid("Choose a file to upload.");
  let name = "";
  try {
    name = decodeURIComponent(req.headers.get("x-file-name") ?? "");
  } catch {
    name = "";
  }
  const tmp = await storage.tempPath("upload");
  let written: { bytes: number; sha256: string };
  try {
    written = await streamToFile(Readable.fromWeb(req.body as unknown as WebReadableStream<Uint8Array>), tmp, Math.max(imageMax, videoMax));
  } catch (err) {
    if (err instanceof TooLargeError) throw new AppError("invalid", `Files can be up to ${env.UPLOAD_VIDEO_MAX_MB} MB.`, 413);
    throw err;
  }
  if (written.bytes === 0) {
    await unlink(tmp).catch(() => undefined);
    throw invalid("That file is empty.");
  }

  try {
    const container = await sniffVideo(tmp);
    if (!container) {
      // Not a video: a caption file, or else it must decode as an image.
      if (written.bytes <= CAPTION_MAX) {
        const raw = await readFile(tmp);
        const caption = await saveCaption(raw, name, written.sha256);
        if (caption) return { asset: caption };
      }
      if (written.bytes > imageMax) throw invalid(`Images can be up to ${env.UPLOAD_MAX_MB} MB.`);
      return { asset: await saveImage(await readFile(tmp), name) };
    }
    if (written.bytes > videoMax) throw invalid(`Videos can be up to ${env.UPLOAD_VIDEO_MAX_MB} MB.`);
    const storageKey = newStorageKey(ctx.workspace.id, container);
    await storage.putFile(storageKey, tmp);
    const asset = await createMediaAsset({
      workspaceId: ctx.workspace.id,
      createdBy: ctx.user.id,
      kind: "video",
      status: "processing",
      storageKey,
      mimeType: VIDEO_MIME[container],
      sizeBytes: written.bytes,
      width: 0,
      height: 0,
      sha256: written.sha256,
      originalName: name.slice(0, 200),
      source: "upload",
    });
    await enqueueMedia([{ kind: "process", assetId: asset.id }]);
    return { asset };
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
});
