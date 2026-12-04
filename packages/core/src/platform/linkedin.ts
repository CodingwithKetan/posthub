/**
 * LinkedIn's "little text" format for post commentary. These characters are markup there and must
 * be escaped with a backslash wherever they appear, or LinkedIn drops or mangles the text:
 *   | { } @ [ ] ( ) < > # \ * _ ~
 * The one exception is a hashtag: "#" followed by a word stays as it is, which is how LinkedIn
 * makes it a hashtag. Mentions aren't written by PostHub, so every "@" is escaped.
 * Source: LinkedIn Marketing API docs, "Little Text Format" (li-lms-2026-11).
 */
const RESERVED = /[|{}@[\]()<>#\\*_~]/;
/** A hashtag: "#" then letters, marks or digits, not inside a word (so "C#" or "a#b" aren't tags). */
const HASHTAG_WORD = /^[\p{L}\p{M}\p{N}]*[\p{L}\p{M}][\p{L}\p{M}\p{N}]*/u;

export function escapeLittleText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (!RESERVED.test(c)) {
      out += c;
      continue;
    }
    if (c === "#") {
      const before = i === 0 ? "" : text[i - 1]!;
      const word = HASHTAG_WORD.exec(text.slice(i + 1))?.[0];
      if (word && !/[\p{L}\p{M}\p{N}_&#/]/u.test(before)) {
        out += `#${word}`;
        i += word.length;
        continue;
      }
    }
    out += `\\${c}`;
  }
  return out;
}

/** The post's public address, from the id LinkedIn returns (urn:li:share:… or urn:li:ugcPost:…). */
export const linkedinPostUrl = (urn: string) => `https://www.linkedin.com/feed/update/${urn}/`;
