"use client";

import { useState } from "react";
import { Info, RefreshCw } from "lucide-react";
import { METRIC_LABELS, type MetricKey, type PlatformId } from "@posthub/core";
import type { PostStatRow } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { cn, compact, full, relativeTime } from "@/lib/utils";

/** Columns (each shows when any account has it); the rest are listed under each account. */
const COLUMNS: MetricKey[] = ["views", "reach"];
const BREAKDOWN: MetricKey[] = ["likes", "reactions", "comments", "shares", "saves", "forwards"];

/**
 * A published post's numbers, account by account, as last read from each platform. "Refresh"
 * asks the worker to read them at its next round instead of waiting for the schedule.
 */
export function PostResults({ postId, rows, names }: { postId: string; rows: PostStatRow[]; names: Record<string, { name: string; platform: PlatformId }> }) {
  const [state, setState] = useState<"idle" | "busy" | "queued" | string>("idle");
  if (!rows.length) return null;
  const cols = COLUMNS.filter((k) => rows.some((r) => r.metrics[k] !== null));
  const eng = rows.some((r) => r.engagements !== null);
  const clicks = rows.some((r) => r.linkClicks !== null);
  const last = rows.map((r) => r.fetchedAt).filter((x): x is string => !!x).sort().at(-1) ?? null;
  const next = rows.map((r) => r.nextFetchAt).filter((x): x is string => !!x).sort()[0] ?? null;

  const refresh = async () => {
    setState("busy");
    const r = await api<{ queued: number }>(`/api/posts/${postId}/stats`, { method: "POST" });
    setState(r.ok ? "queued" : r.message);
  };

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <h2 className="font-bold">Results</h2>
          <p className="text-xs text-ink-3">
            {last ? `Read ${relativeTime(last)}` : "Not read yet"}
            {next ? ` · next read ${relativeTime(next)}` : ""}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={refresh} disabled={state === "busy" || state === "queued"}>
          <RefreshCw className={cn(state === "busy" && "animate-spin")} aria-hidden />
          {state === "queued" ? "Reading within a minute" : "Refresh"}
        </Button>
      </div>
      {state !== "idle" && state !== "busy" && state !== "queued" && <p className="border-b bg-err-wash px-5 py-2 text-sm text-err">{state}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs font-semibold text-ink-2">
            <tr className="border-b">
              <th className="py-2 pr-3 pl-5">Account</th>
              {cols.map((k) => (
                <th key={k} className="px-3 py-2 text-right">
                  {METRIC_LABELS[k]}
                </th>
              ))}
              {eng && <th className="px-3 py-2 text-right">Engagements</th>}
              {clicks && <th className="py-2 pr-5 pl-3 text-right">Link clicks</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const who = names[r.accountId];
              return (
                <tr key={r.accountId} className="border-t align-top first:border-t-0">
                  <td className="py-2.5 pr-3 pl-5">
                    <span className="flex items-center gap-2 font-medium">
                      <PlatformIcon platform={r.platform} />
                      <span className="truncate">{who?.name ?? "Disconnected account"}</span>
                    </span>
                    {BREAKDOWN.some((k) => r.metrics[k] !== null) && (
                      <span className="mt-0.5 block pl-6 text-xs text-ink-3">
                        {BREAKDOWN.filter((k) => r.metrics[k] !== null)
                          .map((k) => `${full(r.metrics[k])} ${METRIC_LABELS[k].toLowerCase()}`)
                          .join(" · ")}
                      </span>
                    )}
                    {r.status === "pending" && <span className="mt-1 block pl-6 text-xs text-ink-3">First read about an hour after posting.</span>}
                    {r.note && r.status !== "ok" && (
                      <span className={cn("mt-1 flex items-start gap-1 pl-6 text-xs", r.status === "error" ? "text-err" : "text-ink-2")}>
                        <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
                        {r.note}
                      </span>
                    )}
                  </td>
                  {cols.map((k) => (
                    <td key={k} className={cn("num px-3 py-2.5 text-right", r.metrics[k] === null && "text-ink-3")} title={full(r.metrics[k])}>
                      {compact(r.metrics[k])}
                    </td>
                  ))}
                  {eng && (
                    <td className={cn("num px-3 py-2.5 text-right", r.engagements === null && "text-ink-3")} title={full(r.engagements)}>
                      {compact(r.engagements)}
                    </td>
                  )}
                  {clicks && <td className={cn("num py-2.5 pr-5 pl-3 text-right", r.linkClicks === null && "text-ink-3")}>{compact(r.linkClicks)}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
