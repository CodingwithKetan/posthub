"use client";

import { AlertCircle, AlertTriangle, Info, Loader2 } from "lucide-react";
import { PLATFORM_INFO, getAt, type Finding, type PlatformId, type RenderedPost } from "@posthub/core";
import type { MediaAssetDTO } from "@posthub/db";
import { Input, Select } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { PostPreview, type LinkCard } from "@/components/preview/previews";
import { cn } from "@/lib/utils";
import { languageLabel, type Pkg } from "./model";
import { WhatsAppOptions, type WhatsAppData } from "./whatsapp-options";

const ICON = { error: AlertCircle, warning: AlertTriangle, info: Info } as const;
const TONE = { error: "text-err", warning: "text-warn", info: "text-ink-3" } as const;

/** This platform's findings, worst first. Clicking one with a field jumps to it. */
export function PlatformChecks({ findings, primary, onJump }: { findings: Finding[]; primary: string; onJump: (f: Finding) => void }) {
  if (!findings.length) {
    return <p className="mb-5 rounded-lg bg-ok-wash px-3 py-2 text-sm font-medium text-ok">Fits every limit for this platform.</p>;
  }
  const order = { error: 0, warning: 1, info: 2 } as const;
  const sorted = [...findings].sort((a, b) => order[a.severity] - order[b.severity]);
  return (
    <ul className="mb-6 flex flex-col divide-y rounded-lg border" aria-label="Checks">
      {sorted.map((f, i) => {
        const Icon = ICON[f.severity];
        const lang = f.language !== primary ? languageLabel(f.language).split(" · ")[0] : null;
        const body = (
          <>
            <Icon className={cn("mt-0.5 size-4 shrink-0", TONE[f.severity])} aria-label={f.severity} />
            <span className={cn("min-w-0 flex-1 text-sm", f.severity === "info" ? "text-ink-2" : "text-ink")}>
              {lang && <span className="mr-1.5 rounded bg-sunken px-1.5 py-0.5 text-xs font-semibold text-ink-2">{lang}</span>}
              {f.message}
            </span>
          </>
        );
        return (
          <li key={`${f.code}${f.pointer}${f.language}${i}`}>
            {f.pointer ? (
              <button type="button" onClick={() => onJump(f)} className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-sunken/60">
                {body}
              </button>
            ) : (
              <div className="flex items-start gap-2.5 px-3 py-2.5">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div>
      <p className="mb-1.5 text-sm font-semibold">{label}</p>
      <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border bg-sunken p-0.5">
        {options.map(([v, l]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={cn("h-8 rounded-md px-3 text-sm font-medium transition-colors", value === v ? "bg-surface text-ink shadow-xs" : "text-ink-2 hover:text-ink")}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-6">
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-sm text-ink-2">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

/** YouTube's assignable categories (the same in every region we post to). */
const YT_CATEGORIES: Array<[string, string]> = [
  ["22", "People & Blogs"],
  ["1", "Film & Animation"],
  ["2", "Autos & Vehicles"],
  ["10", "Music"],
  ["15", "Pets & Animals"],
  ["17", "Sports"],
  ["19", "Travel & Events"],
  ["20", "Gaming"],
  ["23", "Comedy"],
  ["24", "Entertainment"],
  ["25", "News & Politics"],
  ["26", "Howto & Style"],
  ["27", "Education"],
  ["28", "Science & Technology"],
  ["29", "Nonprofits & Activism"],
];

/** Settings that aren't text: format, hashtag placement, link previews, privacy. */
export function PlatformOptions({
  platform,
  pkg,
  hasLink,
  images = [],
  onSet,
  whatsapp,
}: {
  platform: PlatformId;
  pkg: Pkg;
  hasLink: boolean;
  /** The post's images, for YouTube's thumbnail. */
  images?: Array<{ assetId: string; label: string }>;
  onSet: (pointer: string, value: unknown) => void;
  /** WhatsApp numbers' templates and the workspace's contact lists. */
  whatsapp?: { data: WhatsAppData | null; loading: boolean; onRefresh: () => Promise<string | null> };
}) {
  const at = (f: string) => getAt(pkg, `/platformOverrides/${platform}/${f}`);
  const set = (f: string, v: unknown) => onSet(`/platformOverrides/${platform}/${f}`, v);
  const rows: React.ReactNode[] = [];
  if (platform === "instagram") {
    rows.push(
      <Segmented key="fmt" label="Post as" value={at("format") === "story" ? "story" : "auto"} options={[["auto", "Feed, carousel or Reel"], ["story", "Story"]]} onChange={(v) => set("format", v === "story" ? "story" : undefined)} />,
      <Segmented
        key="tags"
        label="Hashtags go"
        value={at("hashtagPlacement") === "first_comment" ? "first_comment" : "caption"}
        options={[["caption", "At the end of the caption"], ["first_comment", "In the first comment"]]}
        onChange={(v) => set("hashtagPlacement", v)}
      />,
    );
  }
  if (platform === "telegram") {
    if (hasLink) rows.push(<ToggleRow key="lp" label="Show a link preview" hint="Telegram shows the first link's preview card under the message." checked={at("disableLinkPreview") !== true} onChange={(on) => set("disableLinkPreview", on ? undefined : true)} />);
    rows.push(<ToggleRow key="alt" label="Add image descriptions to the caption" hint="Telegram has no alt-text field. This appends each image's alt text, so screen-reader users get it." checked={at("appendAltTextToCaption") === true} onChange={(on) => set("appendAltTextToCaption", on || undefined)} />);
  }
  if (platform === "whatsapp" && whatsapp) {
    rows.push(<WhatsAppOptions key="wa" pkg={pkg} data={whatsapp.data} loading={whatsapp.loading} onSet={onSet} onRefresh={whatsapp.onRefresh} />);
  }
  if (platform === "youtube") {
    const privacy = ((at("privacyStatus") as string) ?? "private") as "private" | "unlisted" | "public";
    const thumb = (at("thumbnailAssetId") as string | undefined) ?? "";
    const playlists = ((at("playlistIds") as string[] | undefined) ?? []).join(", ");
    rows.push(
      <div key="priv">
        <Segmented label="Visibility" value={privacy} options={[["private", "Private"], ["unlisted", "Unlisted"], ["public", "Public"]]} onChange={(v) => set("privacyStatus", v)} />
        <p className="mt-1.5 text-sm text-ink-2">
          {privacy === "public"
            ? "When scheduled, the video is uploaded up to 2 hours early as private, and YouTube makes it public at the time."
            : privacy === "unlisted"
              ? "Anyone with the link can watch. It doesn’t show on the channel or in search."
              : "Only you and people you choose in YouTube Studio can watch."}
        </p>
      </div>,
      <label key="cat" className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">Category</span>
        <Select value={(at("categoryId") as string) ?? "22"} onChange={(e) => set("categoryId", e.target.value === "22" ? undefined : e.target.value)} className="w-64">
          {YT_CATEGORIES.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </label>,
      <label key="thumb" className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">Thumbnail</span>
        <Select value={thumb} onChange={(e) => set("thumbnailAssetId", e.target.value || undefined)} className="w-64" disabled={!images.length}>
          <option value="">Chosen by YouTube</option>
          {images.map((img) => (
            <option key={img.assetId} value={img.assetId}>
              {img.label}
            </option>
          ))}
        </Select>
        <span className="text-sm text-ink-2">
          {images.length ? "Cropped to 16:9, at least 640 px wide. Channels need phone verification for custom thumbnails." : "Add an image to this post to use it as the thumbnail. YouTube doesn’t post the image itself."}
        </span>
      </label>,
    );
    if (privacy === "public") rows.push(<ToggleRow key="notify" label="Notify subscribers" hint="YouTube may still skip notifications for some uploads." checked={at("notifySubscribers") !== false} onChange={(on) => set("notifySubscribers", on ? undefined : false)} />);
    rows.push(
      <label key="pl" className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">Add to playlists</span>
        <Input
          placeholder="Playlist IDs, comma-separated (PL…)"
          defaultValue={playlists}
          onBlur={(e) => {
            const ids = e.target.value.split(/[\s,]+/).map((x) => x.trim()).filter((x) => /^[\w-]{10,64}$/.test(x));
            set("playlistIds", ids.length ? [...new Set(ids)].slice(0, 10) : undefined);
          }}
        />
        <span className="text-sm text-ink-2">Optional. The ID is in the playlist&apos;s address after list=. Each one uses 50 units of the day&apos;s quota.</span>
      </label>,
    );
  }
  if (platform === "medium") {
    rows.push(
      <Segmented
        key="status"
        label="Publish as"
        value={(at("publishStatus") as string) ?? "draft"}
        options={[["draft", "Draft on Medium"], ["unlisted", "Unlisted"], ["public", "Public"]]}
        onChange={(v) => set("publishStatus", v)}
      />,
      <label key="license" className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">License</span>
        <Select value={(at("license") as string) ?? "all-rights-reserved"} onChange={(e) => set("license", e.target.value === "all-rights-reserved" ? undefined : e.target.value)} className="w-72">
          {MEDIUM_LICENSE_LABELS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
      </label>,
      <label key="canon" className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">Canonical link</span>
        <Input
          type="url"
          placeholder={(getAt(pkg, "/core/canonicalUrl") as string | undefined) || "https://yoursite.com/the-original"}
          defaultValue={(at("canonicalUrl") as string) ?? ""}
          onBlur={(e) => set("canonicalUrl", /^https?:\/\/\S+\.\S+/.test(e.target.value.trim()) ? e.target.value.trim() : undefined)}
        />
        <span className="text-sm text-ink-2">Where the story first appeared. Medium links to it, so search engines credit your site. Empty: the post’s link is used.</span>
      </label>,
    );
    if ((at("publishStatus") ?? "draft") === "public") {
      rows.push(<ToggleRow key="notify" label="Notify followers" hint="Only for profiles with an API token; when you paste it yourself, Medium asks you." checked={at("notifyFollowers") === true} onChange={(on) => set("notifyFollowers", on || undefined)} />);
    }
  }
  if (platform === "facebook" && hasLink) {
    const lp = (at("linkPreview") ?? {}) as { title?: string; description?: string };
    rows.push(
      <div key="lp" className="flex flex-col gap-3">
        <div>
          <p className="text-sm font-semibold">Link preview text</p>
          <p className="text-sm text-ink-2">Optional. Facebook uses these only for links on a domain your Page has verified; otherwise it shows the page&apos;s own title and description.</p>
        </div>
        <Input aria-label="Link preview title" placeholder="Title from the page" value={lp.title ?? ""} maxLength={200} onChange={(e) => set("linkPreview", { ...lp, title: e.target.value || undefined })} />
        <Input aria-label="Link preview description" placeholder="Description from the page" value={lp.description ?? ""} maxLength={500} onChange={(e) => set("linkPreview", { ...lp, description: e.target.value || undefined })} />
      </div>,
    );
  }
  if (!rows.length) return null;
  return (
    <section className="mt-8 border-t pt-6">
      <h3 className="mb-4 text-xs font-bold tracking-wide text-ink-3 uppercase">{PLATFORM_INFO[platform].name} settings</h3>
      <div className="flex flex-col gap-5">{rows}</div>
    </section>
  );
}

const MEDIUM_LICENSE_LABELS: Array<[string, string]> = [
  ["all-rights-reserved", "All rights reserved"],
  ["cc-40-by", "CC BY 4.0"],
  ["cc-40-by-sa", "CC BY-SA 4.0"],
  ["cc-40-by-nd", "CC BY-ND 4.0"],
  ["cc-40-by-nc", "CC BY-NC 4.0"],
  ["cc-40-by-nc-nd", "CC BY-NC-ND 4.0"],
  ["cc-40-by-nc-sa", "CC BY-NC-SA 4.0"],
  ["cc-40-zero", "CC0 (no rights reserved)"],
  ["public-domain", "Public domain"],
];

/** The preview column: language picker, the preview, and what happens to the media. */
export function PreviewColumn({
  post,
  languages,
  primary,
  language,
  onLanguage,
  brand,
  assets,
  link,
  linkState,
}: {
  post: RenderedPost;
  languages: string[];
  primary: string;
  language: string;
  onLanguage: (l: string) => void;
  brand: string;
  assets: Record<string, MediaAssetDTO | undefined>;
  link: LinkCard | null;
  linkState: "idle" | "loading" | "error";
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold tracking-wide text-ink-3 uppercase">Preview</p>
        {languages.length > 1 && (
          <Select aria-label="Preview language" value={language} onChange={(e) => onLanguage(e.target.value)} className="h-8 w-auto text-sm">
            {languages.map((l) => (
              <option key={l} value={l}>
                {languageLabel(l).split(" · ")[0]}
                {l === primary ? " (main)" : ""}
              </option>
            ))}
          </Select>
        )}
      </div>
      <PostPreview post={post} brand={brand} assets={assets} link={link} />
      {linkState === "loading" && (
        <p className="inline-flex items-center gap-1.5 text-xs text-ink-3">
          <Loader2 className="size-3 animate-spin" aria-hidden /> Fetching the link preview…
        </p>
      )}
      <p className="text-xs text-ink-3">Approximate. The platform&apos;s own app decides fonts and exact cut-off points.</p>
    </div>
  );
}
