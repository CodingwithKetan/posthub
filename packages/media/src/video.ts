import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import type { VideoFacts, VideoPlan } from "@posthub/core";

/**
 * ffprobe/ffmpeg, run as child processes with argument arrays (never a shell string), a
 * timeout, and the end of stderr kept for the error message. Paths come from storage, never
 * from a request.
 */
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

export class MediaToolError extends Error {
  constructor(
    message: string,
    public readonly detail = "",
  ) {
    super(message);
    this.name = "MediaToolError";
  }
}

function run(bin: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < 4_000_000) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString("utf8")).slice(-4000);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(err.code === "ENOENT" ? new MediaToolError(`${bin} is not installed on the worker, so video can't be processed.`) : err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal === "SIGKILL") return reject(new MediaToolError(`${bin} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`, stderr));
      if (code !== 0) return reject(new MediaToolError(`${bin} failed (exit ${code}).`, stderr.trim().split("\n").slice(-3).join(" | ")));
      resolve({ stdout, stderr });
    });
  });
}

/** Container from the file's first bytes. null = not a video we accept. */
export async function sniffVideo(file: string): Promise<"mp4" | "mov" | "webm" | null> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(16);
    await fh.read(buf, 0, 16, 0);
    if (buf.subarray(4, 8).toString("latin1") === "ftyp") {
      const brand = buf.subarray(8, 12).toString("latin1");
      return brand === "qt  " ? "mov" : "mp4";
    }
    if (buf.readUInt32BE(0) === 0x1a45dfa3) return "webm";
    return null;
  } finally {
    await fh.close();
  }
}

export type ProbedVideo = VideoFacts & { hasLocation: boolean };

type FfStream = {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
};
type FfProbe = { streams?: FfStream[]; format?: { duration?: string; bit_rate?: string; size?: string; tags?: Record<string, string> } };

const rate = (r?: string) => {
  const [a, b] = (r ?? "0/1").split("/").map(Number);
  return a && b ? a / b : 0;
};

export async function probeVideo(file: string, container: string): Promise<ProbedVideo> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], 60_000);
  let data: FfProbe;
  try {
    data = JSON.parse(stdout) as FfProbe;
  } catch {
    throw new MediaToolError("Couldn't read the video's details.");
  }
  const v = data.streams?.find((s) => s.codec_type === "video" && s.codec_name !== "mjpeg" && s.codec_name !== "png");
  const a = data.streams?.find((s) => s.codec_type === "audio");
  if (!v?.width || !v.height) throw new MediaToolError("That file has no video track we can read.");
  const rotation = Math.abs(Number(v.side_data_list?.find((d) => typeof d.rotation === "number")?.rotation ?? v.tags?.rotate ?? 0)) % 180;
  const durationSec = Number(data.format?.duration ?? 0);
  if (!durationSec || !Number.isFinite(durationSec)) throw new MediaToolError("Couldn't tell how long the video is.");
  const sizeBytes = Number(data.format?.size ?? 0);
  const tags = { ...(data.format?.tags ?? {}) };
  const hasLocation = Object.keys(tags).some((k) => /location|gps|ISO6709/i.test(k));
  return {
    width: rotation === 90 ? v.height : v.width,
    height: rotation === 90 ? v.width : v.height,
    durationSec,
    sizeBytes,
    fps: Math.round((rate(v.avg_frame_rate) || rate(v.r_frame_rate) || 30) * 100) / 100,
    videoCodec: v.codec_name ?? "unknown",
    audioCodec: a?.codec_name ?? null,
    container,
    bitrateKbps: Math.round(Number(data.format?.bit_rate ?? 0) / 1000) || Math.round((sizeBytes * 8) / 1000 / durationSec),
    hasLocation,
  };
}

const formatFor = (container: string) => (container === "webm" ? "webm" : container === "mov" ? "mov" : "mp4");

/**
 * Copy the streams into a new file without global metadata (location, device, creation time) or
 * chapters. Stream-level tags stay, so a phone video's rotation survives. No re-encoding.
 */
export async function stripVideoMetadata(input: string, output: string, container: string): Promise<void> {
  const fmt = formatFor(container);
  await run(
    FFMPEG,
    [
      "-nostdin", "-y", "-v", "error", "-i", input,
      "-map", "0:v:0", "-map", "0:a:0?",
      "-c", "copy",
      "-map_metadata", "-1", "-map_metadata:s:v", "0:s:v:0", "-map_metadata:s:a", "0:s:a:0",
      "-map_chapters", "-1",
      ...(fmt === "webm" ? [] : ["-movflags", "+faststart"]),
      "-f", fmt, output,
    ],
    30 * 60_000,
  );
}

/** A JPEG frame from early in the video (1 s in, or 10% for short clips), at most 1280 px wide. */
export async function videoPoster(input: string, output: string, durationSec: number): Promise<void> {
  const at = Math.min(1, durationSec * 0.1).toFixed(2);
  await run(FFMPEG, ["-nostdin", "-y", "-v", "error", "-ss", at, "-i", input, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", output], 120_000);
}

/**
 * Re-encode to MP4 (H.264 High + AAC, yuv420p, faststart) at the planned size, frame rate and
 * bitrate. Metadata is dropped. Audio is optional in the source.
 */
export async function transcodeVideo(input: string, output: string, plan: VideoPlan, durationSec: number, hasAudio: boolean, bitrateScale = 1): Promise<void> {
  const vk = Math.max(200, Math.round(plan.videoKbps * bitrateScale));
  const fps = Math.round(plan.fps * 1000) / 1000;
  await run(
    FFMPEG,
    [
      "-nostdin", "-y", "-v", "error", "-i", input,
      "-map", "0:v:0", ...(hasAudio ? ["-map", "0:a:0"] : []),
      "-map_metadata", "-1", "-map_chapters", "-1",
      "-vf", `scale=${plan.width}:${plan.height}:flags=lanczos,fps=${fps},format=yuv420p`,
      "-c:v", "libx264", "-preset", "medium", "-profile:v", "high",
      "-b:v", `${vk}k`, "-maxrate", `${vk}k`, "-bufsize", `${vk * 2}k`, "-g", String(Math.round(fps * 2)),
      ...(hasAudio ? ["-c:a", "aac", "-b:a", `${plan.audioKbps}k`, "-ar", "48000", "-ac", "2"] : []),
      "-movflags", "+faststart", "-f", "mp4", output,
    ],
    Math.max(10 * 60_000, durationSec * 10_000),
  );
}

export async function mediaToolsAvailable(): Promise<boolean> {
  try {
    await run(FFPROBE, ["-version"], 10_000);
    await run(FFMPEG, ["-version"], 10_000);
    return true;
  } catch {
    return false;
  }
}
