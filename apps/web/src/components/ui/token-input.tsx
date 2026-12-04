"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Chip list input for labels, tags and hashtags. Enter or comma adds; Backspace on an
 * empty input removes the last chip; pasting "a, b, c" adds three.
 */
export function TokenInput({
  id,
  value,
  onChange,
  prefix,
  placeholder,
  max = 30,
  disabled,
  ...aria
}: {
  id?: string;
  value: string[];
  onChange: (next: string[]) => void;
  prefix?: string;
  placeholder?: string;
  max?: number;
  disabled?: boolean;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const [draft, setDraft] = useState("");

  function add(raw: string) {
    const parts = raw
      .split(",")
      .map((s) => s.trim().replace(prefix ? new RegExp(`^\\${prefix}+`) : /^$/, ""))
      .filter(Boolean);
    if (parts.length === 0) return;
    const seen = new Set(value.map((v) => v.toLocaleLowerCase()));
    const next = [...value];
    for (const p of parts) {
      if (next.length >= max) break;
      if (!seen.has(p.toLocaleLowerCase())) {
        next.push(p);
        seen.add(p.toLocaleLowerCase());
      }
    }
    onChange(next);
    setDraft("");
  }

  return (
    <div
      className={cn(
        "flex min-h-9 flex-wrap items-center gap-1 rounded-lg border border-rule-strong bg-surface px-1.5 py-1 shadow-xs transition-[border-color,box-shadow] duration-150 focus-within:border-accent focus-within:ring-4 focus-within:ring-accent/10",
        aria["aria-invalid"] && "border-err",
        disabled && "bg-sunken",
      )}
    >
      {value.map((v, i) => (
        <span key={v} className="inline-flex h-6 items-center gap-1 rounded-md bg-sunken pr-1 pl-2 text-sm font-medium text-ink">
          {prefix}
          {v}
          {!disabled && (
            <button
              type="button"
              aria-label={`Remove ${prefix ?? ""}${v}`}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              className="grid size-4 place-items-center rounded-sm text-ink-3 hover:bg-rule hover:text-ink"
            >
              <svg viewBox="0 0 8 8" className="size-2" aria-hidden>
                <path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
          )}
        </span>
      ))}
      <input
        id={id}
        {...aria}
        disabled={disabled || value.length >= max}
        value={draft}
        placeholder={value.length === 0 ? placeholder : undefined}
        onChange={(e) => (e.target.value.includes(",") ? add(e.target.value) : setDraft(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(draft);
          } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => add(draft)}
        className="h-6 min-w-28 flex-1 bg-transparent px-1 text-base outline-none placeholder:text-ink-3"
      />
    </div>
  );
}
