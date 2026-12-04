import type { PlatformId } from "../platforms";

/**
 * What each platform accepts for media, as data. The media worker reads this to make
 * per-platform copies ("variants"); the composer reads it to say what will happen before it does.
 * Pure and browser-safe: no sharp, no ffmpeg here.
 *
 * Sources (checked 2026-12): Instagram Content Publishing reference (JPEG only, ≤8 MB,
 * 4:5–1.91:1, width 320–1440; Reels 3 s–15 min, ≤300 MB, ≤1920 px, 23–60 fps; Stories video
 * ≤60 s, ≤100 MB; carousels ≤10), Telegram Bot API (photo ≤10 MB, width+height ≤10000,
 * ratio ≤20; uploads ≤50 MB), WhatsApp Cloud API (image JPEG/PNG ≤5 MB; video MP4 H.264+AAC
 * ≤16 MB), YouTube Data API (≤256 GB, ≤12 h), LinkedIn Images and Videos APIs (JPG/PNG/GIF under
 * 36,152,320 pixels; MP4, 3 s–30 min, 75 KB–500 MB). Facebook, Medium and LinkedIn's image byte
 * limit (not published) are conservative.
 */
export type ImageFormat = "jpeg" | "png" | "gif" | "webp";

export type ImageTarget = {
  kind: "image";
  label: string;
  /** Formats the platform takes as they are. Anything else is re-encoded as JPEG. */
  formats: ImageFormat[];
  maxBytes: number;
  maxLongSide: number;
  maxWidth?: number;
  minWidth?: number;
  /** Allowed width/height range. Outside it, the image is cropped around its centre (or focal point). */
  aspect?: { min: number; max: number };
  maxRatio?: number;
};

export type VideoTarget = {
  kind: "video";
  label: string;
  maxBytes: number;
  minSec?: number;
  maxSec: number;
  maxLongSide: number;
  maxFps: number;
  maxVideoKbps: number;
  audioKbps: number;
  /** Shown as a note when the video is a different shape. Video is never cropped automatically. */
  recommendedAspect?: number;
  /** The platform re-encodes everything itself: only strip metadata, never re-encode. */
  acceptsAny?: boolean;
};

export type MediaTarget = ImageTarget | VideoTarget;

const MB = 1024 * 1024;

export const MEDIA_TARGETS = {
  "facebook.image": { kind: "image", label: "Facebook photo", formats: ["jpeg", "png"], maxBytes: 4 * MB, maxLongSide: 2048 },
  "facebook.video": { kind: "video", label: "Facebook video", maxBytes: 4096 * MB, maxSec: 240 * 60, maxLongSide: 1920, maxFps: 60, maxVideoKbps: 8000, audioKbps: 128 },
  "instagram.image": {
    kind: "image",
    label: "Instagram photo",
    formats: ["jpeg"],
    maxBytes: 8 * MB,
    maxLongSide: 1800,
    maxWidth: 1440,
    minWidth: 320,
    aspect: { min: 4 / 5, max: 1.91 },
  },
  "instagram.reel": {
    kind: "video",
    label: "Instagram Reel",
    maxBytes: 300 * MB,
    minSec: 3,
    maxSec: 15 * 60,
    maxLongSide: 1920,
    maxFps: 60,
    maxVideoKbps: 8000,
    audioKbps: 128,
    recommendedAspect: 9 / 16,
  },
  "instagram.story_image": { kind: "image", label: "Instagram Story photo", formats: ["jpeg"], maxBytes: 8 * MB, maxLongSide: 1920, maxWidth: 1080, minWidth: 320 },
  "instagram.story_video": {
    kind: "video",
    label: "Instagram Story video",
    maxBytes: 100 * MB,
    minSec: 3,
    maxSec: 60,
    maxLongSide: 1920,
    maxFps: 60,
    maxVideoKbps: 8000,
    audioKbps: 128,
    recommendedAspect: 9 / 16,
  },
  "telegram.photo": { kind: "image", label: "Telegram photo", formats: ["jpeg", "png", "webp"], maxBytes: 10 * MB, maxLongSide: 2560, maxRatio: 20 },
  "telegram.video": { kind: "video", label: "Telegram video", maxBytes: 50 * MB, maxSec: 6 * 3600, maxLongSide: 1920, maxFps: 60, maxVideoKbps: 4000, audioKbps: 128 },
  "whatsapp.image": { kind: "image", label: "WhatsApp image", formats: ["jpeg", "png"], maxBytes: 5 * MB, maxLongSide: 2048 },
  "whatsapp.video": { kind: "video", label: "WhatsApp video", maxBytes: 16 * MB, maxSec: 30 * 60, maxLongSide: 1280, maxFps: 30, maxVideoKbps: 2500, audioKbps: 96 },
  "linkedin.image": { kind: "image", label: "LinkedIn image", formats: ["jpeg", "png", "gif"], maxBytes: 10 * MB, maxLongSide: 4096 },
  "linkedin.video": { kind: "video", label: "LinkedIn video", maxBytes: 500 * MB, minSec: 3, maxSec: 30 * 60, maxLongSide: 1920, maxFps: 60, maxVideoKbps: 8000, audioKbps: 128 },
  "medium.image": { kind: "image", label: "Medium image", formats: ["jpeg", "png", "gif"], maxBytes: 25 * MB, maxLongSide: 2800 },
  // Custom thumbnail: 1280×720 (16:9), JPEG or PNG, at most 2 MB (the limit for every category).
  "youtube.thumbnail": { kind: "image", label: "YouTube thumbnail", formats: ["jpeg", "png"], maxBytes: 2 * MB, maxLongSide: 1280, minWidth: 640, aspect: { min: 16 / 9, max: 16 / 9 } },
  "youtube.video": { kind: "video", label: "YouTube video", maxBytes: 256 * 1024 * MB, maxSec: 12 * 3600, maxLongSide: 7680, maxFps: 60, maxVideoKbps: 200_000, audioKbps: 384, acceptsAny: true },
} as const satisfies Record<string, MediaTarget>;

export type MediaTargetKey = keyof typeof MEDIA_TARGETS;
export const isMediaTargetKey = (k: string): k is MediaTargetKey => k in MEDIA_TARGETS;
export const mediaTarget = (k: MediaTargetKey): MediaTarget => MEDIA_TARGETS[k];

/** Which target a media item uses on a platform, for the post's format. null = the platform can't take it. */
export function targetFor(platform: PlatformId, type: "image" | "video" | "document", format?: string): MediaTargetKey | null {
  if (type === "document") return null;
  const video = type === "video";
  switch (platform) {
    case "facebook":
      return video ? "facebook.video" : "facebook.image";
    case "instagram":
      if (format === "story") return video ? "instagram.story_video" : "instagram.story_image";
      return video ? "instagram.reel" : "instagram.image";
    case "telegram":
      return video ? "telegram.video" : "telegram.photo";
    case "linkedin":
      return video ? "linkedin.video" : "linkedin.image";
    case "whatsapp":
      return video ? "whatsapp.video" : "whatsapp.image";
    case "medium":
      return video ? null : "medium.image";
    case "youtube":
      return video ? "youtube.video" : null;
  }
}

/** A variant is one target plus the parameters that change its output (a carousel's shared crop). */
export function variantKey(target: MediaTargetKey, opts: { aspect?: number } = {}): string {
  return opts.aspect === undefined ? target : `${target}@${opts.aspect.toFixed(4)}`;
}
export function parseVariantKey(key: string): { target: MediaTargetKey; aspect?: number } | null {
  const m = /^([a-z]+\.[a-z_]+)(?:@(\d+\.\d{4}))?$/.exec(key);
  if (!m || !isMediaTargetKey(m[1]!)) return null;
  return { target: m[1] as MediaTargetKey, ...(m[2] ? { aspect: Number(m[2]) } : {}) };
}

// ---------- names for ratios ----------
const NAMED: Array<[number, string]> = [
  [1, "1:1"],
  [4 / 5, "4:5"],
  [1.91, "1.91:1"],
  [9 / 16, "9:16"],
  [16 / 9, "16:9"],
  [4 / 3, "4:3"],
  [3 / 4, "3:4"],
  [3 / 2, "3:2"],
  [2 / 3, "2:3"],
];
export function ratioLabel(r: number): string {
  const hit = NAMED.find(([v]) => Math.abs(v - r) < 0.01);
  return hit ? hit[1] : r >= 1 ? `${r.toFixed(2)}:1` : `1:${(1 / r).toFixed(2)}`;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
export const formatBytes = (n: number) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : n >= MB ? `${Math.round(n / MB)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const formatDuration = (sec: number) => {
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h} h ${m} min` : r ? `${m} min ${r} s` : `${m} min`;
};

// ---------- images ----------
export type ImageFacts = { width: number; height: number; format: ImageFormat; sizeBytes: number };
export type Crop = { left: number; top: number; width: number; height: number };

export type ImagePlan = {
  ok: true;
  target: MediaTargetKey;
  /** Output size after crop and resize. */
  width: number;
  height: number;
  crop?: Crop;
  cropAspect?: number;
  format: ImageFormat;
  /** false = the stored file can be sent as it is. */
  reencode: boolean;
  maxBytes: number;
  notes: string[];
};
export type PlanProblem = { ok: false; target: MediaTargetKey; code: "too_long" | "too_short" | "too_large" | "unsupported_shape"; message: string };

/**
 * Plan how one image becomes the platform's copy. `aspect` forces a crop ratio (Instagram crops a
 * carousel to its first image's shape). `focal` is the point to keep in view, 0–1 from the top left.
 */
export function planImage(targetKey: MediaTargetKey, facts: ImageFacts, opts: { aspect?: number; focal?: { x: number; y: number } } = {}): ImagePlan | PlanProblem {
  const t = MEDIA_TARGETS[targetKey];
  if (t.kind !== "image") throw new Error(`${targetKey} is not an image target`);
  const tgt: ImageTarget = t;
  const notes: string[] = [];
  const ratio = facts.width / facts.height;
  let { width: w, height: h } = facts;
  let crop: Crop | undefined;
  let cropAspect: number | undefined;

  if (tgt.maxRatio && Math.max(ratio, 1 / ratio) > tgt.maxRatio) {
    return { ok: false, target: targetKey, code: "unsupported_shape", message: `${tgt.label}s can be at most ${tgt.maxRatio} times longer than wide. Use a less extreme image.` };
  }

  const wanted = opts.aspect ?? (tgt.aspect ? Math.min(tgt.aspect.max, Math.max(tgt.aspect.min, ratio)) : ratio);
  if (Math.abs(wanted - ratio) / ratio > 0.01) {
    const fx = opts.focal?.x ?? 0.5;
    const fy = opts.focal?.y ?? 0.5;
    if (ratio > wanted) {
      const cw = Math.round(facts.height * wanted);
      crop = { left: clamp(Math.round(fx * facts.width - cw / 2), 0, facts.width - cw), top: 0, width: cw, height: facts.height };
    } else {
      const ch = Math.round(facts.width / wanted);
      crop = { left: 0, top: clamp(Math.round(fy * facts.height - ch / 2), 0, facts.height - ch), width: facts.width, height: ch };
    }
    cropAspect = wanted;
    w = crop.width;
    h = crop.height;
    notes.push(`Cropped from ${ratioLabel(ratio)} to ${ratioLabel(wanted)}${opts.aspect !== undefined ? " to match the first image" : ""}.`);
  }

  let scale = Math.min(1, tgt.maxLongSide / Math.max(w, h));
  if (tgt.maxWidth) scale = Math.min(scale, tgt.maxWidth / w);
  if (scale < 1) {
    w = Math.round(w * scale);
    h = Math.round(h * scale);
    notes.push(`Resized to ${w}×${h}.`);
  } else if (tgt.minWidth && w < tgt.minWidth) {
    const up = tgt.minWidth / w;
    w = tgt.minWidth;
    h = Math.round(h * up);
    notes.push(`Only ${facts.width} px wide; enlarged to ${w} px, so it may look soft.`);
  }

  const format: ImageFormat = (tgt.formats as readonly ImageFormat[]).includes(facts.format) ? facts.format : "jpeg";
  if (format !== facts.format) notes.push(`Converted from ${facts.format.toUpperCase()} to JPEG.`);
  const reencode = !!crop || w !== facts.width || h !== facts.height || format !== facts.format || facts.sizeBytes > tgt.maxBytes;
  if (!crop && w === facts.width && facts.sizeBytes > tgt.maxBytes) notes.push(`Compressed to fit ${formatBytes(tgt.maxBytes)}.`);
  return { ok: true, target: targetKey, width: w, height: h, crop, cropAspect, format, reencode, maxBytes: tgt.maxBytes, notes };
}

/** The shape Instagram will crop a carousel to: the first image's ratio, kept inside 4:5–1.91:1. */
export function instagramCarouselAspect(first: { width: number; height: number }): number {
  const r = first.width / first.height;
  const a = MEDIA_TARGETS["instagram.image"].aspect;
  return Math.min(a.max, Math.max(a.min, r));
}

// ---------- video ----------
export type VideoFacts = {
  width: number;
  height: number;
  durationSec: number;
  sizeBytes: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  container: string;
  bitrateKbps: number;
};

export type VideoPlan = {
  ok: true;
  target: MediaTargetKey;
  width: number;
  height: number;
  fps: number;
  videoKbps: number;
  audioKbps: number;
  /** false = copy the streams (remux) and only drop metadata. */
  transcode: boolean;
  maxBytes: number;
  notes: string[];
};

/** Below this, H.264 at any useful size looks bad; better to say "trim it". */
const MIN_VIDEO_KBPS = 300;
/** Containers have overhead; aim a little under the byte limit. */
const SIZE_HEADROOM = 0.92;

export function planVideo(targetKey: MediaTargetKey, f: VideoFacts): VideoPlan | PlanProblem {
  const t = MEDIA_TARGETS[targetKey];
  if (t.kind !== "video") throw new Error(`${targetKey} is not a video target`);
  const tgt: VideoTarget = t;
  const notes: string[] = [];
  if (tgt.minSec && f.durationSec < tgt.minSec) {
    return { ok: false, target: targetKey, code: "too_short", message: `${tgt.label}s must be at least ${tgt.minSec} seconds; this one is ${formatDuration(f.durationSec)}.` };
  }
  if (f.durationSec > tgt.maxSec) {
    return { ok: false, target: targetKey, code: "too_long", message: `${tgt.label}s can be up to ${formatDuration(tgt.maxSec)}; this one is ${formatDuration(f.durationSec)}. Trim it first.` };
  }
  if (tgt.acceptsAny) {
    if (f.sizeBytes > tgt.maxBytes) return { ok: false, target: targetKey, code: "too_large", message: `${tgt.label}s can be up to ${formatBytes(tgt.maxBytes)}.` };
    return { ok: true, target: targetKey, width: f.width, height: f.height, fps: f.fps, videoKbps: f.bitrateKbps, audioKbps: tgt.audioKbps, transcode: false, maxBytes: tgt.maxBytes, notes };
  }

  const audio = f.audioCodec ? tgt.audioKbps : 0;
  const budget = Math.floor((tgt.maxBytes * 8 * SIZE_HEADROOM) / 1000 / f.durationSec) - audio;
  if (budget < MIN_VIDEO_KBPS) {
    const fits = Math.floor((tgt.maxBytes * 8 * SIZE_HEADROOM) / 1000 / (MIN_VIDEO_KBPS + audio));
    return {
      ok: false,
      target: targetKey,
      code: "too_large",
      message: `${formatDuration(f.durationSec)} of video can't fit in ${tgt.label}'s ${formatBytes(tgt.maxBytes)} limit at a watchable quality. Trim it to under ${formatDuration(fits)}.`,
    };
  }
  const videoKbps = Math.min(tgt.maxVideoKbps, budget);

  // Fewer pixels when the bitrate is tight, so the picture stays clean instead of blocky.
  let longSide = Math.min(tgt.maxLongSide, Math.max(f.width, f.height));
  if (videoKbps < 700) longSide = Math.min(longSide, 854);
  else if (videoKbps < 1500) longSide = Math.min(longSide, 1280);
  const scale = longSide / Math.max(f.width, f.height);
  const width = even(f.width * scale);
  const height = even(f.height * scale);
  const fps = Math.min(f.fps || 30, tgt.maxFps);

  const compatible = f.videoCodec === "h264" && (f.audioCodec === null || f.audioCodec === "aac") && ["mp4", "mov"].includes(f.container);
  const transcode = !compatible || scale < 0.999 || f.fps > tgt.maxFps + 0.5 || f.sizeBytes > tgt.maxBytes || f.bitrateKbps > tgt.maxVideoKbps * 1.1 + audio;
  if (transcode) {
    if (!compatible) notes.push("Converted to MP4 (H.264 + AAC).");
    if (scale < 0.999) notes.push(`Resized to ${width}×${height}.`);
    if (f.sizeBytes > tgt.maxBytes) notes.push(`Compressed to fit ${formatBytes(tgt.maxBytes)}.`);
  }
  if (tgt.recommendedAspect && Math.abs(f.width / f.height - tgt.recommendedAspect) > 0.02) {
    notes.push(`Not ${ratioLabel(tgt.recommendedAspect)}: shows with bars or cropped in the ${tgt.label.replace(/^Instagram /, "")} viewer.`);
  }
  return { ok: true, target: targetKey, width, height, fps, videoKbps, audioKbps: tgt.audioKbps, transcode, maxBytes: tgt.maxBytes, notes };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
