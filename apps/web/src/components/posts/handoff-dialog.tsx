"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check, Copy, Download, Loader2 } from "lucide-react";
import type { PublishJobDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/misc";
import { Modal } from "@/components/ui/modal";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type Export = {
  account: { displayName: string; handle: string | null; profileUrl: string | null } | null;
  title: string | null;
  subtitle: string | null;
  tags: string[];
  canonicalUrl: string | null;
  license: string | null;
  publishStatus: string;
  markdown: string;
  html: string;
  images: Array<{ alt: string; url: string; download: string; fileName: string }>;
  imagesArePublic: boolean;
  newStoryUrl: string;
  importUrl: string | null;
};

const LICENSE: Record<string, string> = {
  "all-rights-reserved": "All rights reserved",
  "cc-40-by": "CC BY 4.0",
  "cc-40-by-sa": "CC BY-SA 4.0",
  "cc-40-by-nd": "CC BY-ND 4.0",
  "cc-40-by-nc": "CC BY-NC 4.0",
  "cc-40-by-nc-nd": "CC BY-NC-ND 4.0",
  "cc-40-by-nc-sa": "CC BY-NC-SA 4.0",
  "cc-40-zero": "CC0",
  "public-domain": "Public domain",
};

function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const slug = (s: string | null) => (s ?? "story").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "story";

/**
 * "Your turn" for a Medium profile without an API token: the story ready to copy into Medium's
 * editor, then the story's link pasted back so the post is marked as published.
 */
export function HandoffDialog({ job, disabled }: { job: PublishJobDTO; disabled?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Export | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoadError(null);
    const res = await api<Export>(`/api/jobs/${job.id}/handoff`);
    if (res.ok) setData(res.data);
    else setLoadError(res.message);
  }

  async function copy(what: string, write: () => Promise<void>) {
    try {
      await write();
      setCopied(what);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 2000);
    } catch {
      setCopied(null);
      setError("Your browser didn’t allow copying. Use Download instead.");
    }
  }

  const copyRich = (d: Export) =>
    copy("rich", async () => {
      // Rich text pastes into Medium's editor with headings, links and images intact.
      if (typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([d.html], { type: "text/html" }), "text/plain": new Blob([d.markdown], { type: "text/plain" }) })]);
      } else await navigator.clipboard.writeText(d.markdown);
    });

  async function complete(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const res = await api(`/api/jobs/${job.id}/complete`, { method: "POST", body: { url: url.trim() } });
    setSaving(false);
    if (!res.ok) return setError(res.message);
    setOpen(false);
    router.refresh();
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o && !data) void load();
      }}
      size="lg"
      title="Post it on Medium"
      description="Medium no longer gives out API tokens, so this one is copy and paste. It takes about a minute."
      trigger={
        <Button size="sm" variant="primary" disabled={disabled}>
          Post it now
        </Button>
      }
    >
      {loadError ? (
        <Notice tone="err">{loadError}</Notice>
      ) : !data ? (
        <p className="flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Getting the story ready…
        </p>
      ) : (
        <ol className="flex flex-col gap-6">
          <Step n={1} title="Copy the story">
            <div className="rounded-lg border bg-sunken/40 px-4 py-3">
              {data.title && <p className="text-base font-bold tracking-[-0.01em]">{data.title}</p>}
              {data.subtitle && <p className="mt-0.5 text-ink-2">{data.subtitle}</p>}
              <p className="mt-2 line-clamp-3 text-sm text-ink-2">{excerpt(data.markdown)}</p>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="primary" onClick={() => copyRich(data)}>
                {copied === "rich" ? <Check aria-hidden /> : <Copy aria-hidden />}
                {copied === "rich" ? "Copied" : "Copy story"}
              </Button>
              <Button size="sm" onClick={() => copy("md", () => navigator.clipboard.writeText(data.markdown))}>
                {copied === "md" ? <Check aria-hidden /> : <Copy aria-hidden />}
                {copied === "md" ? "Copied" : "Copy as Markdown"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => download(`${slug(data.title)}.md`, data.markdown, "text/markdown")}>
                <Download aria-hidden />
                Markdown
              </Button>
              <Button size="sm" variant="ghost" onClick={() => download(`${slug(data.title)}.html`, `<!doctype html><meta charset="utf-8"><title>${escapeHtml(data.title ?? "")}</title>\n${data.html}`, "text/html")}>
                <Download aria-hidden />
                HTML
              </Button>
            </div>
            <p className="mt-2 text-sm text-ink-2">“Copy story” keeps headings, links and images when pasted into Medium.</p>
          </Step>

          <Step n={2} title="Paste it into Medium">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" asChild>
                <a href={data.newStoryUrl} target="_blank" rel="noreferrer">
                  Open Medium’s editor
                  <ArrowUpRight aria-hidden />
                </a>
              </Button>
              {data.importUrl && (
                <Button size="sm" variant="ghost" asChild>
                  <a href={data.importUrl} target="_blank" rel="noreferrer">
                    Import from the original link instead
                    <ArrowUpRight aria-hidden />
                  </a>
                </Button>
              )}
            </div>
            <p className="mt-2 text-sm text-ink-2">
              Sign in as <span className="font-semibold text-ink">{data.account?.handle ?? data.account?.displayName ?? "this profile"}</span>, paste, then before publishing:
            </p>
            <ul className="mt-2 flex flex-col gap-1.5 text-sm">
              {data.tags.length > 0 && (
                <Check2 label="Topics">
                  <span className="flex flex-wrap gap-1">
                    {data.tags.map((t) => (
                      <span key={t} className="rounded-md bg-sunken px-1.5 py-0.5 text-xs font-medium">
                        {t}
                      </span>
                    ))}
                  </span>
                </Check2>
              )}
              {data.canonicalUrl && (
                <Check2 label="Original link">
                  <span className="[overflow-wrap:anywhere]">{data.canonicalUrl}</span>
                  <span className="mt-0.5 block text-xs text-ink-3">In the story’s settings → Advanced settings → canonical link, so search engines credit your site.</span>
                </Check2>
              )}
              {data.license && data.license !== "all-rights-reserved" && <Check2 label="License">{LICENSE[data.license] ?? data.license}</Check2>}
              {data.publishStatus === "draft" && <Check2 label="Publish">Planned as a draft: publish it when you’re ready.</Check2>}
            </ul>
            {data.images.length > 0 && (
              <div className="mt-3">
                <p className="text-sm text-ink-2">
                  {data.imagesArePublic ? "Images come along when you paste. If one is missing, download it and add it in Medium:" : "Images can’t be copied from this server; download them and add them in Medium:"}
                </p>
                <ul className="mt-1.5 flex flex-wrap gap-2">
                  {data.images.map((im) => (
                    <li key={im.download}>
                      <a href={im.download} download={im.fileName} className="group block w-24" title={im.alt || im.fileName}>
                        <img src={im.download} alt={im.alt} className="aspect-[4/3] w-24 rounded-md border object-cover group-hover:opacity-80" />
                        <span className="mt-0.5 flex items-center gap-1 text-xs text-ink-3 group-hover:text-ink">
                          <Download className="size-3" aria-hidden />
                          {im.fileName}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Step>

          <Step n={3} title="Paste the story’s link here">
            <form onSubmit={complete}>
              <Field label="Link to the story on Medium" hint="We’ll mark it as posted and show the link on this post.">
                {(p) => <Input {...p} type="url" required placeholder="https://medium.com/@you/…" value={url} onChange={(e) => setUrl(e.target.value)} />}
              </Field>
              {error && (
                <Notice tone="err" className="mt-3">
                  {error}
                </Notice>
              )}
              <div className="mt-4 flex justify-end">
                <Button type="submit" variant="primary" disabled={saving || !url.trim()}>
                  {saving && <Loader2 className="animate-spin" aria-hidden />}
                  It’s posted
                </Button>
              </div>
            </form>
          </Step>
        </ol>
      )}
    </Modal>
  );
}

/** The story's opening as plain text: no heading marks, bullets, link targets or emphasis. */
const excerpt = (md: string) =>
  md
    .replace(/^# .*$/m, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)/gm, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-3">
      <span className={cn("num grid size-7 place-items-center rounded-full bg-accent-wash text-sm font-bold text-accent")}>{n}</span>
      <div className="pt-0.5">
        <h3 className="font-semibold">{title}</h3>
        <div className="mt-2">{children}</div>
      </div>
    </li>
  );
}

function Check2({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2 sm:grid-cols-[7rem_minmax(0,1fr)]">
      <span className="text-ink-3">{label}</span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}
