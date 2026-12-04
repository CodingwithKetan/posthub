/**
 * Hashtag cleaner. Output is stored WITHOUT '#'; adapters add it.
 *   "morning routine" → "MorningRoutine", "#self-care!!" → "SelfCare", "chai ☕" → "Chai"
 * CamelCase makes multi-word tags readable for screen readers (#MorningRoutine, not
 * #morningroutine). Mixed-case words keep their inner capitals ("iPhone" → "IPhone"), and
 * short acronyms stay upper-case ("NASA"); longer all-caps words become "Hello".
 * Scripts without case (Devanagari etc.) pass through unchanged.
 */
export function cleanHashtag(raw: string): string | null {
  const words = raw
    .normalize("NFC")
    .replace(/^#+/, "")
    .split(/[^\p{L}\p{M}\p{N}_]+/u)
    .filter(Boolean);
  if (words.length === 0) return null;
  const joined = words
    .map((w) => (w === w.toLowerCase() || w === w.toUpperCase() && w.length > 4 ? capitalize(w.toLowerCase()) : capitalize(w)))
    .join("");
  if (/^\d+$/.test(joined)) return null; // platforms ignore all-digit tags
  return joined.slice(0, 100);
}

function capitalize(w: string): string {
  const [first = "", ...rest] = [...w];
  return first.toLocaleUpperCase() + rest.join("");
}

/** Clean, drop empties and banned tags, dedupe case-insensitively (first spelling wins). */
export function cleanHashtags(raw: string[], opts: { banned?: string[]; max?: number } = {}): string[] {
  const banned = new Set((opts.banned ?? []).map((b) => (cleanHashtag(b) ?? "").toLowerCase()).filter(Boolean));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of raw) {
    const tag = cleanHashtag(r);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key) || banned.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (opts.max !== undefined && out.length >= opts.max) break;
  }
  return out;
}

/** Hashtags derived from generic tags ("derived" provenance). */
export const hashtagsFromTags = (tags: string[], max?: number) => cleanHashtags(tags, { max });
