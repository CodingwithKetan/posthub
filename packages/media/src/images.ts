import { createHash } from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { invalid, type ImageFormat, type ImagePlan } from "@posthub/core";

const FORMATS = { jpeg: { mime: "image/jpeg", ext: "jpg" }, png: { mime: "image/png", ext: "png" }, webp: { mime: "image/webp", ext: "webp" }, gif: { mime: "image/gif", ext: "gif" } } as const;
type Format = keyof typeof FORMATS;

const MAX_PIXELS = 50_000_000;

export type InspectedImage = { mimeType: string; ext: "jpg" | "png" | "webp" | "gif"; format: ImageFormat; width: number; height: number; sha256: string; hasMetadata: boolean };

/**
 * Checks an upload by decoding its header (the file's own bytes, not its name or the
 * browser's content type). Width/height are after EXIF rotation, as people see the image.
 */
export async function inspectImage(data: Buffer): Promise<InspectedImage> {
  let meta: Metadata;
  try {
    meta = await sharp(data, { limitInputPixels: MAX_PIXELS }).metadata();
  } catch {
    throw invalid("That file isn't an image we can read. Use JPEG, PNG, WebP or GIF.");
  }
  const fmt = meta.format as string | undefined;
  if (!fmt || !(fmt in FORMATS)) throw invalid("Use a JPEG, PNG, WebP or GIF image.");
  if (!meta.width || !meta.height) throw invalid("That image has no size information.");
  if (meta.width * meta.height > MAX_PIXELS) throw invalid("That image is too large (over 50 megapixels).");
  const rotated = (meta.orientation ?? 1) >= 5;
  const f = FORMATS[fmt as Format];
  return {
    mimeType: f.mime,
    ext: f.ext,
    format: fmt as ImageFormat,
    width: rotated ? meta.height : meta.width,
    height: rotated ? meta.width : meta.height,
    sha256: createHash("sha256").update(data).digest("hex"),
    hasMetadata: !!(meta.exif || meta.xmp || meta.iptc),
  };
}

/**
 * The stored copy of an upload when the workspace strips metadata (the default): turned upright,
 * with EXIF (GPS location, camera, dates), XMP and IPTC removed; the colour profile is kept.
 * PNG stays lossless. GIFs are kept as they are (animation matters, and GIF has no EXIF).
 */
export async function stripImageMetadata(data: Buffer, format: ImageFormat): Promise<Buffer> {
  if (format === "gif") return data;
  const img = sharp(data, { limitInputPixels: MAX_PIXELS }).rotate().keepIccProfile();
  switch (format) {
    case "jpeg":
      return img.jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    case "png":
      return img.png({ compressionLevel: 9 }).toBuffer();
    case "webp":
      return img.webp({ quality: 92 }).toBuffer();
  }
}

/**
 * The copy sent to a vision model: upright, at most 1568px on the long side (larger gains
 * nothing and costs tokens), first frame only, JPEG, and with all metadata (GPS, camera)
 * dropped, so a photo's location never leaves the server.
 */
export async function imageForVision(data: Buffer): Promise<{ mimeType: "image/jpeg"; data: Buffer }> {
  const out = await sharp(data, { limitInputPixels: MAX_PIXELS, animated: false })
    .rotate()
    .resize({ width: 1568, height: 1568, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { mimeType: "image/jpeg", data: out };
}

/** Small preview for the composer. Metadata is dropped here too. */
export async function thumbnail(data: Buffer, size = 480): Promise<Buffer> {
  return sharp(data, { limitInputPixels: MAX_PIXELS, animated: false })
    .rotate()
    .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
}

/**
 * Make a platform's copy from a plan (see planImage in @posthub/core): upright, cropped, resized,
 * re-encoded without metadata, and squeezed under the size limit by lowering quality, then size.
 */
export async function renderImageVariant(data: Buffer, plan: ImagePlan): Promise<{ data: Buffer; width: number; height: number; mimeType: string; ext: "jpg" | "png" | "webp" | "gif" }> {
  let width = plan.width;
  let height = plan.height;
  const qualities = [88, 80, 72, 64];
  for (let round = 0; round < 4; round++) {
    for (const q of plan.format === "png" ? [100] : qualities) {
      let img = sharp(data, { limitInputPixels: MAX_PIXELS, animated: false }).rotate();
      if (plan.crop) img = img.extract(plan.crop);
      img = img.resize({ width, height, fit: "fill" });
      let out: Buffer;
      switch (plan.format) {
        case "png":
          out = await img.png({ compressionLevel: 9 }).toBuffer();
          break;
        case "webp":
          out = await img.webp({ quality: q }).toBuffer();
          break;
        default:
          out = await img.flatten({ background: "#ffffff" }).jpeg({ quality: q, mozjpeg: true }).toBuffer();
      }
      if (out.length <= plan.maxBytes) {
        const f = FORMATS[plan.format === "gif" ? "jpeg" : plan.format];
        return { data: out, width, height, mimeType: f.mime, ext: f.ext };
      }
    }
    width = Math.round(width * 0.85);
    height = Math.round(height * 0.85);
  }
  throw new Error(`Couldn't get the image under ${plan.maxBytes} bytes`);
}
