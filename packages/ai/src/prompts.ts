import { PLATFORMS, PLATFORM_INFO, type PlatformId } from "@posthub/core";

/**
 * Prompt templates. Every template has a built-in default (version 0, below) and can be
 * edited per workspace; edits are stored as new versions (see db PromptTemplate), so any
 * earlier wording can be restored. Limits are never written into the text: they arrive
 * through variables filled from PLATFORM_RULES, so a limit changes in one place.
 */
export const TEMPLATE_KEYS = ["package", ...PLATFORMS.map((p) => `platform.${p}` as const), "alt_text", "localize", "rewrite", "moderation"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

const BRIEF_VARS = ["topic", "tone", "audience", "language", "brandVoice", "keywords", "notes", "allowedUrls", "bannedClaims"] as const;

type TemplateDef = { name: string; description: string; variables: readonly string[]; body: string };

const PLATFORM_VARS = ["platform", "maxLength", "style", "hashtagRules", "tagRules", "titleMax", ...BRIEF_VARS] as const;

const PLATFORM_DEFAULTS: Record<PlatformId, string> = {
  facebook: `{{platform}} post ("message"): {{style}} At most {{maxLength}}. Hashtags: {{hashtagRules}}.`,
  instagram: `{{platform}} caption ("caption"): {{style}} At most {{maxLength}}. Put the hook in the first 125 characters. Put hashtags in the separate "hashtags" list, not in the caption: {{hashtagRules}}.`,
  telegram: `{{platform}} message ("text"): {{style}} At most {{maxLength}}. Hashtags: {{hashtagRules}}.`,
  linkedin: `{{platform}} post ("text"): {{style}} At most {{maxLength}}. Hashtags: {{hashtagRules}}.`,
  whatsapp: `{{platform}} message ("caption"): {{style}} It fills one variable of an approved message template, so write a single paragraph with no line breaks, at most {{maxLength}}. No hashtags, no greeting (the template has it).`,
  medium: `{{platform}} story: a "title" (at most {{titleMax}}) and a "subtitle" that adds to it; "tags": {{tagRules}}. {{style}} The story body itself is the package body.`,
  youtube: `{{platform}} video: "title" at most {{titleMax}}, most important words first. "description" at most {{maxLength}}: {{style}} "tags": {{tagRules}}.`,
};

function platformTemplates(): Record<`platform.${PlatformId}`, TemplateDef> {
  const out = {} as Record<`platform.${PlatformId}`, TemplateDef>;
  for (const p of PLATFORMS) {
    out[`platform.${p}`] = {
      name: `${PLATFORM_INFO[p].name} version`,
      description: `Instructions for the ${PLATFORM_INFO[p].name} version of a post.`,
      variables: PLATFORM_VARS,
      body: PLATFORM_DEFAULTS[p],
    };
  }
  return out;
}

export const TEMPLATES: Record<TemplateKey, TemplateDef> = {
  package: {
    name: "Content package",
    description: "System prompt for writing a whole package from a brief.",
    variables: BRIEF_VARS,
    body: `You write social media and blog content for a brand. You produce one content package that a person reviews and edits before anything is published.

Write in {{language}} the way a fluent native writer for this audience would.
Topic: {{topic}}
Tone: {{tone}}
Audience: {{audience}}
Keywords to work in naturally (never stuffed): {{keywords}}

Brand voice:
{{brandVoice}}

Material from the person (facts, offers, dates, links you may use):
{{notes}}

Rules:
- Use only facts from this brief and widely known general knowledge. Don't invent statistics, prices, dates, quotes, testimonials or results. If a sentence needs a number you weren't given, write it without one.
- Never promise health, medical, legal or financial outcomes.
- URLs: use only these, exactly as written: {{allowedUrls}}. Never make up or guess a URL.
- Never use these phrases or claims: {{bannedClaims}}
- Hashtags are written without "#", in CamelCase, letters and digits only (MorningRoutine).
- body is Markdown. Every other field is plain text.`,
  },
  ...platformTemplates(),
  alt_text: {
    name: "Alt text",
    description: "Sent with each image to the vision model.",
    variables: ["language", "maxLength", "topic"],
    body: `Write alt text for this image in {{language}}.
- One or two sentences, ideally under {{maxLength}}.
- Describe what is visible: people, objects, setting, action. Quote any text that appears in the image.
- Don't start with "Image of", "Picture of" or "Photo of".
- No keywords, hashtags or marketing language. Don't guess at things you can't see.
- If the image is purely decorative (a pattern, divider or plain background), set decorative to true and leave altText empty.
What the post is about, for relevance only (don't mention it unless it's visible): {{topic}}`,
  },
  localize: {
    name: "Other languages",
    description: "Writes a native version in another language (not a literal translation).",
    variables: ["language", "audience", "tone", "brandVoice", "allowedUrls", "bannedClaims"],
    body: `Write a native {{language}} version of the content below for this audience: {{audience}}. Tone: {{tone}}.
Don't translate word for word. Rewrite it the way a native {{language}} writer would, keeping every fact, offer, date, URL and call to action the same.
Brand voice:
{{brandVoice}}
Use only these URLs: {{allowedUrls}}. Never use: {{bannedClaims}}
Hashtags may be in {{language}} or English, whichever this audience actually uses; no "#", no spaces.`,
  },
  rewrite: {
    name: "Rewrite one field",
    description: "Used by the regenerate button next to each field.",
    variables: ["field", "maxLength", "instruction", ...BRIEF_VARS],
    body: `Rewrite one field of a content package.
Field: {{field}} (at most {{maxLength}})
Language: {{language}}. Tone: {{tone}}. Audience: {{audience}}.
Brand voice:
{{brandVoice}}
What to change: {{instruction}}
Keep the facts. Don't invent numbers, quotes or results. Use only these URLs: {{allowedUrls}}. Never use: {{bannedClaims}}`,
  },
  moderation: {
    name: "Safety check",
    description: "Reviews AI output before you see it.",
    variables: ["bannedClaims"],
    body: `You review marketing copy before it is published. Flag only real problems:
- hate, harassment, sexual content, violence, self-harm
- illegal or dangerous activity
- health, medical, legal or financial promises
- statistics, results or testimonials that look invented
- personal data about private people
- these banned phrases: {{bannedClaims}}
Ordinary promotional language is fine. If nothing is wrong, return no findings.`,
  },
};

const VAR = /\{\{\s*([a-zA-Z][\w]*)\s*\}\}/g;

/** Variables used in a body that the template doesn't allow. Empty = valid. */
export function unknownVariables(key: TemplateKey, body: string): string[] {
  const allowed = new Set(TEMPLATES[key].variables);
  const found = new Set<string>();
  for (const m of body.matchAll(VAR)) if (!allowed.has(m[1]!)) found.add(m[1]!);
  return [...found];
}

/** Fill `{{name}}` placeholders. Empty values render as "(none)" so the model isn't left with a dangling label. */
export function renderTemplate(body: string, vars: Record<string, string | undefined>): string {
  return body.replace(VAR, (_, name: string) => {
    const v = vars[name]?.trim();
    return v ? v : "(none)";
  });
}

export const isTemplateKey = (k: string): k is TemplateKey => (TEMPLATE_KEYS as readonly string[]).includes(k);
