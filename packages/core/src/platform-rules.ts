import type { CountMode } from "./text/length";
import type { PlatformId } from "./platforms";

/**
 * Per-platform content rules as data. AI prompts read this table (never hardcode limits
 * in prompt text), and the Phase 3 validators will read the same table, so a limit is
 * changed in exactly one place.
 */
export type TextLimit = { max: number; mode: CountMode; warnAbove?: number; note?: string };

export type PlatformRules = {
  /** The main text field the platform shows, and its limit. */
  mainText: { field: string; label: string; limit: TextLimit; withMediaLimit?: TextLimit };
  title?: TextLimit;
  hashtags: { max: number; recommended: [number, number]; placement: string };
  tags?: { maxCount: number; maxLength?: number; maxTotalChars?: number; note: string };
  /** Where alt text goes on this platform, in plain words for the prompt and the UI. */
  altText: "supported" | "not_supported" | "markdown";
  /** Writing guidance handed to the model. Style, not limits. */
  style: string;
};

export const PLATFORM_RULES: Record<PlatformId, PlatformRules> = {
  facebook: {
    mainText: { field: "message", label: "Post text", limit: { max: 63_206, mode: "graphemes", warnAbove: 500, note: "Short posts get more engagement" } },
    hashtags: { max: 5, recommended: [0, 3], placement: "end of the post, optional" },
    altText: "supported",
    style: "Conversational, scannable. Hook in the first line. Plain text, no Markdown.",
  },
  instagram: {
    mainText: { field: "caption", label: "Caption", limit: { max: 2_200, mode: "graphemes", warnAbove: 125, note: "Only the first 125 characters show before “…more”" } },
    hashtags: { max: 30, recommended: [5, 12], placement: "end of the caption or in the first comment" },
    altText: "supported",
    style: "Hook in the first 125 characters. Short paragraphs, line breaks, a few emoji at most. Plain text, no links (links aren't clickable).",
  },
  linkedin: {
    // Commentary is sent in LinkedIn's "little text" format, where ( ) [ ] { } < > @ | * _ ~ \ are
    // escaped with a backslash. The limit is checked on the text as sent (see checkPost).
    mainText: { field: "text", label: "Post text", limit: { max: 3_000, mode: "graphemes", warnAbove: 210, note: "LinkedIn shows about the first 210 characters before “…more”" } },
    hashtags: { max: 5, recommended: [0, 3], placement: "end of the post, optional" },
    altText: "supported",
    style: "Professional but personal, first person. The first two lines carry the point (the rest hides behind “…more”). Short paragraphs with blank lines between. Plain text: Markdown shows as typed. Links are fine.",
  },
  telegram: {
    mainText: { field: "text", label: "Message", limit: { max: 4_096, mode: "utf16" }, withMediaLimit: { max: 1_024, mode: "utf16", note: "Captions on photos and videos" } },
    hashtags: { max: 5, recommended: [0, 3], placement: "end of the message, optional" },
    altText: "not_supported",
    style: "Clear and direct. Short paragraphs. Markdown: **bold** for emphasis only where it helps, [text](url) for links.",
  },
  whatsapp: {
    mainText: { field: "caption", label: "Message", limit: { max: 1_024, mode: "utf16" } },
    hashtags: { max: 5, recommended: [0, 0], placement: "not usually used" },
    altText: "not_supported",
    style: "Personal and brief, like a message from a business people opted in to hear from. One clear call to action.",
  },
  medium: {
    mainText: { field: "body", label: "Story", limit: { max: 100_000, mode: "graphemes" } },
    title: { max: 100, mode: "graphemes", warnAbove: 60 },
    hashtags: { max: 0, recommended: [0, 0], placement: "not used; Medium uses tags" },
    tags: { maxCount: 5, maxLength: 25, note: "Up to 5 tags, 25 characters each" },
    altText: "markdown",
    style: "Long-form, well structured Markdown with headings. A subtitle that adds to the title.",
  },
  youtube: {
    mainText: { field: "description", label: "Description", limit: { max: 5_000, mode: "utf8Bytes", note: "Counted in bytes: Hindi and emoji use more" } },
    title: { max: 100, mode: "graphemes", warnAbove: 60, note: "Titles over 60 characters get cut off in search" },
    hashtags: { max: 15, recommended: [3, 3], placement: "3 hashtags in the description" },
    tags: { maxCount: 500, maxTotalChars: 500, note: "All tags together ≤500 characters; primary keyword first" },
    altText: "not_supported",
    style: "The first two lines carry the hook and the main link. Then detail. Hashtags at the end.",
  },
};
