"use client";

import { Checkbox as Primitive } from "radix-ui";
import { cn } from "@/lib/utils";

/** Tri-state checkbox (checked / unchecked / "indeterminate") for the account tree. */
export function Checkbox({ className, ...props }: React.ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-[5px] border border-rule-strong bg-surface shadow-xs transition-colors",
        "data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent",
        "disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <Primitive.Indicator className="text-accent-ink">
        {props.checked === "indeterminate" ? (
          <svg viewBox="0 0 10 10" className="size-2.5" aria-hidden>
            <path d="M2 5h6" stroke="currentColor" strokeWidth="1.75" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 10" className="size-2.5" aria-hidden>
            <path d="M1.5 5.2 4 7.6l4.6-5" fill="none" stroke="currentColor" strokeWidth="1.75" />
          </svg>
        )}
      </Primitive.Indicator>
    </Primitive.Root>
  );
}
