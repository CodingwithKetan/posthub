"use client";

import { CheckCircle2, Circle, Coins, Info, Sparkles, TriangleAlert, XCircle } from "lucide-react";
import { Card } from "@/components/ui/misc";
import { cn } from "@/lib/utils";

export type AttentionItem = { pointer: string; label: string; message: string; tone: "block" | "warn" | "review" | "conflict" };
export type Checklist = Array<{ label: string; done: boolean; detail?: string }>;
export type GenerationSummary = {
  model: string;
  totals: { calls: number; inputTokens: number; outputTokens: number; costUsd: number | null };
  notices: string[];
  ms: number | null;
};

const usd = (n: number | null) => (n === null ? "price not set" : n < 0.01 ? "under $0.01" : `$${n.toFixed(2)}`);

export function ReviewPanel({
  checklist,
  items,
  summary,
  onJump,
  footer,
}: {
  checklist: Checklist;
  items: AttentionItem[];
  summary: GenerationSummary | null;
  onJump: (pointer: string) => void;
  footer?: React.ReactNode;
}) {
  const doneCount = checklist.filter((c) => c.done).length;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <div className="border-b px-5 py-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-bold">Ready to schedule?</h2>
            <span className="num text-sm text-ink-2">
              {doneCount}/{checklist.length}
            </span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden>
            <div className={cn("h-full rounded-full transition-all", doneCount === checklist.length ? "bg-ok" : "bg-accent")} style={{ width: `${(doneCount / Math.max(1, checklist.length)) * 100}%` }} />
          </div>
        </div>
        <ul className="flex flex-col gap-2.5 px-5 py-4">
          {checklist.map((c) => (
            <li key={c.label} className="flex items-start gap-2.5 text-sm">
              {c.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden /> : <Circle className="mt-0.5 size-4 shrink-0 text-rule-strong" aria-hidden />}
              <span>
                <span className={c.done ? "text-ink-2" : "font-medium text-ink"}>{c.label}</span>
                {!c.done && c.detail && <span className="block text-xs text-ink-2">{c.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
        {footer && <div className="border-t px-5 py-4">{footer}</div>}
      </Card>

      {items.length > 0 && (
        <Card>
          <h2 className="border-b px-5 py-3.5 font-bold">
            Needs your attention <span className="num font-normal text-ink-2">· {items.length}</span>
          </h2>
          <ul className="max-h-[22rem] divide-y overflow-y-auto">
            {items.map((it, i) => (
              <li key={`${it.pointer}-${i}`}>
                <button type="button" onClick={() => onJump(it.pointer)} className="flex w-full items-start gap-2.5 px-5 py-3 text-left hover:bg-sunken/60">
                  {it.tone === "block" ? (
                    <XCircle className="mt-0.5 size-4 shrink-0 text-err" aria-hidden />
                  ) : it.tone === "warn" ? (
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                  ) : it.tone === "conflict" ? (
                    <Info className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                  ) : (
                    <Sparkles className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                  )}
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-ink">{it.label}</span>
                    <span className="block text-sm text-ink-2">{it.message}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {summary && (
        <Card className="px-5 py-4">
          <h2 className="flex items-center gap-2 text-sm font-bold">
            <Coins className="size-4 text-ink-2" aria-hidden />
            Last generation
          </h2>
          <dl className="mt-2 grid grid-cols-[5.5rem_1fr] gap-y-1 text-sm">
            <dt className="text-ink-2">Model</dt>
            <dd className="truncate font-mono text-xs leading-5">{summary.model}</dd>
            <dt className="text-ink-2">Calls</dt>
            <dd className="num">{summary.totals.calls}</dd>
            <dt className="text-ink-2">Tokens</dt>
            <dd className="num">
              {summary.totals.inputTokens.toLocaleString("en-IN")} in · {summary.totals.outputTokens.toLocaleString("en-IN")} out
            </dd>
            <dt className="text-ink-2">Cost</dt>
            <dd className="num">{usd(summary.totals.costUsd)}</dd>
            {summary.ms !== null && (
              <>
                <dt className="text-ink-2">Took</dt>
                <dd className="num">{(summary.ms / 1000).toFixed(1)} s</dd>
              </>
            )}
          </dl>
          {summary.notices.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1.5 border-t pt-3">
              {summary.notices.map((n) => (
                <li key={n} className="flex items-start gap-2 text-sm text-ink-2">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
                  {n}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
