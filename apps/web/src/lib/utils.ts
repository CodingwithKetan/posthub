import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "3 hours ago", "in 5 days". Seconds round to "now". */
export function relativeTime(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const diff = (new Date(iso).getTime() - now) / 1000;
  for (const [unit, secs] of UNITS) {
    if (Math.abs(diff) >= secs) return rtf.format(Math.round(diff / secs), unit);
  }
  return "just now";
}

export function formatTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(iso));
}

export function formatDateTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
}

export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
}

const compactFmt = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });

/** Always short (5,000 → "5K"): chart axes, where the ticks should read alike. */
export function short(n: number): string {
  return compactFmt.format(n);
}

/** 1,284 → "1.3K", 12,90,000 → "12.9L" (lakh), 1,30,00,000 → "1.3Cr". Under 10,000 in full. */
export function compact(n: number | null | undefined): string {
  if (n === null || n === undefined) return "–";
  return Math.abs(n) < 10_000 ? Math.round(n).toLocaleString("en-IN") : compactFmt.format(n);
}

/** In full, Indian grouping (12,34,567); a dash for "unknown". */
export function full(n: number | null | undefined): string {
  return n === null || n === undefined ? "–" : Math.round(n).toLocaleString("en-IN");
}
