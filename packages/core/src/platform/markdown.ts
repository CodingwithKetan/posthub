import { Lexer, Marked, type Token, type Tokens } from "marked";

/**
 * The package body is Markdown. Platforms that don't render Markdown get a converted copy:
 *   plain      Facebook, Instagram, YouTube: no markup, links written out
 *   telegram   Telegram's HTML parse mode, everything else escaped
 *   whatsapp   WhatsApp's own *bold* _italic_ ~strike~ markup
 * The marked lexer does the parsing (no regex over Markdown); this file only prints tokens.
 * Raw HTML in the source is kept as literal text, never passed through as markup.
 */
export type MarkupStyle = "plain" | "telegram" | "whatsapp";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);

/** Escaping for Telegram HTML parse mode: only &, < and > must be escaped (plus " inside href). */
export const escapeTelegram = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeTelegram(s).replace(/"/g, "&quot;");

type Printer = {
  text(s: string): string;
  strong(inner: string): string;
  em(inner: string): string;
  del(inner: string): string;
  code(s: string): string;
  link(inner: string, href: string, plainInner: string): string;
  heading(inner: string): string;
  codeBlock(s: string): string;
  quote(inner: string): string;
};

const linkOut = (plainInner: string, href: string, inner: string) => {
  const t = plainInner.trim();
  if (!t || t === href || t === href.replace(/^https?:\/\//, "")) return href;
  return `${inner} (${href})`;
};

const PRINTERS: Record<MarkupStyle, Printer> = {
  plain: {
    text: (s) => decode(s),
    strong: (i) => i,
    em: (i) => i,
    del: (i) => i,
    code: (s) => decode(s),
    link: (i, href, p) => linkOut(p, href, i),
    heading: (i) => i,
    codeBlock: (s) => s,
    quote: (i) => i.split("\n").map((l) => `“${l}”`).join("\n"),
  },
  telegram: {
    text: (s) => escapeTelegram(decode(s)),
    strong: (i) => `<b>${i}</b>`,
    em: (i) => `<i>${i}</i>`,
    del: (i) => `<s>${i}</s>`,
    code: (s) => `<code>${escapeTelegram(decode(s))}</code>`,
    link: (i, href) => `<a href="${escapeAttr(href)}">${i}</a>`,
    heading: (i) => `<b>${i}</b>`,
    codeBlock: (s) => `<pre>${escapeTelegram(s)}</pre>`,
    quote: (i) => `<blockquote>${i}</blockquote>`,
  },
  whatsapp: {
    text: (s) => decode(s),
    strong: (i) => `*${i}*`,
    em: (i) => `_${i}_`,
    del: (i) => `~${i}~`,
    code: (s) => `\`${decode(s)}\``,
    link: (i, href, p) => linkOut(p, href, i),
    heading: (i) => `*${i}*`,
    codeBlock: (s) => "```" + s + "```",
    quote: (i) => i.split("\n").map((l) => `> ${l}`).join("\n"),
  },
};

function inline(tokens: Token[] | undefined, p: Printer, style: MarkupStyle): string {
  let out = "";
  for (const t of tokens ?? []) {
    switch (t.type) {
      case "text":
        out += "tokens" in t && t.tokens?.length ? inline(t.tokens, p, style) : p.text(t.text);
        break;
      case "escape":
        out += p.text(t.text);
        break;
      case "strong":
        out += p.strong(inline(t.tokens, p, style));
        break;
      case "em":
        out += p.em(inline(t.tokens, p, style));
        break;
      case "del":
        out += p.del(inline(t.tokens, p, style));
        break;
      case "codespan":
        out += p.code(t.text);
        break;
      case "br":
        out += "\n";
        break;
      case "link": {
        const l = t as Tokens.Link;
        out += p.link(inline(l.tokens, p, style), l.href, inline(l.tokens, PRINTERS.plain, "plain"));
        break;
      }
      case "image": {
        // Images inside the body are not posted as media; keep their description as text.
        const img = t as Tokens.Image;
        if (img.text) out += p.text(img.text);
        break;
      }
      case "html":
        out += style === "telegram" ? escapeTelegram(t.text) : t.text;
        break;
      default:
        out += "raw" in t ? p.text(String(t.raw)) : "";
    }
  }
  return out;
}

function blocks(tokens: Token[], p: Printer, style: MarkupStyle): string[] {
  const out: string[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case "space":
        break;
      case "heading":
        out.push(p.heading(inline(t.tokens, p, style)));
        break;
      case "paragraph":
        out.push(inline(t.tokens, p, style));
        break;
      case "text":
        out.push("tokens" in t && t.tokens?.length ? inline(t.tokens, p, style) : p.text(t.text));
        break;
      case "list": {
        const l = t as Tokens.List;
        const start = typeof l.start === "number" ? l.start : 1;
        const lines = l.items.map((item, i) => {
          const bullet = l.ordered ? `${start + i}.` : "•";
          const body = blocks(item.tokens, p, style).join("\n");
          return `${bullet} ${body.replace(/\n/g, "\n   ")}`;
        });
        out.push(lines.join("\n"));
        break;
      }
      case "blockquote":
        out.push(p.quote(blocks((t as Tokens.Blockquote).tokens, p, style).join("\n")));
        break;
      case "code":
        out.push(p.codeBlock(t.text));
        break;
      case "hr":
        out.push("———");
        break;
      case "html":
        out.push(style === "telegram" ? escapeTelegram(t.text.trim()) : t.text.trim());
        break;
      case "table": {
        const tb = t as Tokens.Table;
        const row = (cells: Tokens.TableCell[]) => cells.map((c) => inline(c.tokens, p, style)).join(" · ");
        out.push([row(tb.header), ...tb.rows.map(row)].join("\n"));
        break;
      }
      default:
        if ("raw" in t) out.push(p.text(String(t.raw).trim()));
    }
  }
  return out.filter((s) => s.trim() !== "");
}

/** Convert Markdown to the platform's markup. Blocks are separated by one blank line. */
export function convertMarkdown(md: string, style: MarkupStyle): string {
  if (!md.trim()) return "";
  return blocks(Lexer.lex(md.replace(/\r\n?/g, "\n")), PRINTERS[style], style).join("\n\n").trim();
}

/** What a reader sees for a Telegram HTML message: tags removed, entities decoded. Telegram counts this. */
export function telegramVisibleText(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot);/g, (m) => ENTITIES[m] ?? m);
}

/**
 * Plain text written for Telegram (an override, or alt text appended) becomes HTML by escaping only.
 * Overrides are treated as Markdown so **bold** and [links](…) work the same as in the body.
 */
export const plainToTelegram = (s: string) => escapeTelegram(s);

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeHref = (href: string) => (/^(https?:|mailto:|posthub-media:)/i.test(href.trim()) ? href.trim() : "");

const htmlMarked = new Marked({
  gfm: true,
  renderer: {
    // Raw HTML in the source stays text, the same as for every other platform.
    html: ({ text }) => escapeHtml(text),
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      const h = safeHref(href);
      return h ? `<a href="${escapeHtml(h)}"${title ? ` title="${escapeHtml(title)}"` : ""}>${inner}</a>` : inner;
    },
    image({ href, text }) {
      const h = safeHref(href);
      return h ? `<img src="${escapeHtml(h)}" alt="${escapeHtml(text)}">` : escapeHtml(text);
    },
  },
});

/** Markdown → HTML for pasting into an editor (Medium's hand-off). Raw HTML is escaped, odd link schemes dropped. */
export function markdownToHtml(md: string): string {
  if (!md.trim()) return "";
  return (htmlMarked.parse(md.replace(/\r\n?/g, "\n"), { async: false }) as string).trim();
}
