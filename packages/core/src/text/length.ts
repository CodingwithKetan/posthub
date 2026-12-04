/**
 * Platforms disagree on what a "character" is, so validators pick a counting mode:
 *  - graphemes: what a person sees (👩‍👩‍👧‍👦 = 1, क्षि = 1). Default for UI counters.
 *  - utf16:     JavaScript string length; what Telegram counts.
 *  - utf8Bytes: what YouTube's description limit (5000 bytes) counts.
 */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function graphemeLength(s: string): number {
  let n = 0;
  for (const _ of segmenter.segment(s)) n++;
  return n;
}

export const utf16Length = (s: string): number => s.length;

const encoder = new TextEncoder();
export const utf8ByteLength = (s: string): number => encoder.encode(s).length;

export type CountMode = "graphemes" | "utf16" | "utf8Bytes";

export function measure(s: string, mode: CountMode): number {
  switch (mode) {
    case "graphemes":
      return graphemeLength(s);
    case "utf16":
      return utf16Length(s);
    case "utf8Bytes":
      return utf8ByteLength(s);
  }
}
