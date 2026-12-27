"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { PLATFORM_INFO, type PlatformId } from "@posthub/core";
import { Select } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Option = { value: string; label: string };

const PERIODS: Option[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "month", label: "Month" },
];

/**
 * One row above everything it scopes: the period first, then client, platform and account.
 * Each change replaces the URL, so a filtered view can be bookmarked or shared with a colleague.
 */
export function AnalyticsFilters({
  months,
  groups,
  platforms,
  accounts,
}: {
  /** "YYYY-MM", newest first. */
  months: Option[];
  groups: Option[];
  platforms: PlatformId[];
  accounts: Array<Option & { platform: PlatformId; groupIds: string[] }>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const get = (k: string) => params.get(k) ?? "";
  const period = get("period") || "30d";

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    start(() => router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false }));
  };

  // The account list follows the other two filters; a chosen account they rule out is dropped.
  const shown = accounts.filter((a) => (!get("platform") || a.platform === get("platform")) && (!get("groupId") || a.groupIds.includes(get("groupId"))));

  return (
    <div className={cn("mb-6 flex flex-wrap items-center gap-2 transition-opacity", pending && "opacity-60")} role="group" aria-label="Filters">
      <div className="inline-flex h-9 rounded-lg border border-rule-strong bg-surface p-0.5 shadow-xs" role="radiogroup" aria-label="Period">
        {PERIODS.map((p) => (
          <button
            key={p.value}
            type="button"
            role="radio"
            aria-checked={period === p.value}
            onClick={() => set({ period: p.value === "30d" ? "" : p.value, month: "" })}
            className={cn("rounded-md px-3 text-sm font-semibold text-ink-2 transition-colors hover:text-ink", period === p.value && "bg-accent-wash text-accent hover:text-accent")}
          >
            {p.label}
          </button>
        ))}
      </div>
      {period === "month" && (
        <Select aria-label="Month" className="w-44" value={get("month") || months[0]?.value} onChange={(e) => set({ month: e.target.value })}>
          {months.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
      )}
      {groups.length > 0 && (
        <Select aria-label="Client" className="w-44" value={get("groupId")} onChange={(e) => set({ groupId: e.target.value, accountId: "" })}>
          <option value="">All clients</option>
          {groups.map((g) => (
            <option key={g.value} value={g.value}>
              {g.label}
            </option>
          ))}
        </Select>
      )}
      <Select aria-label="Platform" className="w-40" value={get("platform")} onChange={(e) => set({ platform: e.target.value, accountId: "" })}>
        <option value="">All platforms</option>
        {platforms.map((p) => (
          <option key={p} value={p}>
            {PLATFORM_INFO[p].name}
          </option>
        ))}
      </Select>
      <Select aria-label="Account" className="w-52" value={get("accountId")} onChange={(e) => set({ accountId: e.target.value })}>
        <option value="">All accounts</option>
        {shown.map((a) => (
          <option key={a.value} value={a.value}>
            {a.label}
          </option>
        ))}
      </Select>
    </div>
  );
}
