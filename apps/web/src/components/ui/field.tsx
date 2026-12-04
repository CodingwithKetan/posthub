"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

/**
 * Label + control + hint/error. The control is rendered by a function so it receives the
 * ids it needs for aria-describedby / aria-invalid.
 */
export function Field({
  label,
  hint,
  error,
  counter,
  className,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  error?: string;
  counter?: { count: number; max: number };
  className?: string;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => React.ReactNode;
}) {
  const id = useId();
  const describedBy = error || hint ? `${id}-desc` : undefined;
  const over = counter && counter.count > counter.max;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold text-ink">
          {label}
        </label>
        {counter && (
          <span className={cn("num text-xs", over ? "font-medium text-err" : "text-ink-3")} aria-live="polite">
            {counter.count.toLocaleString("en-IN")} / {counter.max.toLocaleString("en-IN")}
          </span>
        )}
      </div>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {error ? (
        <p id={describedBy} className="text-sm text-err">
          {error}
        </p>
      ) : hint ? (
        <p id={describedBy} className="text-sm text-ink-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
