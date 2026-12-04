/**
 * Deterministic checks on AI output, run on every generation regardless of provider.
 * "block" findings must be fixed before the field can be accepted as-is; "warn" findings
 * are shown next to the field. The model-based safety check (moderation) is separate.
 */
export type GuardrailFinding = {
  pointer: string;
  severity: "block" | "warn";
  code: "invented_url" | "banned_claim" | "dont_word" | "unsourced_figure" | "promise";
  message: string;
  match: string;
};

export type GuardrailContext = {
  /** URLs the person gave (canonical URL + any in the notes). The only URLs allowed in output. */
  allowedUrls: string[];
  bannedClaims: string[];
  dontWords: string[];
  /** Everything the person wrote in the brief; figures that appear here are "sourced". */
  sourceText: string;
};

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"'\]]+/gi;
const FIGURE_RE = /(?<![\w.])(\d+(?:[.,]\d+)?)\s?(%|percent|per cent|x\b|times\b|lakh|crore|million|billion)/gi;
const PROMISE_RE = /\b(guarantee[sd]?|guaranteed results?|cures?|cured|risk[- ]free|no side[- ]effects|100% (?:safe|effective|natural)|double your|clinically proven|doctor[- ]recommended)\b/gi;

const normUrl = (u: string) =>
  u
    .replace(/[.,;:!?…]+$/, "")
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "")
    .toLowerCase();

export function extractUrls(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:!?…]+$/, ""));
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole-word, case-insensitive match that also works for non-Latin scripts. */
function containsPhrase(text: string, phrase: string): boolean {
  const p = phrase.trim();
  if (!p) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(p)}(?![\\p{L}\\p{N}])`, "iu").test(text);
}

export function checkText(pointer: string, text: string, ctx: GuardrailContext): GuardrailFinding[] {
  if (!text) return [];
  const out: GuardrailFinding[] = [];
  const allowed = new Set(ctx.allowedUrls.map(normUrl));
  for (const url of extractUrls(text)) {
    if (!allowed.has(normUrl(url))) {
      out.push({ pointer, severity: "block", code: "invented_url", match: url, message: `“${url}” wasn't in your brief. Remove it or add it to the brief's notes.` });
    }
  }
  for (const phrase of ctx.bannedClaims) {
    if (containsPhrase(text, phrase)) out.push({ pointer, severity: "block", code: "banned_claim", match: phrase, message: `Uses the banned phrase “${phrase}”.` });
  }
  for (const word of ctx.dontWords) {
    if (containsPhrase(text, word)) out.push({ pointer, severity: "warn", code: "dont_word", match: word, message: `Uses “${word}”, which your brand voice avoids.` });
  }
  const source = ctx.sourceText.toLowerCase();
  for (const m of text.matchAll(FIGURE_RE)) {
    if (!source.includes(m[1]!.toLowerCase())) {
      out.push({ pointer, severity: "warn", code: "unsourced_figure", match: m[0], message: `Check “${m[0]}”: that figure isn't in your brief.` });
    }
  }
  for (const m of text.matchAll(PROMISE_RE)) {
    if (!source.includes(m[0].toLowerCase())) {
      out.push({ pointer, severity: "warn", code: "promise", match: m[0], message: `“${m[0]}” is a promise. Make sure you can back it up.` });
    }
  }
  return dedupe(out);
}

function dedupe(findings: GuardrailFinding[]): GuardrailFinding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const k = `${f.pointer}|${f.code}|${f.match.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Run checks over every text value in a set of proposed changes. */
export function checkChanges(changes: Array<{ pointer: string; value: unknown }>, ctx: GuardrailContext): GuardrailFinding[] {
  return changes.flatMap((c) =>
    typeof c.value === "string"
      ? checkText(c.pointer, c.value, ctx)
      : Array.isArray(c.value)
        ? c.value.flatMap((v) => (typeof v === "string" ? checkText(c.pointer, v, ctx) : []))
        : [],
  );
}

/** URLs the person supplied: canonical URL plus anything in the notes/topic. */
export function allowedUrlsFrom(brief: { canonicalUrl: string | null; notes: string; topic: string }): string[] {
  return [...new Set([...(brief.canonicalUrl ? [brief.canonicalUrl] : []), ...extractUrls(brief.notes), ...extractUrls(brief.topic)])];
}
