import type { JobStatus, PostStatus } from "@posthub/core";
import { cn } from "@/lib/utils";

type Tone = "accent" | "ok" | "warn" | "err" | "muted";
const TONE: Record<Tone, { pill: string; dot: string }> = {
  accent: { pill: "bg-accent-wash text-accent", dot: "bg-accent" },
  ok: { pill: "bg-ok-wash text-ok", dot: "bg-ok" },
  warn: { pill: "bg-warn-wash text-warn", dot: "bg-warn" },
  err: { pill: "bg-err-wash text-err", dot: "bg-err" },
  muted: { pill: "bg-sunken text-ink-2", dot: "bg-ink-3" },
};

const POST: Record<PostStatus, { label: string; tone: Tone; live?: boolean }> = {
  pending_approval: { label: "Waiting for approval", tone: "warn" },
  scheduled: { label: "Scheduled", tone: "accent" },
  publishing: { label: "Publishing", tone: "accent", live: true },
  published: { label: "Published", tone: "ok" },
  partially_published: { label: "Partly published", tone: "warn" },
  failed: { label: "Failed", tone: "err" },
  needs_verification: { label: "Check needed", tone: "warn" },
  canceled: { label: "Canceled", tone: "muted" },
};

const JOB: Record<JobStatus, { label: string; tone: Tone; live?: boolean }> = {
  awaiting_approval: { label: "Waiting for approval", tone: "warn" },
  scheduled: { label: "Scheduled", tone: "accent" },
  queued: { label: "Up next", tone: "accent", live: true },
  publishing: { label: "Publishing", tone: "accent", live: true },
  retrying: { label: "Retrying soon", tone: "warn" },
  published: { label: "Published", tone: "ok" },
  failed: { label: "Failed", tone: "err" },
  needs_verification: { label: "Check needed", tone: "warn" },
  canceled: { label: "Canceled", tone: "muted" },
};

function Pill({ label, tone, live, className }: { label: string; tone: Tone; live?: boolean; className?: string }) {
  const t = TONE[tone];
  return (
    <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap", t.pill, className)}>
      <span className={cn("size-1.5 rounded-full", t.dot, live && "animate-pulse")} aria-hidden />
      {label}
    </span>
  );
}

export const PostStatusBadge = ({ status, className }: { status: PostStatus; className?: string }) => <Pill {...POST[status]} className={className} />;
export const JobStatusBadge = ({ status, handoff, className }: { status: JobStatus; handoff?: boolean; className?: string }) =>
  handoff && status === "needs_verification" ? <Pill label="Your turn" tone="accent" className={className} /> : <Pill {...JOB[status]} className={className} />;
export const HandoffPostBadge = ({ className }: { className?: string }) => <Pill label="Your turn" tone="accent" className={className} />;
export const postStatusLabel = (s: PostStatus) => POST[s].label;
