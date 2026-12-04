import { cn } from "@/lib/utils";

/** PostHub mark: one post fanning out to several channels. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--ph-accent)" />
      <circle cx="11" cy="16" r="4" fill="#fff" />
      <path d="M15 16h3.5M18.5 16l3.5-5.5M18.5 16h3.5M18.5 16l3.5 5.5" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" fill="none" />
      <circle cx="23.5" cy="9.5" r="2" fill="#fff" />
      <circle cx="24" cy="16" r="2" fill="#fff" />
      <circle cx="23.5" cy="22.5" r="2" fill="#fff" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="text-lg font-bold tracking-[-0.02em]">PostHub</span>
    </span>
  );
}
