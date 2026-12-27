"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { signOut } from "next-auth/react";
import { BarChart3, BookUser, Building2, CalendarClock, CalendarDays, ChevronsUpDown, FileText, Layers, LayoutDashboard, LogOut, PenSquare, ScrollText, Settings, ShieldCheck, Sparkles, Users, UsersRound } from "lucide-react";
import { can, type Permission, type Role } from "@posthub/core";
import { Avatar } from "@/components/ui/avatar";
import { Logo } from "@/components/ui/logo";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type Workspace = { id: string; name: string; role: Role };

const NAV = [
  {
    heading: null,
    items: [
      { href: "/", label: "Dashboard", icon: LayoutDashboard, match: /^\/$/ },
      { href: "/drafts", label: "Drafts", icon: FileText, match: /^\/(drafts|compose)(\/|$)/ },
      { href: "/calendar", label: "Calendar", icon: CalendarDays, match: /^\/calendar(\/|$)/ },
      { href: "/posts", label: "Posts", icon: CalendarClock, match: /^\/posts(\/|$)/ },
      { href: "/approvals", label: "Approvals", icon: ShieldCheck, match: /^\/approvals(\/|$)/ },
      { href: "/analytics", label: "Analytics", icon: BarChart3, match: /^\/analytics(\/|$)/, permission: "analytics:read" as Permission },
      { href: "/accounts", label: "Accounts", icon: UsersRound, match: /^\/accounts(\/(?!groups)[^/]+)?$/ },
      { href: "/accounts/groups", label: "Groups", icon: Layers, match: /^\/accounts\/groups(\/|$)/ },
      { href: "/contacts", label: "Contacts", icon: BookUser, match: /^\/contacts(\/|$)/ },
    ],
  },
  {
    heading: "Settings",
    items: [
      { href: "/settings/workspace", label: "Workspace", icon: Settings, match: /^\/settings\/workspace/ },
      { href: "/settings/members", label: "Members", icon: Users, match: /^\/settings\/members/ },
      { href: "/settings/ai", label: "AI & voice", icon: Sparkles, match: /^\/settings\/(ai|prompts|brand-voices)/ },
      { href: "/settings/audit", label: "Audit log", icon: ScrollText, match: /^\/settings\/audit/, permission: "audit:read" as Permission },
    ],
  },
] as Array<{ heading: string | null; items: Array<{ href: string; label: string; icon: typeof FileText; match: RegExp; permission?: Permission }> }>;

export function Sidebar({
  user,
  workspace,
  workspaces,
  attentionCount,
  postAttentionCount = 0,
  approvalCount = 0,
}: {
  user: { name: string; email: string };
  workspace: Workspace;
  workspaces: Workspace[];
  attentionCount: number;
  /** Posts that failed, or that a person must check. */
  postAttentionCount?: number;
  /** Posts waiting for approval (shown to people who can approve). */
  approvalCount?: number;
}) {
  const pathname = usePathname();
  const router = useRouter();

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  async function createPost() {
    setCreating(true);
    setCreateError(null);
    const res = await api<{ draft: { id: string } }>("/api/drafts", { body: {} });
    if (res.ok) router.push(`/compose/${res.data.draft.id}`);
    else setCreateError(res.message);
    setCreating(false);
  }

  async function switchWorkspace(id: string) {
    const res = await api("/api/workspace/switch", { body: { workspaceId: id } });
    if (res.ok) {
      router.push("/");
      router.refresh();
    }
  }

  return (
    <aside className="flex flex-col gap-5 border-b bg-surface px-4 py-5 md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
      <div className="px-1">
        <Logo />
      </div>

      {/* Workspace switcher */}
      <label className="relative flex items-center gap-2.5 rounded-lg border bg-surface px-2.5 py-2 shadow-xs hover:bg-sunken">
        <span className="grid size-7 place-items-center rounded-md bg-accent-wash text-accent">
          <Building2 className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{workspace.name}</span>
          <span className="block text-xs text-ink-2 capitalize">{workspace.role}</span>
        </span>
        {workspaces.length > 1 && (
          <>
            <ChevronsUpDown className="size-4 text-ink-3" aria-hidden />
            <select
              aria-label="Switch workspace"
              value={workspace.id}
              onChange={(e) => switchWorkspace(e.target.value)}
              className="absolute inset-0 cursor-pointer opacity-0"
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </>
        )}
      </label>

      <div>
        <button
          type="button"
          onClick={createPost}
          disabled={creating}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent text-base font-semibold text-accent-ink shadow-xs transition-colors hover:bg-accent-hover disabled:cursor-wait disabled:opacity-70"
        >
          <PenSquare className="size-4" aria-hidden />
          {creating ? "Opening…" : "Create post"}
        </button>
        {createError && <p role="alert" className="mt-2 text-sm text-err">{createError}</p>}
      </div>

      <nav aria-label="Main" className="-mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:flex-col md:gap-5 md:px-0">
        {NAV.map((section, i) => (
          <div key={i} className="min-w-max">
            {section.heading && <p className="hidden px-2.5 pb-1.5 text-xs font-semibold text-ink-3 md:block">{section.heading}</p>}
            <ul className="flex gap-1 md:flex-col md:gap-0.5">
              {section.items.filter((item) => !item.permission || can(workspace.role, item.permission)).map((item) => {
                const active = item.match.test(pathname);
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-base font-medium transition-colors",
                        active ? "bg-accent-wash text-accent" : "text-ink-2 hover:bg-sunken hover:text-ink",
                      )}
                    >
                      <Icon className="size-[18px]" aria-hidden />
                      <span className="flex-1">{item.label}</span>
                      {(() => {
                        const approvals = item.href === "/approvals";
                        const n = item.href === "/accounts" ? attentionCount : item.href === "/posts" ? postAttentionCount : approvals ? approvalCount : 0;
                        return n > 0 ? (
                          <span
                            className={cn("grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-xs font-semibold text-white", approvals ? "bg-warn" : "bg-err")}
                            title={approvals ? `${n} waiting for approval` : `${n} need attention`}
                          >
                            {n}
                          </span>
                        ) : null;
                      })()}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="flex items-center gap-2.5 rounded-lg px-1 md:mt-auto">
        <Avatar name={user.name} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{user.name}</span>
          <span className="block truncate text-xs text-ink-2">{user.email}</span>
        </span>
        <button
          type="button"
          onClick={() => signOut({ callbackUrl: "/sign-in" })}
          aria-label="Sign out"
          title="Sign out"
          className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink"
        >
          <LogOut className="size-4" aria-hidden />
        </button>
      </div>
    </aside>
  );
}
