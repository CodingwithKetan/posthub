"use client";

import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { PLATFORMS, PLATFORM_INFO } from "@posthub/core";
import type { AccountDTO } from "@posthub/db";
import { Avatar } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import { PlatformTile } from "@/components/ui/platform";
import { AccountStatusBadge } from "@/components/ui/status";
import { cn } from "@/lib/utils";

type Props = {
  accounts: AccountDTO[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  disabled?: boolean;
};

/**
 * Platform → account checkbox tree. Used for groups now, and for choosing where to
 * publish in the composer later. Platform checkboxes select every visible account
 * on that platform; label shortcuts add every account carrying that label.
 */
export function AccountTree({ accounts, selected, onChange, disabled }: Props) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLocaleLowerCase();
  const visible = useMemo(
    () =>
      q
        ? accounts.filter((a) => [a.displayName, a.handle ?? "", ...a.labels].some((s) => s.toLocaleLowerCase().includes(q)))
        : accounts,
    [accounts, q],
  );
  const labels = useMemo(() => [...new Set(accounts.flatMap((a) => a.labels))].filter((l) => l !== "sample").sort(), [accounts]);

  const set = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    onChange(next);
  };
  const visibleIds = visible.map((a) => a.id);
  const allVisible = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
        <label className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            type="search"
            placeholder="Search accounts or labels"
            aria-label="Search accounts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-9 w-full rounded-lg border bg-surface pr-3 pl-9 text-base shadow-xs placeholder:text-ink-3 focus:border-accent focus:ring-4 focus:ring-accent/10 focus:outline-none"
          />
        </label>
        <button
          type="button"
          disabled={disabled || visibleIds.length === 0}
          onClick={() => set(visibleIds, !allVisible)}
          className="h-9 rounded-lg px-3 text-base font-semibold text-accent hover:bg-accent-wash disabled:opacity-50"
        >
          {allVisible ? "Clear all" : q ? "Select matches" : "Select all"}
        </button>
      </div>

      {labels.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b px-5 py-2.5">
          <span className="mr-1 text-sm text-ink-2">Add by label</span>
          {labels.map((l) => (
            <button
              key={l}
              type="button"
              disabled={disabled}
              onClick={() => set(accounts.filter((a) => a.labels.includes(l)).map((a) => a.id), true)}
              className="inline-flex h-7 items-center gap-1 rounded-full border bg-surface pr-2.5 pl-2 text-xs font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
            >
              <Plus className="size-3" aria-hidden />
              {l}
            </button>
          ))}
        </div>
      )}

      {visible.length === 0 && <p className="px-5 py-8 text-center text-ink-2">No accounts match “{query}”.</p>}

      <ul>
        {PLATFORMS.map((p) => {
          const rows = visible.filter((a) => a.platform === p);
          if (rows.length === 0) return null;
          const ids = rows.map((a) => a.id);
          const count = ids.filter((id) => selected.has(id)).length;
          const state = count === 0 ? false : count === ids.length ? true : "indeterminate";
          const headingId = `tree-${p}`;
          return (
            <li key={p} className="border-b last:border-b-0">
              <label className="flex cursor-pointer items-center gap-3 bg-sunken/50 px-5 py-2.5 hover:bg-sunken">
                <Checkbox checked={state} disabled={disabled} onCheckedChange={() => set(ids, state !== true)} aria-labelledby={headingId} />
                <PlatformTile platform={p} size="sm" />
                <span id={headingId} className="font-semibold">
                  {PLATFORM_INFO[p].name}
                </span>
                <span className={cn("num ml-auto text-sm", count > 0 ? "font-semibold text-accent" : "text-ink-3")}>
                  {count} of {ids.length}
                </span>
              </label>
              <ul role="group" aria-labelledby={headingId}>
                {rows.map((a) => {
                  const on = selected.has(a.id);
                  return (
                    <li key={a.id}>
                      <label className={cn("flex cursor-pointer items-center gap-3 py-2 pr-5 pl-12 hover:bg-sunken/60", on && "bg-accent-wash/50")}>
                        <Checkbox checked={on} disabled={disabled} onCheckedChange={(v) => set([a.id], v === true)} />
                        <Avatar name={a.displayName} src={a.avatarUrl} size="sm" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{a.displayName}</span>
                          {a.handle && <span className="block truncate text-sm text-ink-2">{a.handle}</span>}
                        </span>
                        {a.status !== "active" && <AccountStatusBadge status={a.status} />}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
