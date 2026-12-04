"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import { templateProblem, templateSlots, type WhatsAppTemplateDef } from "@posthub/core";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

const STATUS_TONE: Record<string, string> = {
  APPROVED: "bg-ok-wash text-ok",
  PENDING: "bg-warn-wash text-warn",
  IN_APPEAL: "bg-warn-wash text-warn",
  PAUSED: "bg-warn-wash text-warn",
  REJECTED: "bg-err-wash text-err",
  DISABLED: "bg-err-wash text-err",
};

const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

/**
 * The number's message templates as synced from Meta. Templates are created and approved in
 * WhatsApp Manager; PostHub only reads them, so "Refresh" is how a new one shows up here.
 */
export function WhatsAppTemplates({ accountId, templates: initial, syncedAt: initialSynced, canRefresh }: { accountId: string; templates: WhatsAppTemplateDef[]; syncedAt: string | null; canRefresh: boolean }) {
  const router = useRouter();
  const [templates, setTemplates] = useState(initial);
  const [syncedAt, setSyncedAt] = useState(initialSynced);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setError(null);
    const res = await api<{ templates: WhatsAppTemplateDef[]; syncedAt: string }>(`/api/accounts/${accountId}/templates`, { method: "POST" });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    setTemplates(res.data.templates);
    setSyncedAt(res.data.syncedAt);
    router.refresh();
  }

  const usable = templates.filter((t) => !templateProblem(t)).length;
  return (
    <section aria-labelledby="templates-heading" className="rounded-xl border bg-surface p-6 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="templates-heading" className="text-lg font-semibold">Message templates</h2>
          <p className="mt-1 text-ink-2">
            {templates.length ? `${usable} of ${templates.length} can be used for posts.` : "None yet."} Create templates in WhatsApp Manager; Meta reviews each one.
            {syncedAt && <span className="text-ink-3"> Read {relativeTime(syncedAt)}.</span>}
          </p>
        </div>
        {canRefresh && (
          <Button size="sm" onClick={refresh} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
            {busy ? "Reading…" : "Refresh"}
          </Button>
        )}
      </div>
      {error && <Notice tone="err" className="mt-4">{error}</Notice>}
      {templates.length > 0 && (
        <ul className="mt-5 divide-y rounded-lg border">
          {templates.map((t) => {
            const problem = templateProblem(t);
            const vars = templateSlots(t).length;
            return (
              <li key={`${t.name}|${t.language}`} className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{t.name}</span>
                    <span className="text-sm text-ink-3">{t.language}</span>
                    <span className="text-sm text-ink-3">· {label(t.category)}</span>
                  </p>
                  <p className="mt-1 line-clamp-2 text-sm text-ink-2">{t.body}</p>
                  {problem && t.status === "APPROVED" && <p className="mt-1 text-sm text-warn">{problem}</p>}
                  {t.rejectedReason && <p className="mt-1 text-sm text-err">Rejected: {label(t.rejectedReason)}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2 text-sm text-ink-3">
                  {vars > 0 && <span>{vars} variable{vars === 1 ? "" : "s"}</span>}
                  {t.header && t.header.format !== "TEXT" && <span>· {label(t.header.format)} header</span>}
                  <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium", STATUS_TONE[t.status] ?? "bg-sunken text-ink-2")}>{label(t.status)}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
