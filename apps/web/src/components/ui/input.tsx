import { cn } from "@/lib/utils";

const control =
  "w-full rounded-lg border border-rule-strong bg-surface px-3 text-base text-ink shadow-xs placeholder:text-ink-3 transition-[border-color,box-shadow] duration-150 focus:border-accent focus:ring-4 focus:ring-accent/10 focus:outline-none disabled:bg-sunken disabled:text-ink-2 aria-[invalid=true]:border-err aria-[invalid=true]:focus:ring-err/10";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return <input className={cn(control, "h-9", className)} {...props} />;
}

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return <textarea className={cn(control, "min-h-20 py-2 leading-5", className)} {...props} />;
}

/** Native select: accessible and mobile-friendly for free. */
export function Select({ className, children, ...props }: React.ComponentProps<"select">) {
  return (
    <select
      className={cn(control, "h-9 appearance-none bg-[length:10px] bg-[right_0.75rem_center] bg-no-repeat pr-8", className)}
      style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23667085' stroke-width='1.5' stroke-linecap='round'/%3E%3C/svg%3E\")" }}
      {...props}
    >
      {children}
    </select>
  );
}
