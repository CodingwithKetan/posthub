import Link from "next/link";
import { AlertTriangle, CheckCircle2, ChevronLeft, Info, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export function Card({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("rounded-xl border bg-surface shadow-card", className)} {...props}>
      {children}
    </div>
  );
}

/** Account labels. */
export function Chip({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-6 items-center rounded-full bg-sunken px-2.5 text-xs font-medium text-ink-2", className)}>{children}</span>
  );
}

const NOTICE_ICON = { neutral: Info, ok: CheckCircle2, warn: AlertTriangle, err: XCircle } as const;

export function Notice({
  tone = "neutral",
  title,
  children,
  action,
  className,
}: {
  tone?: "neutral" | "warn" | "err" | "ok";
  title?: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  const Icon = NOTICE_ICON[tone];
  return (
    <div
      role={tone === "err" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border px-4 py-3 text-sm",
        tone === "neutral" && "border-rule bg-surface text-ink-2",
        tone === "ok" && "border-ok/20 bg-ok-wash text-ink",
        tone === "warn" && "border-warn/20 bg-warn-wash text-ink",
        tone === "err" && "border-err/20 bg-err-wash text-ink",
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          tone === "neutral" && "text-ink-3",
          tone === "ok" && "text-ok",
          tone === "warn" && "text-warn",
          tone === "err" && "text-err",
        )}
      />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold text-ink">{title}</p>}
        {children && <div className={cn(title && "mt-0.5 text-ink-2")}>{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center max-sm:w-full max-sm:pl-7">{action}</div>}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  parent,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  parent?: { href: string; label: string };
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-6">
      <div className="max-w-[68ch]">
        {parent && (
          <Link href={parent.href} className="mb-2 -ml-1 inline-flex items-center gap-0.5 text-sm font-semibold text-ink-2 hover:text-ink">
            <ChevronLeft className="size-4" aria-hidden />
            {parent.label}
          </Link>
        )}
        <h1 className="text-2xl font-bold tracking-[-0.02em]">{title}</h1>
        {description && <p className="mt-1 text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Centred page container. */
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("mx-auto w-full max-w-6xl px-5 py-8 sm:px-8", className)}>{children}</div>;
}

/** Key/value facts list used on detail pages. */
export function Facts({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="divide-y text-sm">
      {items.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[8.5rem_1fr] gap-3 py-2.5">
          <dt className="text-ink-2">{k}</dt>
          <dd className="min-w-0 break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
