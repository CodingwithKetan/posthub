"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, Megaphone, ScrollText, Settings, Sparkles, Users } from "lucide-react";
import { can, type Role } from "@posthub/core";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/settings/workspace", label: "Workspace", icon: Settings },
  { href: "/settings/members", label: "Members", icon: Users },
  { href: "/settings/ai", label: "AI", icon: Sparkles },
  { href: "/settings/prompts", label: "Prompts", icon: FileText },
  { href: "/settings/brand-voices", label: "Brand voices", icon: Megaphone },
  { href: "/settings/audit", label: "Audit log", icon: ScrollText, owner: true },
];

export function SettingsTabs({ role }: { role?: Role }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings" className="-mx-5 mb-6 flex gap-6 overflow-x-auto border-b px-5 sm:mx-0 sm:px-0">
      {TABS.filter((t) => !("owner" in t) || (role && can(role, "audit:read"))).map(({ href, label, icon: Icon }) => {
        const active = pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px inline-flex h-10 shrink-0 items-center gap-2 border-b-2 text-base font-semibold whitespace-nowrap transition-colors",
              active ? "border-accent text-accent" : "border-transparent text-ink-2 hover:text-ink",
            )}
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
