import type { AccountStatus } from "@posthub/core";
import { cn } from "@/lib/utils";

/** Plain-language connection states, shown as soft pills with a dot. */
const STATUS: Record<AccountStatus, { label: string; pill: string; dot: string }> = {
  active: { label: "Connected", pill: "bg-ok-wash text-ok", dot: "bg-ok" },
  expiring: { label: "Expires soon", pill: "bg-warn-wash text-warn", dot: "bg-warn" },
  expired: { label: "Reconnect needed", pill: "bg-err-wash text-err", dot: "bg-err" },
  error: { label: "Connection error", pill: "bg-err-wash text-err", dot: "bg-err" },
};

export function AccountStatusBadge({ status, className }: { status: AccountStatus; className?: string }) {
  const s = STATUS[status];
  return (
    <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap", s.pill, className)}>
      <span className={cn("size-1.5 rounded-full", s.dot)} aria-hidden />
      {s.label}
    </span>
  );
}

export const statusLabel = (s: AccountStatus) => STATUS[s].label;
export const needsAttention = (s: AccountStatus) => s !== "active";
