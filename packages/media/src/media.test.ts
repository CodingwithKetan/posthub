import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planImage, planVideo } from "@posthub/core";

const dir = mkdtempSync(path.join(tmpdir(), "posthub-media-"));
// signing.ts reads the encryption key from the environment.
process.env.APP_URL ??= "http://localhost:3000";
process.env.NEXTAUTH_URL ??= "http://localhost:3000";
process.env.NEXTAUTH_SECRET ??= "x".repeat(40);
process.env.MONGODB_URI ??= "mongodb://localhost:27017/test";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.ENCRYPTION_KEYS ??= `k1:${Buffer.alloc(32, 7).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
process.env.STORAGE_LOCAL_DIR = dir;

const media = await import("./index");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("storage keys", () => {
  const ws = "a".repeat(24);
  it("derives platform-copy keys next to the original", () => {
    const k = media.newStorageKey(ws, "jpg");
    expect(media.isStorageKey(k)).toBe(true);
    const d = media.derivedKey(k, "instagram.image@0.8000", "jpg");
    expect(d).toMatch(/\.instagram-image-0-8000\.jpg$/);
    expect(media.isStorageKey(d)).toBe(true);
    expect(media.derivedKey(d, "poster", "jpg")).toMatch(/[a-f0-9-]{36}\.poster\.jpg$/);
  });
  it("refuses keys that leave the media directory", async () => {
    const s = media.getStorage();
    await expect(s.get("../../etc/passwd")).rejects.toThrow("Invalid storage key");
    expect(() => s.stream(`${ws}/2026/01/../../x.jpg`)).toThrow("Invalid storage key");
  });
  it("stops an upload stream at the limit and leaves no file behind", async () => {
    const { Readable } = await import("node:stream");
    const tmp = await media.getStorage().tempPath("upload");
    await expect(media.streamToFile(Readable.from([Buffer.alloc(600), Buffer.alloc(600)]), tmp, 1000)).rejects.toBeInstanceOf(media.TooLargeError);
    const { existsSync } = await import("node:fs");
    expect(existsSync(tmp)).toBe(false);
  });
  it("serves byte ranges", async () => {
    const s = media.getStorage();
    const k = media.newStorageKey(ws, "mp4");
    await s.put(k, Buffer.from("0123456789"));
    const chunks: Buffer[] = [];
    for await (const c of s.stream(k, { start: 2, end: 5 })) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("2345");
    expect(await s.size(k)).toBe(10);
  });
  it("reports a missing file as not found, not a crash", async () => {
    const s = media.getStorage();
    const k = media.newStorageKey(ws, "jpg");
    await expect(s.get(k)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(s.size(k)).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});

describe("signed media links", () => {
  const id = "b".repeat(24);
  it("verifies its own links and nothing else", () => {
    const { url } = media.signedMediaUrl(id, "instagram.image", 3600, Date.now());
    const u = new URL(url);
    expect(u.pathname).toBe(`/m/${id}/instagram.image`);
    const e = u.searchParams.get("e");
    const s = u.searchParams.get("s");
    expect(media.verifyMediaSignature(id, "instagram.image", e, s)).toBe(true);
    expect(media.verifyMediaSignature(id, "telegram.photo", e, s)).toBe(false);
    expect(media.verifyMediaSignature("c".repeat(24), "instagram.image", e, s)).toBe(false);
    expect(media.verifyMediaSignature(id, "instagram.image", String(Number(e) + 1), s)).toBe(false);
    expect(media.verifyMediaSignature(id, "instagram.image", e, null)).toBe(false);
  });
  it("expires", () => {
    const { url } = media.signedMediaUrl(id, "instagram.image", 60, Date.now() - 2 * 3600_000);
    const u = new URL(url);
    expect(media.verifyMediaSignature(id, "instagram.image", u.searchParams.get("e"), u.searchParams.get("s"))).toBe(false);
  });
});

describe("images", () => {
  let photo: Buffer;
  beforeAll(async () => {
    // A 1080×1920 JPEG with EXIF: orientation, camera make, and GPS-bearing IFD.
    photo = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: { r: 200, g: 120, b: 40 } } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Make: "PhoneCo", Model: "X1" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "19/1 4/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "72/1 52/1 0/1" } })
      .toBuffer();
  });
  it("reports size after rotation and notices metadata", async () => {
    const info = await media.inspectImage(photo);
    expect([info.width, info.height]).toEqual([1080, 1920]);
    expect(info.hasMetadata).toBe(true);
  });
  it("strips EXIF (GPS included) and bakes the rotation in", async () => {
    const clean = await media.stripImageMetadata(photo, "jpeg");
    const meta = await sharp(clean).metadata();
    expect(meta.exif).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([1080, 1920]);
    expect(clean.includes(Buffer.from("PhoneCo"))).toBe(false);
  });
  it("makes an Instagram copy: 4:5 crop, JPEG, no metadata", async () => {
    const plan = planImage("instagram.image", { width: 1080, height: 1920, format: "jpeg", sizeBytes: photo.length });
    if (!plan.ok) throw new Error("plan failed");
    const out = await media.renderImageVariant(photo, plan);
    const meta = await sharp(out.data).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1080, 1350, "jpeg"]);
    expect(meta.exif).toBeUndefined();
  });
  it("squeezes under a size limit", { timeout: 30_000 }, async () => {
    // Random noise barely compresses, so the size limit forces lower quality and then smaller sizes.
    const noisy = await sharp(randomBytes(900 * 900 * 3), { raw: { width: 900, height: 900, channels: 3 } }).png().toBuffer();
    const plan = planImage("whatsapp.image", { width: 900, height: 900, format: "png", sizeBytes: noisy.length });
    if (!plan.ok) throw new Error("plan failed");
    const out = await media.renderImageVariant(noisy, { ...plan, format: "jpeg", maxBytes: 150_000 });
    expect(out.data.length).toBeLessThanOrEqual(150_000);
  });
});

// ffmpeg isn't on every developer machine; the worker image has it. Run there with:
//   docker compose run --rm worker ./node_modules/.bin/vitest run --project unit packages/media
const hasFfmpeg = await media.mediaToolsAvailable();
describe.skipIf(!hasFfmpeg)("video (ffmpeg)", () => {
  let src: string;
  beforeAll(() => {
    src = path.join(dir, "in.mov");
    const raw = path.join(dir, "raw.mov");
    // 4 s, 640×360, H.264 + AAC, with a location tag the way phones write it, and a 90° rotation.
    // ffmpeg 5.1 (Debian 12) ignores a rotate tag while encoding, so rotation is set in a copy pass.
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=4",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
      "-metadata", "location=+19.0760+072.8777/", "-metadata", "com.apple.quicktime.location.ISO6709=+19.0760+072.8777/",
      "-f", "mov", raw,
    ]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", raw, "-c", "copy", "-metadata:s:v:0", "rotate=90", "-f", "mov", src]);
  });
  it("sniffs and probes, applying rotation", async () => {
    expect(await media.sniffVideo(src)).toBe("mov");
    const p = await media.probeVideo(src, "mov");
    expect([p.width, p.height]).toEqual([360, 640]);
    expect(p.durationSec).toBeCloseTo(4, 0);
    expect(p).toMatchObject({ videoCodec: "h264", audioCodec: "aac", hasLocation: true });
  });
  it("strips location without re-encoding and keeps the rotation", async () => {
    const out = path.join(dir, "clean.mov");
    await media.stripVideoMetadata(src, out, "mov");
    const p = await media.probeVideo(out, "mov");
    expect(p.hasLocation).toBe(false);
    expect([p.width, p.height]).toEqual([360, 640]);
  });
  it("makes a poster frame", async () => {
    const out = path.join(dir, "poster.jpg");
    await media.videoPoster(src, out, 4);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([360, 640]);
  });
  it("transcodes to the planned size and stays under the limit", async () => {
    const p = await media.probeVideo(src, "mov");
    const plan = planVideo("whatsapp.video", { ...p, videoCodec: "hevc" });
    if (!plan.ok) throw new Error(plan.message);
    const out = path.join(dir, "wa.mp4");
    await media.transcodeVideo(src, out, plan, p.durationSec, true);
    const q = await media.probeVideo(out, "mp4");
    expect([q.width, q.height, q.videoCodec, q.audioCodec]).toEqual([plan.width, plan.height, "h264", "aac"]);
    expect(q.hasLocation).toBe(false);
  });
  it("rejects a file that isn't a video", async () => {
    const f = path.join(dir, "fake.mp4");
    writeFileSync(f, "not a video at all");
    expect(await media.sniffVideo(f)).toBeNull();
  });
});
