"use client";

import { Fragment, type ReactNode } from "react";
import { parseDocument } from "htmlparser2";
import { Lexer, type Token, type Tokens } from "marked";
import { cn } from "@/lib/utils";

/**
 * Text renderers for the previews. Nothing here uses innerHTML: each format is parsed and turned
 * into React elements from an allow-list, so a post can never run script in our app (a
 * [link](javascript:…) in a draft renders as plain text, not a link).
 */
const safeHref = (h: string | undefined) => (h && /^(https?:|tg:|mailto:)/i.test(h.trim()) ? h.trim() : null);
const URL_OR_TAG = /(https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"])|((?:^|(?<=[\s(]))#[\p{L}\p{M}\p{N}_]*[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*)|((?:^|(?<=[\s(]))@[A-Za-z0-9._]{2,30})/gu;

/** Plain text with links, #hashtags and @mentions coloured like the platform does. */
export function SocialText({ text, linkClass = "text-[#0064d1]", tagClass, className }: { text: string; linkClass?: string; tagClass?: string; className?: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(URL_OR_TAG)) {
    const i = m.index ?? 0;
    if (i > last) parts.push(text.slice(last, i));
    parts.push(
      <span key={k++} className={m[1] ? cn(linkClass, "break-all") : (tagClass ?? linkClass)}>
        {m[0]}
      </span>,
    );
    last = i + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <span className={cn("whitespace-pre-wrap break-words", className)}>{parts}</span>;
}

// ---------- Telegram HTML (the exact payload the adapter sends) ----------
type HNode = { type: string; name?: string; attribs?: Record<string, string>; children?: HNode[]; data?: string };
const TG_TAGS: Record<string, string> = { b: "strong", strong: "strong", i: "em", em: "em", u: "u", s: "s", del: "s", code: "code", pre: "pre", blockquote: "blockquote" };

function tgNode(n: HNode, key: number): ReactNode {
  if (n.type === "text") return n.data ?? "";
  const kids = (n.children ?? []).map(tgNode);
  if (n.type !== "tag" || !n.name) return <Fragment key={key}>{kids}</Fragment>;
  if (n.name === "a") {
    const href = safeHref(n.attribs?.href);
    return href ? (
      <span key={key} className="text-[#168acd] underline-offset-2 hover:underline">
        {kids}
      </span>
    ) : (
      <Fragment key={key}>{kids}</Fragment>
    );
  }
  const tag = TG_TAGS[n.name];
  if (!tag) return <Fragment key={key}>{kids}</Fragment>;
  if (tag === "code") return <code key={key} className="rounded bg-black/5 px-1 font-mono text-[0.92em] text-[#c0392b]">{kids}</code>;
  if (tag === "pre") return <pre key={key} className="my-1 overflow-x-auto rounded bg-black/5 p-2 font-mono text-[0.9em]">{kids}</pre>;
  if (tag === "blockquote") return <blockquote key={key} className="my-1 border-l-[3px] border-[#168acd] pl-2">{kids}</blockquote>;
  const El = tag as "strong";
  return <El key={key}>{kids}</El>;
}

export function TelegramHtml({ html }: { html: string }) {
  const doc = parseDocument(html, { decodeEntities: true }) as unknown as HNode;
  return <div className="whitespace-pre-wrap break-words">{(doc.children ?? []).map(tgNode)}</div>;
}

// ---------- WhatsApp markup ----------
const WA_RULES: Array<[RegExp, (inner: ReactNode, k: number) => ReactNode]> = [
  [/```([\s\S]+?)```/, (i, k) => <code key={k} className="font-mono text-[0.92em]">{i}</code>],
  [/`([^`\n]+)`/, (i, k) => <code key={k} className="rounded bg-black/5 px-1 font-mono text-[0.92em]">{i}</code>],
  [/(?<![\p{L}\p{N}])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\p{L}\p{N}])/u, (i, k) => <strong key={k}>{i}</strong>],
  [/(?<![\p{L}\p{N}])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}])/u, (i, k) => <em key={k}>{i}</em>],
  [/(?<![\p{L}\p{N}])~(?!\s)([^~\n]+?)(?<!\s)~(?![\p{L}\p{N}])/u, (i, k) => <s key={k}>{i}</s>],
];

function waParse(text: string, depth = 0): ReactNode[] {
  if (depth > 4 || !text) return [<SocialText key="t" text={text} linkClass="text-[#027eb5]" tagClass="text-inherit" />];
  let best: { idx: number; m: RegExpExecArray; render: (typeof WA_RULES)[number][1] } | null = null;
  for (const [re, render] of WA_RULES) {
    const m = re.exec(text);
    if (m && (best === null || m.index < best.idx)) best = { idx: m.index, m, render };
  }
  if (!best) return [<SocialText key="t" text={text} linkClass="text-[#027eb5]" tagClass="text-inherit" />];
  const before = text.slice(0, best.idx);
  const after = text.slice(best.idx + best.m[0].length);
  return [
    <Fragment key="b">{waParse(before, depth + 1)}</Fragment>,
    best.render(<>{waParse(best.m[1]!, depth + 1)}</>, 1),
    <Fragment key="a">{waParse(after, depth + 1)}</Fragment>,
  ];
}

export function WhatsAppText({ text }: { text: string }) {
  return <div className="whitespace-pre-wrap break-words">{waParse(text)}</div>;
}

// ---------- Markdown (Medium) ----------
function mdInline(tokens: Token[] | undefined, img: (src: string) => string | null): ReactNode[] {
  return (tokens ?? []).map((t, i) => {
    switch (t.type) {
      case "text":
        return "tokens" in t && t.tokens?.length ? <Fragment key={i}>{mdInline(t.tokens, img)}</Fragment> : <Fragment key={i}>{decode(t.text)}</Fragment>;
      case "escape":
        return <Fragment key={i}>{t.text}</Fragment>;
      case "strong":
        return <strong key={i}>{mdInline(t.tokens, img)}</strong>;
      case "em":
        return <em key={i}>{mdInline(t.tokens, img)}</em>;
      case "del":
        return <s key={i}>{mdInline(t.tokens, img)}</s>;
      case "codespan":
        return <code key={i} className="rounded bg-black/5 px-1 font-mono text-[0.88em]">{decode(t.text)}</code>;
      case "br":
        return <br key={i} />;
      case "link": {
        const l = t as Tokens.Link;
        return safeHref(l.href) ? (
          <span key={i} className="underline decoration-1 underline-offset-2">
            {mdInline(l.tokens, img)}
          </span>
        ) : (
          <Fragment key={i}>{mdInline(l.tokens, img)}</Fragment>
        );
      }
      case "image": {
        const im = t as Tokens.Image;
        const src = img(im.href);
        // eslint-disable-next-line @next/next/no-img-element -- preview of an authenticated media file
        return src ? <img key={i} src={src} alt={im.text} className="my-6 w-full" /> : null;
      }
      default:
        return <Fragment key={i}>{"raw" in t ? String(t.raw) : ""}</Fragment>;
    }
  });
}

function mdBlocks(tokens: Token[], img: (src: string) => string | null): ReactNode[] {
  return tokens.map((t, i) => {
    switch (t.type) {
      case "space":
        return null;
      case "heading": {
        const h = t as Tokens.Heading;
        if (h.depth <= 1) return <h1 key={i} className="mt-2 font-serif text-[30px] leading-tight font-bold tracking-tight">{mdInline(h.tokens, img)}</h1>;
        if (h.depth === 2) return <h2 key={i} className="mt-8 text-[22px] leading-snug font-bold">{mdInline(h.tokens, img)}</h2>;
        return <h3 key={i} className="mt-6 text-lg leading-snug font-bold">{mdInline(h.tokens, img)}</h3>;
      }
      case "paragraph": {
        const p = t as Tokens.Paragraph;
        const only = p.tokens.length === 1 && p.tokens[0]!.type === "image";
        return only ? <Fragment key={i}>{mdInline(p.tokens, img)}</Fragment> : <p key={i} className="mt-5 font-serif text-[19px] leading-[1.6]">{mdInline(p.tokens, img)}</p>;
      }
      case "list": {
        const l = t as Tokens.List;
        const L = l.ordered ? "ol" : "ul";
        return (
          <L key={i} className={cn("mt-5 pl-7 font-serif text-[19px] leading-[1.6]", l.ordered ? "list-decimal" : "list-disc")}>
            {l.items.map((it, j) => (
              <li key={j} className="mt-1.5 pl-1">
                {mdBlocks(it.tokens, img)}
              </li>
            ))}
          </L>
        );
      }
      case "blockquote":
        return <blockquote key={i} className="mt-5 border-l-[3px] border-ink pl-5 font-serif text-[19px] italic">{mdBlocks((t as Tokens.Blockquote).tokens, img)}</blockquote>;
      case "code":
        return <pre key={i} className="mt-5 overflow-x-auto rounded bg-sunken p-4 font-mono text-sm">{t.text}</pre>;
      case "hr":
        return <p key={i} className="mt-8 text-center tracking-[1em] text-ink-2">…</p>;
      case "text":
        return <p key={i} className="mt-1 font-serif text-[19px]">{mdInline("tokens" in t ? t.tokens : undefined, img)}</p>;
      default:
        return <p key={i} className="mt-5 font-serif text-[19px] whitespace-pre-wrap">{"raw" in t ? String(t.raw) : ""}</p>;
    }
  });
}

const ENT: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENT[m] ?? m);

export function MarkdownView({ md, imageUrl }: { md: string; imageUrl: (src: string) => string | null }) {
  return <div className="text-[#242424]">{mdBlocks(Lexer.lex(md), imageUrl)}</div>;
}
