"use client";

import { useState, type ReactNode } from "react";
import {
  Bookmark,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  Globe,
  Heart,
  MessageCircle,
  MoreHorizontal,
  Music2,
  Phone,
  Play,
  Repeat2,
  Reply,
  Send,
  Share2,
  ThumbsUp,
} from "lucide-react";
import { formatDuration, graphemeLength, type RenderedMedia, type RenderedPost } from "@posthub/core";
import type { MediaAssetDTO } from "@posthub/db";
import { cn } from "@/lib/utils";
import { MarkdownView, SocialText, TelegramHtml, WhatsAppText } from "./rich-text";

/**
 * "Looks like the real post" previews. Each takes the rendered post (the exact text, markup,
 * hashtags and media the adapter will send) and lays it out the way the platform does: where
 * text is cut off, how images are cropped, where hashtags and link cards go. Shapes and
 * spacing follow each platform; logos and artwork are not copied.
 */
export type LinkCard = { url: string; domain: string; title: string; description: string; image: string | null; siteName: string };
export type PreviewProps = {
  post: RenderedPost;
  brand: string;
  assets: Record<string, MediaAssetDTO | undefined>;
  link: LinkCard | null;
};

// ---------- media helpers ----------
function mediaSrc(m: RenderedMedia, assets: PreviewProps["assets"]): { src: string | null; exact: boolean } {
  const a = assets[m.assetId];
  const v = m.variant ? a?.variants.find((x) => x.key === m.variant) : undefined;
  if (m.type === "image") {
    if (v?.status === "ready" && v.mimeType?.startsWith("image/")) return { src: `/api/media/${m.assetId}?variant=${encodeURIComponent(v.key)}`, exact: true };
    return { src: `/api/media/${m.assetId}?size=thumb`, exact: false };
  }
  return { src: a?.hasPoster ? `/api/media/${m.assetId}?size=thumb` : null, exact: false };
}

/** The shape the platform shows: the planned crop when there is one, else the item's own shape. */
const shapeOf = (m: RenderedMedia) => (m.plan?.ok && "cropAspect" in m.plan && m.plan.cropAspect ? m.plan.cropAspect : m.width && m.height ? m.width / m.height : 1);

const duration = (s?: number) => {
  if (!s) return "";
  const t = Math.round(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** `tile`: a cell of a platform's own photo grid, which the platform crops, so it always fills. */
function Media({ m, assets, aspect, fit = "cover", className, rounded, tile }: { m: RenderedMedia; assets: PreviewProps["assets"]; aspect?: number; fit?: "cover" | "contain"; className?: string; rounded?: string; tile?: boolean }) {
  const { src, exact } = mediaSrc(m, assets);
  const ratio = aspect ?? shapeOf(m);
  return (
    <div className={cn("relative w-full overflow-hidden bg-[#e9ebee]", fit === "contain" && "bg-black", rounded, className)} style={{ aspectRatio: String(ratio) }}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated media preview
        <img src={src} alt={m.type === "image" ? m.altText : ""} className={cn("absolute inset-0 size-full", tile ? "object-cover" : exact ? "object-contain" : fit === "contain" ? "object-contain" : "object-cover")} />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-xs text-white/70">Preparing…</span>
      )}
      {m.type === "video" && (
        <>
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid size-12 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm">
              <Play className="ml-0.5 size-5 fill-current" aria-hidden />
            </span>
          </span>
          {m.durationSec ? <span className="num absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold text-white">{duration(m.durationSec)}</span> : null}
        </>
      )}
    </div>
  );
}

function Avatar({ name, size = 40, ring, square, color = "#2b59ff" }: { name: string; size?: number; ring?: boolean; square?: boolean; color?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]?.toUpperCase()).join("") || "P";
  const inner = (
    <span className={cn("grid shrink-0 place-items-center font-bold text-white", square ? "rounded-md" : "rounded-full")} style={{ width: size, height: size, background: color, fontSize: size * 0.38 }}>
      {initials}
    </span>
  );
  if (!ring) return inner;
  return <span className="shrink-0 rounded-full bg-[conic-gradient(from_200deg,#feda75,#fa7e1e,#d62976,#962fbf,#4f5bd5,#feda75)] p-[2px]"><span className="block rounded-full bg-white p-[2px]">{inner}</span></span>;
}

/** Text cut where the platform cuts it, with the platform's "more" link. */
function Truncated({ text, limit, more, render, lines, spaced }: { text: string; limit: number; more: string; render: (s: string) => ReactNode; lines?: number; spaced?: boolean }) {
  const [open, setOpen] = useState(false);
  const cut = !open && graphemeLength(text) > limit;
  const lineCut = !open && lines !== undefined && text.split("\n").length > lines;
  if (!cut && !lineCut) return <>{render(text)}</>;
  let shown = cut ? [...new Intl.Segmenter().segment(text)].slice(0, limit).map((s) => s.segment).join("") : text;
  if (lineCut) shown = shown.split("\n").slice(0, lines).join("\n");
  return (
    <>
      {render(shown.trimEnd())}
      {spaced && " "}
      <button type="button" onClick={() => setOpen(true)} className="font-semibold text-[#65676b] hover:underline">
        {more}
      </button>
    </>
  );
}

function Frame({ children, className, label }: { children: ReactNode; className?: string; label: string }) {
  return (
    <figure aria-label={label} className={cn("mx-auto w-full max-w-[380px] overflow-hidden rounded-xl border border-rule bg-white text-[#050505] shadow-card", className)}>
      {children}
    </figure>
  );
}

// ---------- Facebook ----------
function FacebookPreview({ post, brand, assets, link }: PreviewProps) {
  const imgs = post.media.filter((m) => m.target);
  return (
    <Frame label="Facebook post preview" className="font-[system-ui]">
      <div className="flex items-center gap-2.5 px-3 pt-3">
        <Avatar name={brand} color="#0866ff" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[15px] font-semibold">{brand}</p>
          <p className="flex items-center gap-1 text-[13px] text-[#65676b]">
            Just now · <Globe className="size-3" aria-label="Public" />
          </p>
        </div>
        <MoreHorizontal className="size-5 text-[#65676b]" aria-hidden />
      </div>
      {post.text && (
        <div className="px-3 pt-2 pb-3 text-[15px] leading-[1.34]">
          <Truncated text={post.text} limit={480} lines={6} more="… See more" render={(s) => <SocialText text={s} linkClass="text-[#0064d1]" />} />
        </div>
      )}
      {imgs.length === 1 && <Media m={imgs[0]!} assets={assets} aspect={imgs[0]!.type === "video" ? 16 / 9 : Math.max(0.8, Math.min(1.91, shapeOf(imgs[0]!)))} />}
      {imgs.length > 1 && (
        <div className={cn("grid gap-0.5", imgs.length === 2 ? "grid-cols-2" : "grid-cols-2")}>
          {imgs.slice(0, 4).map((m, i) => (
            <div key={m.id} className={cn("relative", imgs.length === 3 && i === 0 && "col-span-2")}>
              <Media m={m} assets={assets} aspect={imgs.length === 3 && i === 0 ? 2 : 1} />
              {i === 3 && imgs.length > 4 && <span className="absolute inset-0 grid place-items-center bg-black/45 text-2xl font-semibold text-white">+{imgs.length - 4}</span>}
            </div>
          ))}
        </div>
      )}
      {imgs.length === 0 && post.link && link && <LinkPreviewCard link={link} tone="facebook" />}
      <div className="mx-3 flex items-center justify-between border-b border-[#ced0d4] py-2 text-[13px] text-[#65676b]">
        <span>Be the first to react</span>
      </div>
      <div className="grid grid-cols-3 px-1 py-1 text-[14px] font-semibold text-[#65676b]">
        {[
          [ThumbsUp, "Like"],
          [MessageCircle, "Comment"],
          [Share2, "Share"],
        ].map(([Icon, label]) => {
          const I = Icon as typeof ThumbsUp;
          return (
            <span key={label as string} className="flex items-center justify-center gap-1.5 rounded py-1.5">
              <I className="size-[18px]" aria-hidden />
              {label as string}
            </span>
          );
        })}
      </div>
    </Frame>
  );
}

// ---------- LinkedIn ----------
function LinkedInPreview({ post, brand, assets, link }: PreviewProps) {
  const imgs = post.media.filter((m) => m.target);
  const muted = "text-[rgba(0,0,0,0.6)]";
  return (
    <Frame label="LinkedIn post preview" className="font-[system-ui] text-[rgba(0,0,0,0.9)]">
      <div className="flex items-start gap-2 px-3 pt-3">
        <Avatar name={brand} size={48} color="#0a66c2" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[14px] font-semibold">{brand}</p>
          <p className={cn("text-[12px]", muted)}>Your audience</p>
          <p className={cn("flex items-center gap-1 text-[12px]", muted)}>
            Now · <Globe className="size-3" aria-label="Anyone" />
          </p>
        </div>
        <MoreHorizontal className={cn("size-5", muted)} aria-hidden />
      </div>
      {post.text && (
        <div className="px-3 pt-2 pb-2 text-[14px] leading-[1.42]">
          <Truncated text={post.text} limit={210} lines={3} more="…more" spaced render={(s) => <SocialText text={s} linkClass="font-semibold text-[#0a66c2]" />} />
        </div>
      )}
      {imgs.length === 1 && <Media m={imgs[0]!} assets={assets} aspect={imgs[0]!.type === "video" ? Math.max(0.8, Math.min(16 / 9, shapeOf(imgs[0]!))) : Math.max(0.8, Math.min(1.91, shapeOf(imgs[0]!)))} />}
      {imgs.length > 1 && (
        <div className="grid gap-0.5">
          {imgs.length > 2 && <Media m={imgs[0]!} assets={assets} aspect={1.5} tile />}
          <div className={cn("grid gap-0.5", imgs.length <= 3 ? "grid-cols-2" : "grid-cols-3")}>
            {(imgs.length === 2 ? imgs : imgs.slice(1, 4)).map((m, i) => (
              <div key={m.id} className="relative">
                <Media m={m} assets={assets} aspect={1} tile />
                {i === 2 && imgs.length > 4 && <span className="absolute inset-0 grid place-items-center bg-black/45 text-2xl font-semibold text-white">+{imgs.length - 4}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
      {imgs.length === 0 && post.link && (
        <div className="mx-3 mb-2 overflow-hidden rounded-lg border border-[#e0dfdc]">
          {link?.image && (
            // eslint-disable-next-line @next/next/no-img-element -- remote Open Graph image, as LinkedIn would show it
            <img src={link.image} alt="" referrerPolicy="no-referrer" className="aspect-[1.91] w-full object-cover" />
          )}
          <div className="bg-[#eef3f8] px-3 py-2 leading-tight">
            <p className="line-clamp-2 text-[14px] font-semibold">{link?.title || post.link}</p>
            <p className={cn("mt-0.5 text-[12px]", muted)}>{link?.domain ?? new URL(post.link).hostname}</p>
          </div>
        </div>
      )}
      <div className={cn("mx-3 border-b border-[#e8e8e8] py-1.5 text-[12px]", muted)}>Be the first to react</div>
      <div className={cn("grid grid-cols-4 px-1 py-1 text-[13px] font-semibold", muted)}>
        {[
          [ThumbsUp, "Like"],
          [MessageCircle, "Comment"],
          [Repeat2, "Repost"],
          [Send, "Send"],
        ].map(([Icon, label]) => {
          const I = Icon as typeof ThumbsUp;
          return (
            <span key={label as string} className="flex flex-col items-center gap-0.5 rounded py-1.5 sm:flex-row sm:justify-center sm:gap-1.5">
              <I className="size-[18px]" aria-hidden />
              {label as string}
            </span>
          );
        })}
      </div>
    </Frame>
  );
}

function LinkPreviewCard({ link, tone }: { link: LinkCard; tone: "facebook" | "telegram" | "whatsapp" }) {
  if (tone === "telegram") {
    return (
      <div className="mt-1.5 border-l-[3px] border-[#168acd] pl-2 text-[14px] leading-snug">
        <p className="font-semibold text-[#168acd]">{link.siteName || link.domain}</p>
        {link.title && <p className="font-semibold">{link.title}</p>}
        {link.description && <p className="line-clamp-3">{link.description}</p>}
        {link.image && (
          // eslint-disable-next-line @next/next/no-img-element -- remote Open Graph image, as the platform would load it
          <img src={link.image} alt="" referrerPolicy="no-referrer" className="mt-1.5 max-h-48 w-full rounded-md object-cover" />
        )}
      </div>
    );
  }
  if (tone === "whatsapp") {
    return (
      <div className="mb-1 overflow-hidden rounded-md bg-black/[0.04]">
        {link.image && (
          // eslint-disable-next-line @next/next/no-img-element -- remote Open Graph image
          <img src={link.image} alt="" referrerPolicy="no-referrer" className="max-h-40 w-full object-cover" />
        )}
        <div className="px-2.5 py-1.5 text-[13px] leading-snug">
          {link.title && <p className="line-clamp-2 font-semibold">{link.title}</p>}
          {link.description && <p className="line-clamp-2 text-[#667781]">{link.description}</p>}
          <p className="text-[#667781]">{link.domain}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="border-y border-[#dadde1] bg-[#f0f2f5]">
      {link.image && (
        // eslint-disable-next-line @next/next/no-img-element -- remote Open Graph image
        <img src={link.image} alt="" referrerPolicy="no-referrer" className="aspect-[1.91] w-full object-cover" />
      )}
      <div className="px-3 py-2.5 leading-tight">
        <p className="text-[12px] text-[#65676b] uppercase">{link.domain}</p>
        <p className="mt-0.5 line-clamp-2 text-[16px] font-semibold">{link.title || link.url}</p>
        {link.description && <p className="mt-0.5 line-clamp-1 text-[14px] text-[#65676b]">{link.description}</p>}
      </div>
    </div>
  );
}

// ---------- Instagram ----------
function InstagramPreview({ post, brand, assets }: PreviewProps) {
  const [i, setI] = useState(0);
  const handle = brand.toLowerCase().replace(/[^a-z0-9._]+/g, "").slice(0, 30) || "yourbrand";
  const items = post.media.filter((m) => m.target);
  const vertical = post.format === "reel" || post.format === "story";
  if (post.format === "none") {
    return (
      <Frame label="Instagram preview">
        <div className="grid aspect-square place-items-center bg-[#fafafa] px-8 text-center text-sm text-ink-2">Add a photo or video: Instagram posts need one.</div>
      </Frame>
    );
  }
  if (vertical) {
    const m = items[0]!;
    return (
      <Frame label={`Instagram ${post.format} preview`} className="bg-black text-white">
        <div className="relative">
          <Media m={m} assets={assets} aspect={9 / 16} fit={m.type === "video" ? "contain" : "cover"} />
          {post.format === "story" && <div className="absolute inset-x-2 top-2 h-0.5 rounded bg-white/40"><div className="h-full w-1/3 rounded bg-white" /></div>}
          <div className={cn("absolute inset-x-0 flex items-center gap-2 px-3", post.format === "story" ? "top-5" : "bottom-14")}>
            <Avatar name={brand} size={28} color="#c13584" />
            <span className="text-[13px] font-semibold drop-shadow">{handle}</span>
            {post.format === "reel" && <span className="rounded-md border border-white/70 px-2 py-0.5 text-[12px] font-semibold">Follow</span>}
          </div>
          {post.format === "reel" && (
            <div className="absolute inset-x-0 bottom-3 px-3 text-[13px] leading-snug drop-shadow">
              <p className="line-clamp-1">
                <SocialText text={post.text.split("\n")[0] ?? ""} linkClass="text-white" />
              </p>
              <p className="mt-1 flex items-center gap-1 text-[12px] opacity-90">
                <Music2 className="size-3" aria-hidden /> Original audio
              </p>
            </div>
          )}
        </div>
      </Frame>
    );
  }
  const aspect = items[0] ? shapeOf(items[0]) : 1;
  const cur = items[Math.min(i, items.length - 1)]!;
  return (
    <Frame label="Instagram post preview" className="font-[system-ui]">
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <Avatar name={brand} size={32} ring color="#c13584" />
        <p className="min-w-0 flex-1 truncate text-[14px] font-semibold">{handle}</p>
        <MoreHorizontal className="size-5" aria-hidden />
      </div>
      <div className="relative">
        <Media m={cur} assets={assets} aspect={aspect} />
        {items.length > 1 && (
          <>
            <span className="num absolute top-3 right-3 rounded-full bg-black/60 px-2 py-0.5 text-[12px] font-semibold text-white">
              {i + 1}/{items.length}
            </span>
            {i > 0 && (
              <button type="button" aria-label="Previous" onClick={() => setI(i - 1)} className="absolute top-1/2 left-2 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-white/85 shadow">
                <ChevronLeft className="size-4" />
              </button>
            )}
            {i < items.length - 1 && (
              <button type="button" aria-label="Next" onClick={() => setI(i + 1)} className="absolute top-1/2 right-2 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-white/85 shadow">
                <ChevronRight className="size-4" />
              </button>
            )}
          </>
        )}
      </div>
      <div className="flex items-center gap-4 px-3 pt-2.5">
        <Heart className="size-6" aria-hidden />
        <MessageCircle className="size-6 -scale-x-100" aria-hidden />
        <Send className="size-6" aria-hidden />
        {items.length > 1 && (
          <span className="mx-auto flex gap-1" aria-hidden>
            {items.map((m, j) => (
              <span key={m.id} className={cn("size-1.5 rounded-full", j === i ? "bg-[#0095f6]" : "bg-[#c7c7c7]")} />
            ))}
          </span>
        )}
        <Bookmark className={cn("size-6", items.length <= 1 && "ml-auto")} aria-hidden />
      </div>
      <div className="px-3 pt-2 pb-3 text-[14px] leading-[18px]">
        {post.text ? (
          <p>
            <span className="mr-1.5 font-semibold">{handle}</span>
            <Truncated text={post.text} limit={125} more="… more" render={(s) => <SocialText text={s} linkClass="text-[#00376b]" />} />
          </p>
        ) : (
          <p className="text-[#737373]">No caption.</p>
        )}
        {post.firstComment && (
          <div className="mt-2 text-[14px]">
            <p className="text-[#737373]">View 1 comment</p>
            <p className="mt-1">
              <span className="mr-1.5 font-semibold">{handle}</span>
              <SocialText text={post.firstComment} linkClass="text-[#00376b]" />
            </p>
          </div>
        )}
        <p className="mt-2 text-[10px] tracking-wide text-[#737373] uppercase">Just now</p>
      </div>
    </Frame>
  );
}

// ---------- Telegram ----------
function TelegramPreview({ post, brand, assets, link }: PreviewProps) {
  const items = post.media.filter((m) => m.target);
  const showLink = items.length === 0 && !post.settings.disableLinkPreview && link;
  return (
    <Frame label="Telegram message preview" className="border-0 bg-[#9bbf8a] bg-[linear-gradient(135deg,#a8c99a_0%,#86b07e_100%)] p-3 font-[system-ui]">
      <div className="flex items-end gap-2">
        <Avatar name={brand} size={34} color="#3fa1db" />
        <div className="min-w-0 flex-1 overflow-hidden rounded-2xl rounded-bl-md bg-white shadow-sm">
          {items.length > 0 && (
            <div className={cn("grid gap-0.5", items.length > 1 && "grid-cols-2")}>
              {items.slice(0, 4).map((m, i) => (
                <Media key={m.id} m={m} assets={assets} aspect={items.length === 1 ? Math.max(0.6, Math.min(1.9, shapeOf(m))) : 1} className={cn(items.length === 3 && i === 0 && "col-span-2")} />
              ))}
            </div>
          )}
          <div className="px-3 pt-1.5 pb-1 text-[15px] leading-[1.35]">
            <p className="text-[14px] font-semibold text-[#3a8fd0]">{brand}</p>
            {post.html ? <TelegramHtml html={post.html} /> : null}
            {showLink && <LinkPreviewCard link={link} tone="telegram" />}
            <p className="mt-0.5 flex items-center justify-end gap-1 text-[12px] text-[#8b9399]">
              <Eye className="size-3.5" aria-hidden /> 1 · 12:00
            </p>
          </div>
        </div>
      </div>
    </Frame>
  );
}

// ---------- WhatsApp ----------
function WhatsAppPreview({ post, brand, assets }: PreviewProps) {
  const wa = post.whatsapp;
  const header = post.media.find((m) => m.id === wa?.headerMediaId && m.target);
  const time = (
    <p className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-[#667781]">
      12:00 <CheckCheck className="size-3.5 text-[#53bdeb]" aria-hidden />
    </p>
  );
  return (
    <Frame label="WhatsApp message preview" className="border-0 bg-[#efeae2] font-[system-ui]">
      <div className="flex items-center gap-2.5 bg-[#f0f2f5] px-3 py-2">
        <Avatar name={brand} size={34} color="#25d366" />
        <div className="leading-tight">
          <p className="text-[15px] font-medium">{brand}</p>
          <p className="text-[12px] text-[#667781]">Business account</p>
        </div>
      </div>
      <div className="p-3">
        {!wa?.def ? (
          <p className="rounded-lg bg-white/80 px-3 py-6 text-center text-[13px] text-[#667781]">{wa?.template ? "Loading the template…" : "Pick a template to see the message."}</p>
        ) : (
          <div className="max-w-[88%]">
            <div className="overflow-hidden rounded-lg rounded-tl-none bg-white p-1 shadow-sm">
              {header && <Media m={header} assets={assets} aspect={Math.max(0.75, Math.min(1.6, shapeOf(header)))} rounded="rounded-md" />}
              {(wa.def.header?.format === "IMAGE" || wa.def.header?.format === "VIDEO") && !header && (
                <div className="grid aspect-[1.6] place-items-center rounded-md bg-[#f0f2f5] text-[12px] text-[#667781]">{wa.def.header.format === "IMAGE" ? "Image" : "Video"} from the post</div>
              )}
              <div className="px-1.5 pt-1 text-[14.5px] leading-[1.38] text-[#111b21]">
                {wa.headerText && <p className="mb-1 font-semibold">{wa.headerText}</p>}
                <WhatsAppText text={wa.body} />
                {wa.footer && <p className="mt-1 text-[13px] text-[#667781]">{wa.footer}</p>}
                {time}
              </div>
            </div>
            {wa.buttons.length > 0 && (
              <div className="mt-0.5 flex flex-col gap-0.5">
                {wa.buttons.map((b, i) => (
                  <span key={i} className="flex items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-[14px] font-medium text-[#027eb5] shadow-sm" title={b.url}>
                    {b.type === "URL" ? <ExternalLink className="size-3.5" aria-hidden /> : b.type === "PHONE_NUMBER" ? <Phone className="size-3.5" aria-hidden /> : <Reply className="size-3.5" aria-hidden />}
                    {b.text}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        {wa?.params.some((p) => p.source === "contact") && <p className="mt-2 text-center text-[11.5px] text-[#667781]">Each person sees their own name. Shown: a contact without one.</p>}
      </div>
    </Frame>
  );
}

// ---------- Medium ----------
function MediumPreview({ post, brand, assets }: PreviewProps) {
  const words = post.text.split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(1, Math.round(words / 238));
  const byAsset = new Map(post.media.map((m) => [m.assetId, m]));
  const imageUrl = (src: string) => {
    const m = /^posthub-media:\/\/([a-f0-9]{24})\/(.+)$/.exec(src);
    if (!m) return null;
    const item = byAsset.get(m[1]!);
    return item ? mediaSrc(item, assets).src : null;
  };
  // The title and subtitle are shown by the page layout; the Markdown body starts after them.
  const body = (post.markup ?? "").replace(/^# .*\n\n/, "").replace(/^### .*\n\n/, "");
  return (
    <Frame label="Medium story preview" className="max-w-[560px] px-6 py-7">
      {post.title ? <h1 className="font-serif text-[30px] leading-[1.15] font-bold tracking-tight">{post.title}</h1> : <p className="text-ink-3">No title</p>}
      {post.subtitle && <p className="mt-2 text-[20px] leading-snug text-[#6b6b6b]">{post.subtitle}</p>}
      <div className="mt-6 flex items-center gap-3 border-b border-[#f2f2f2] pb-5">
        <Avatar name={brand} size={36} color="#1a8917" />
        <div className="text-[14px] leading-tight">
          <p className="font-medium">
            {brand} <span className="ml-2 text-[#1a8917]">Follow</span>
          </p>
          <p className="text-[#6b6b6b]">{minutes} min read · Just now</p>
        </div>
      </div>
      <MarkdownView md={body} imageUrl={imageUrl} />
      {post.tags.length > 0 && (
        <div className="mt-8 flex flex-wrap gap-2">
          {post.tags.map((t) => (
            <span key={t} className="rounded-full bg-[#f2f2f2] px-4 py-2 text-[14px]">
              {t}
            </span>
          ))}
        </div>
      )}
      {post.canonicalUrl && <p className="mt-6 text-[13px] text-[#6b6b6b]">Originally published at {new URL(post.canonicalUrl).hostname.replace(/^www\./, "")}.</p>}
    </Frame>
  );
}

// ---------- YouTube ----------
function YouTubePreview({ post, brand, assets }: PreviewProps) {
  const video = post.media.find((m) => m.type === "video");
  const tags = post.hashtags.slice(0, 3);
  // The custom thumbnail, as people see it before pressing play (its YouTube copy once made).
  const thumb = post.thumbnail && !post.thumbnail.missing ? post.thumbnail : null;
  const thumbCopy = thumb?.variant ? assets[thumb.assetId]?.variants.find((v) => v.key === thumb.variant && v.status === "ready") : undefined;
  const thumbSrc = thumb ? (thumbCopy ? `/api/media/${thumb.assetId}?variant=${encodeURIComponent(thumbCopy.key)}` : `/api/media/${thumb.assetId}`) : null;
  return (
    <Frame label="YouTube video preview" className="font-[Roboto,system-ui,sans-serif]">
      {video && thumbSrc ? (
        <div className="relative aspect-video overflow-hidden bg-[#0f0f0f]">
          {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API image */}
          <img src={thumbSrc} alt="Custom thumbnail" className="size-full object-cover" />
          <span className="absolute right-2 bottom-2 rounded bg-black/80 px-1.5 py-0.5 text-[12px] font-medium text-white">{formatDuration(video.durationSec ?? 0)}</span>
          <span className="absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white">Thumbnail</span>
        </div>
      ) : video ? (
        <Media m={video} assets={assets} aspect={16 / 9} fit="contain" />
      ) : (
        <div className="grid aspect-video place-items-center bg-[#0f0f0f] px-8 text-center text-sm text-white/70">Add a video: YouTube posts need one.</div>
      )}
      <div className="px-3 pt-3 pb-3">
        {tags.length > 0 && <p className="text-[12px] text-[#065fd4]">{tags.map((t) => `#${t}`).join(" ")}</p>}
        <h3 className="line-clamp-2 text-[18px] leading-[24px] font-bold">{post.title || <span className="text-ink-3">No title</span>}</h3>
        <div className="mt-3 flex items-center gap-2.5">
          <Avatar name={brand} size={36} color="#ff0033" />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[15px] font-medium">{brand}</p>
            <p className="text-[12px] text-[#606060]">0 subscribers</p>
          </div>
          <span className="rounded-full bg-[#0f0f0f] px-3.5 py-2 text-[13px] font-medium text-white">Subscribe</span>
        </div>
        <div className="mt-3 rounded-xl bg-[#f2f2f2] p-3 text-[14px] leading-[20px]">
          <p className="font-medium">No views · Just now</p>
          <Truncated text={post.text} limit={200} lines={3} more="...more" render={(s) => <SocialText text={s} linkClass="text-[#065fd4]" />} />
        </div>
      </div>
    </Frame>
  );
}

export function PostPreview(props: PreviewProps) {
  switch (props.post.platform) {
    case "facebook":
      return <FacebookPreview {...props} />;
    case "instagram":
      return <InstagramPreview {...props} />;
    case "linkedin":
      return <LinkedInPreview {...props} />;
    case "telegram":
      return <TelegramPreview {...props} />;
    case "whatsapp":
      return <WhatsAppPreview {...props} />;
    case "medium":
      return <MediumPreview {...props} />;
    case "youtube":
      return <YouTubePreview {...props} />;
  }
}
