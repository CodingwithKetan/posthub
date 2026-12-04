"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, History, RotateCcw } from "lucide-react";
import { unknownVariables, type TemplateKey } from "@posthub/ai/browser";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Card, Notice } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

export type TemplateSummary = {
  key: TemplateKey;
  name: string;
  description: string;
  variables: readonly string[];
  defaultBody: string;
  body: string;
  version: number;
  versions: number;
  updatedAt: string | null;
  isDefault: boolean;
};
type Version = { key: string; version: number; body: string; note: string; createdAt: string; createdBy: string };

const GROUPS: Array<{ label: string; test: (k: string) => boolean }> = [
  { label: "Writing", test: (k) => k === "package" || k === "rewrite" || k === "localize" },
  { label: "Platform versions", test: (k) => k.startsWith("platform.") },
  { label: "Images and safety", test: (k) => k === "alt_text" || k === "moderation" },
];

const VAR_HINT: Record<string, string> = {
  topic: "What the post is about",
  tone: "Tone from the brief",
  audience: "Who it's for",
  language: "Language name, e.g. Hindi (hi)",
  brandVoice: "The chosen brand voice, with its words and examples",
  keywords: "Keywords from the brief",
  notes: "Facts, offers and links the person gave",
  allowedUrls: "The only URLs the AI may use",
  bannedClaims: "Your banned phrases",
  maxLength: "The length limit, from the platform rules",
  platform: "Platform name",
  style: "Platform style notes, from the platform rules",
  hashtagRules: "Hashtag count and placement, from the platform rules",
  tagRules: "Tag rules, from the platform rules",
  titleMax: "Title length limit",
  field: "Name of the field being rewritten",
  instruction: "What the person asked for (shorter, more formal…)",
};

export function PromptEditor({ templates }: { templates: TemplateSummary[] }) {
  const [selected, setSelected] = useState<TemplateKey>(templates[0]!.key);
  const t = templates.find((x) => x.key === selected)!;
  return (
    <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <nav aria-label="Templates" className="flex flex-col gap-5">
        {GROUPS.map((g) => (
          <div key={g.label}>
            <p className="px-2.5 pb-1.5 text-xs font-semibold text-ink-3">{g.label}</p>
            <ul className="flex flex-col gap-0.5">
              {templates
                .filter((x) => g.test(x.key))
                .map((x) => (
                  <li key={x.key}>
                    <button
                      type="button"
                      onClick={() => setSelected(x.key)}
                      aria-current={x.key === selected ? "true" : undefined}
                      className={cn(
                        "flex h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-base font-medium transition-colors",
                        x.key === selected ? "bg-accent-wash text-accent" : "text-ink-2 hover:bg-sunken hover:text-ink",
                      )}
                    >
                      <span className="truncate">{x.name}</span>
                      {!x.isDefault && <span className="size-1.5 shrink-0 rounded-full bg-accent" title="Edited" aria-label="Edited" />}
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </nav>
      <TemplateForm key={`${t.key}:${t.version}`} t={t} />
    </div>
  );
}

function TemplateForm({ t }: { t: TemplateSummary }) {
  const router = useRouter();
  const [body, setBody] = useState(t.body);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState<"save" | "restore" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [history, setHistory] = useState<Version[] | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const dirty = body !== t.body;
  const unknown = useMemo(() => unknownVariables(t.key, body), [t.key, body]);
  const used = useMemo(() => new Set([...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]!)), [body]);

  useEffect(() => {
    if (t.versions === 0) return setHistory([]);
    let live = true;
    api<{ history: Version[] }>(`/api/ai/templates/${t.key}`).then((r) => live && setHistory(r.ok ? r.data.history : []));
    return () => {
      live = false;
    };
  }, [t.key, t.versions]);

  function insert(v: string) {
    const el = area.current;
    const token = `{{${v}}}`;
    if (!el) return setBody((b) => b + token);
    const { selectionStart: a, selectionEnd: b } = el;
    const next = body.slice(0, a) + token + body.slice(b);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + token.length, a + token.length);
    });
  }

  async function save() {
    setPending("save");
    setError(null);
    const res = await api(`/api/ai/templates/${t.key}`, { method: "PUT", body: { body, note } });
    setPending(null);
    if (!res.ok) return setError(res.fields.body ?? res.message);
    setSaved(true);
    setNote("");
    router.refresh();
  }

  async function restore(version: number) {
    setPending("restore");
    setError(null);
    const res = await api(`/api/ai/templates/${t.key}/restore`, { body: { version } });
    setPending(null);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b px-6 py-5">
          <div>
            <h2 className="text-lg font-bold">{t.name}</h2>
            <p className="text-sm text-ink-2">{t.description}</p>
          </div>
          <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium", t.isDefault ? "bg-sunken text-ink-2" : "bg-accent-wash text-accent")}>
            {t.isDefault ? "Built-in" : `Edited · version ${t.version}`}
          </span>
        </div>
        <div className="flex flex-col gap-4 px-6 py-5">
          {error && <Notice tone="err">{error}</Notice>}
          <div>
            <p className="mb-2 text-sm font-semibold">Variables</p>
            <div className="flex flex-wrap gap-1.5">
              {t.variables.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => insert(v)}
                  title={VAR_HINT[v] ? `${VAR_HINT[v]}. Click to insert.` : "Click to insert"}
                  className={cn(
                    "inline-flex h-7 items-center rounded-md border px-2 font-mono text-xs transition-colors hover:border-accent hover:text-accent",
                    used.has(v) ? "border-accent/30 bg-accent-wash text-accent" : "bg-surface text-ink-2",
                  )}
                >
                  {`{{${v}}}`}
                </button>
              ))}
            </div>
            <p className="mt-2 text-sm text-ink-3">Limits and platform rules arrive through variables, so they stay correct when the rules change. Empty values are written as “(none)”.</p>
          </div>
          <div>
            <label htmlFor="tpl-body" className="sr-only">
              Template
            </label>
            <Textarea
              id="tpl-body"
              ref={area}
              value={body}
              onChange={(e) => {
                setSaved(false);
                setBody(e.target.value);
              }}
              rows={Math.min(24, Math.max(8, body.split("\n").length + 2))}
              spellCheck={false}
              aria-invalid={unknown.length ? true : undefined}
              className="field-sizing-content max-h-[40rem] font-mono text-[13px] leading-6"
            />
            {unknown.length > 0 && (
              <p className="mt-1.5 text-sm text-err">
                Not a variable here: {unknown.map((v) => `{{${v}}}`).join(", ")}. It would be sent to the AI as typed.
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3 rounded-b-xl border-t bg-sunken/50 px-6 py-4">
          {saved && !dirty && (
            <span role="status" className="mr-auto inline-flex items-center gap-1.5 text-sm font-semibold text-ok">
              <Check className="size-4" aria-hidden />
              Saved as a new version
            </span>
          )}
          {dirty && (
            <>
              <Input aria-label="What changed (optional)" placeholder="What changed? (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className="mr-auto max-w-72" />
              <Button variant="ghost" onClick={() => setBody(t.body)}>
                Discard
              </Button>
            </>
          )}
          <Button variant="primary" onClick={save} disabled={!dirty || unknown.length > 0 || pending !== null}>
            {pending === "save" ? "Saving…" : "Save version"}
          </Button>
        </div>
      </Card>

      <Card>
        <div className="flex items-center justify-between gap-3 border-b px-6 py-4">
          <h3 className="inline-flex items-center gap-2 font-bold">
            <History className="size-4 text-ink-2" aria-hidden />
            History
          </h3>
          {!t.isDefault && (
            <Button size="sm" variant="ghost" onClick={() => restore(0)} disabled={pending !== null}>
              <RotateCcw aria-hidden />
              Reset to built-in
            </Button>
          )}
        </div>
        {history === null ? (
          <p className="px-6 py-5 text-sm text-ink-3">Loading…</p>
        ) : history.length === 0 ? (
          <p className="px-6 py-5 text-sm text-ink-2">Never edited. Saving creates version 1; you can always come back to the built-in text.</p>
        ) : (
          <ol className="divide-y">
            {history.map((h) => (
              <li key={h.version} className="flex flex-wrap items-center gap-3 px-6 py-3">
                <span className="num grid h-6 min-w-8 place-items-center rounded-md bg-sunken px-1.5 text-xs font-semibold text-ink-2">v{h.version}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{h.note || "No note"}</p>
                  <p className="text-xs text-ink-3">{relativeTime(h.createdAt)}</p>
                </div>
                {h.version === t.version ? (
                  <span className="text-xs font-semibold text-ok">In use</span>
                ) : (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setBody(h.body)}>
                      Load
                    </Button>
                    <Button size="sm" onClick={() => restore(h.version)} disabled={pending !== null}>
                      Restore
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
