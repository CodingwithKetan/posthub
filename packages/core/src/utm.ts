/**
 * UTM parameters added to links in a post, so analytics can tell which platform and account
 * brought a visitor. Only links to the workspace's own domains are tagged (tagging other people's
 * links is noise for them and useless for you), a link that already has any utm_ parameter is
 * left as it is, and media links are never touched. Medium's canonical link is never tagged:
 * search engines must see the clean original.
 */
import { z } from "zod";
import { PLATFORMS, type PlatformId } from "./platforms";

const Param = z
  .string()
  .trim()
  .max(100)
  .regex(/^[\p{L}\p{N} ._\-+/]*$/u, "Letters, digits, spaces and . _ - + / only");

/** A domain like example.com (subdomains count too). */
const Domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((d) => d.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, ""))
  .pipe(z.string().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Use a domain like example.com"));

export const UTM_CONTENT_MODES = ["account", "none"] as const;

export const UtmPlatformRule = z.object({ source: Param.min(1, "Add a source"), medium: Param.min(1, "Add a medium") });
export type UtmPlatformRule = z.infer<typeof UtmPlatformRule>;

export const UtmSettingsInput = z.object({
  enabled: z.boolean(),
  domains: z.array(Domain).max(50),
  platforms: z.object(Object.fromEntries(PLATFORMS.map((p) => [p, UtmPlatformRule])) as Record<PlatformId, typeof UtmPlatformRule>),
  /** utm_content: the account's handle (tells accounts apart), or nothing. */
  content: z.enum(UTM_CONTENT_MODES),
});
export type UtmSettings = z.infer<typeof UtmSettingsInput>;

/** Per account: turn it off, or use other values than the platform's. Empty means "the workspace's". */
export const AccountUtmInput = z.object({
  off: z.boolean().default(false),
  source: Param.default(""),
  medium: Param.default(""),
  content: Param.default(""),
});
export type AccountUtm = z.infer<typeof AccountUtmInput>;

export const UTM_DEFAULTS: UtmSettings = {
  enabled: true,
  domains: [],
  platforms: {
    facebook: { source: "facebook", medium: "social" },
    instagram: { source: "instagram", medium: "social" },
    telegram: { source: "telegram", medium: "social" },
    whatsapp: { source: "whatsapp", medium: "social" },
    medium: { source: "medium", medium: "social" },
    linkedin: { source: "linkedin", medium: "social" },
    youtube: { source: "youtube", medium: "social" },
  },
  content: "account",
};

/** What renderPost needs: the domains, and the fixed parameters for this platform and account. */
export type UtmRender = { domains: string[]; source: string; medium: string; content?: string };

/** The workspace's rules for one platform and (optionally) account. Null: nothing is tagged. */
export function utmFor(
  settings: Partial<UtmSettings> | null | undefined,
  platform: PlatformId,
  account?: { handle?: string | null; displayName?: string; utm?: Partial<AccountUtm> | null } | null,
): UtmRender | null {
  const s = { ...UTM_DEFAULTS, ...(settings ?? {}), platforms: { ...UTM_DEFAULTS.platforms, ...(settings?.platforms ?? {}) } };
  if (!s.enabled || !s.domains.length || account?.utm?.off) return null;
  const rule = s.platforms[platform] ?? UTM_DEFAULTS.platforms[platform];
  const own = account?.utm ?? {};
  let content = own.content?.trim() || "";
  if (!content && s.content === "account" && account) content = slugifyParam(account.handle || account.displayName || "");
  return { domains: s.domains, source: own.source?.trim() || rule.source, medium: own.medium?.trim() || rule.medium, ...(content ? { content } : {}) };
}

export const slugifyParam = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

/** utm_campaign for a post: its own campaign, else its slug, else its title. */
export function utmCampaign(pkg: { core?: { utmCampaign?: string; topic?: string }; seo?: { slug?: string }; text?: { title?: string } } | null | undefined): string {
  return pkg?.core?.utmCampaign?.trim() || pkg?.seo?.slug?.trim() || slugifyParam(pkg?.text?.title || pkg?.core?.topic || "") || "post";
}

const hostMatches = (host: string, domains: string[]) => {
  const h = host.toLowerCase().replace(/^www\./, "");
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
};

/** Tag one URL when it points at an own domain and has no utm_ parameter yet. */
export function tagUrl(url: string, utm: UtmRender, campaign: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (!/^https?:$/.test(u.protocol) || !hostMatches(u.hostname, utm.domains)) return url;
  if ([...u.searchParams.keys()].some((k) => k.toLowerCase().startsWith("utm_"))) return url;
  const add = new URLSearchParams({ utm_source: utm.source, utm_medium: utm.medium, utm_campaign: campaign, ...(utm.content ? { utm_content: utm.content } : {}) });
  // Keep the original text as it was (no re-encoding of its path or query), add ours before any #.
  const hash = url.indexOf("#");
  const head = hash === -1 ? url : url.slice(0, hash);
  const tail = hash === -1 ? "" : url.slice(hash);
  const sep = head.includes("?") ? (head.endsWith("?") || head.endsWith("&") ? "" : "&") : "?";
  return `${head}${sep}${add.toString()}${tail}`;
}

// A URL in text, stopping at spaces, quotes, angle brackets and a closing bracket; trailing
// punctuation is not part of it ("see https://x.com/a." → "https://x.com/a").
const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;
const TRAIL = /[.,;:!?…]+$/;

/**
 * Rewrite every URL in a piece of text with fn (UTM tags, short links). `html`: the text is HTML
 * (Telegram), so fn sees & where the text has &amp;, and its answer is written back escaped.
 * Markdown images (![alt](url)) are left alone.
 */
export function mapUrls(text: string, fn: (url: string) => string, opts: { html?: boolean } = {}): string {
  if (!text) return text;
  const images: string[] = [];
  const masked = text.replace(/!\[[^\]]*\]\([^)]*\)/g, (m) => {
    images.push(m);
    return `\u0000${images.length - 1}\u0000`;
  });
  const out = masked.replace(URL_RE, (raw) => {
    const trail = raw.match(TRAIL)?.[0] ?? "";
    const url = trail ? raw.slice(0, -trail.length) : raw;
    if (opts.html) {
      const plain = url.replace(/&amp;/g, "&");
      const next = fn(plain);
      return (next === plain ? url : next.replace(/&/g, "&amp;")) + trail;
    }
    return fn(url) + trail;
  });
  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => images[Number(i)]!);
}

/** Every distinct URL in a piece of text, as mapUrls would see it. */
export function urlsIn(text: string, opts: { html?: boolean } = {}): string[] {
  const found = new Set<string>();
  mapUrls(text, (u) => (found.add(u), u), opts);
  return [...found];
}

/** Tag every own-domain URL in a piece of text (see mapUrls). */
export function tagText(text: string, utm: UtmRender, campaign: string, opts: { html?: boolean } = {}): string {
  return mapUrls(text, (u) => tagUrl(u, utm, campaign), opts);
}
