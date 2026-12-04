"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";
import { PLATFORM_INFO, type PlatformId } from "@posthub/core";
import { Select } from "@/components/ui/input";
import { PlatformIcon } from "@/components/ui/platform";
import { cn } from "@/lib/utils";

/**
 * Platform tabs with counts, search, and label/group filters. Everything lives in the URL,
 * so a filtered view survives reloads and can be shared.
 */
export function AccountToolbar({
  platformCounts,
  total,
  labels,
  groups,
}: {
  platformCounts: Array<[PlatformId, number]>;
  total: number;
  labels: string[];
  groups: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const active = params.get("platform");

  const hrefWith = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    const qs = next.toString();
    return qs ? `/accounts?${qs}` : "/accounts";
  };
  const filtered = ["q", "label", "group", "status"].some((k) => params.get(k));

  const tab = (href: string, selected: boolean, children: React.ReactNode, key: string) => (
    <Link
      key={key}
      href={href}
      aria-current={selected ? "page" : undefined}
      className={cn(
        "inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-semibold whitespace-nowrap transition-colors",
        selected ? "bg-surface text-ink shadow-card" : "text-ink-2 hover:text-ink",
      )}
    >
      {children}
    </Link>
  );

  return (
    <div className="flex flex-col gap-3">
      <nav aria-label="Filter by platform" className="flex gap-1 overflow-x-auto rounded-xl bg-sunken p-1">
        {tab(hrefWith({ platform: null }), !active, <>All <span className="num text-ink-3">{total}</span></>, "all")}
        {platformCounts.map(([p, n]) =>
          tab(
            hrefWith({ platform: p }),
            active === p,
            <>
              <PlatformIcon platform={p} />
              {PLATFORM_INFO[p].name}
              <span className="num text-ink-3">{n}</span>
            </>,
            p,
          ),
        )}
      </nav>

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
          router.push(hrefWith({ q: q || null }));
        }}
      >
        <label className="relative min-w-56 flex-1 sm:max-w-80">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            name="q"
            type="search"
            defaultValue={params.get("q") ?? ""}
            placeholder="Search accounts"
            aria-label="Search accounts"
            className="h-9 w-full rounded-lg border border-rule-strong bg-surface pr-3 pl-9 text-base shadow-xs placeholder:text-ink-3 focus:border-accent focus:ring-4 focus:ring-accent/10 focus:outline-none"
          />
        </label>
        {labels.length > 0 && (
          <Select
            aria-label="Label"
            value={params.get("label") ?? ""}
            onChange={(e) => router.push(hrefWith({ label: e.target.value || null }))}
            className="w-auto max-w-48"
          >
            <option value="">All labels</option>
            {labels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
        )}
        {groups.length > 0 && (
          <Select
            aria-label="Group"
            value={params.get("group") ?? ""}
            onChange={(e) => router.push(hrefWith({ group: e.target.value || null }))}
            className="w-auto max-w-60"
          >
            <option value="">All groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        )}
        {filtered && (
          <Link href={hrefWith({ q: null, label: null, group: null, status: null })} className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-sm font-semibold text-ink-2 hover:bg-sunken hover:text-ink">
            <X className="size-4" aria-hidden />
            Clear filters
          </Link>
        )}
      </form>
    </div>
  );
}
