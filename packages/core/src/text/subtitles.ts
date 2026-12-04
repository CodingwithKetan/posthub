/**
 * Caption files (SRT and WebVTT): just enough parsing to tell a real caption file from anything
 * else, and to say what's in it (how many cues, how long). YouTube does the real rendering.
 * Pure and browser-safe.
 */
export type SubtitleFormat = "srt" | "vtt";

export type SubtitleFacts = {
  format: SubtitleFormat;
  cues: number;
  /** End of the last cue, in seconds. */
  endSec: number;
  /** Problems that make the file unusable. Empty when it's fine. */
  errors: string[];
  /** Fine to upload, but worth knowing. */
  warnings: string[];
};

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[,.](\d{3})`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s+-->\s+${TIME}`);

const seconds = (h: string | undefined, m: string, s: string, ms: string) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;

/** Which format the text is, or null if it's neither. */
export function sniffSubtitles(text: string): SubtitleFormat | null {
  const t = text.replace(/^﻿/, "");
  if (/^WEBVTT(?:[ \t].*)?(?:\r?\n|$)/.test(t)) return "vtt";
  const lines = t.split(/\r?\n/).map((l) => l.trim());
  const first = lines.findIndex((l) => l !== "");
  if (first >= 0 && /^\d+$/.test(lines[first]!) && TIMING.test(lines[first + 1] ?? "")) return "srt";
  return null;
}

export function parseSubtitles(text: string, format?: SubtitleFormat): SubtitleFacts {
  const t = text.replace(/^﻿/, "");
  const fmt = format ?? sniffSubtitles(t) ?? "srt";
  const errors: string[] = [];
  const warnings: string[] = [];
  if (sniffSubtitles(t) !== fmt) errors.push(fmt === "vtt" ? "A WebVTT file must start with the line WEBVTT." : "This doesn't look like an SRT file (a number, then a line like 00:00:01,000 --> 00:00:04,000).");

  let cues = 0;
  let endSec = 0;
  let lastStart = -1;
  let unordered = false;
  const lines = t.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const m = TIMING.exec(line);
    if (!m) continue;
    const start = seconds(m[1], m[2]!, m[3]!, m[4]!);
    const end = seconds(m[5], m[6]!, m[7]!, m[8]!);
    cues++;
    if (end < start && errors.length < 5) errors.push(`Line ${i + 1}: the cue ends before it starts.`);
    if (start < lastStart) unordered = true;
    lastStart = start;
    endSec = Math.max(endSec, end);
  }
  if (!cues && !errors.length) errors.push("There are no timed captions in this file.");
  if (unordered) warnings.push("Some captions are out of order. YouTube sorts them by time.");
  return { format: fmt, cues, endSec, errors, warnings };
}
