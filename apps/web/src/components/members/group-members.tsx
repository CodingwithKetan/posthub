"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BadgeCheck, Bot, ChevronLeft, ChevronRight, Loader2, RefreshCw, Search, Users } from "lucide-react";
import type { MemberRole } from "@posthub/core";
import type { MembersPage } from "@posthub/db";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, Notice } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

const ROLE_LABEL: Record<MemberRole, string> = { creator: "Owner", admin: "Admin", member: "Member", restricted: "Restricted" };
const ROLE_FILTERS: Array<[MemberRole | null, string]> = [
  [null, "Everyone"],
  ["admin", "Admins"],
  ["member", "Members"],
  ["restricted", "Restricted"],
];
const nf = new Intl.NumberFormat("en-IN");
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function GroupMembers({
  accountId,
  botUsername,
  configured,
  isSample,
  q,
  role,
  result,
}: {
  accountId: string;
  botUsername: string | null;
  configured: boolean;
  isSample: boolean;
  q: string;
  role: MemberRole | null;
  result: MembersPage;
}) {
  const router = useRouter();
  const [search, setSearch] = useState(q);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = result.state;
  const reading = state?.status === "reading";
  const everyone = Object.values(result.roles).reduce((a, b) => a + b, 0);

  // While a read runs, look again every few seconds.
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [reading, router]);

  const href = (patch: Partial<{ q: string; role: MemberRole | null; page: number }>) => {
    const v = { q, role, page: 1, ...patch };
    const sp = new URLSearchParams();
    if (v.q) sp.set("q", v.q);
    if (v.role) sp.set("role", v.role);
    if (v.page > 1) sp.set("page", String(v.page));
    const s = sp.toString();
    return `/accounts/${accountId}/members${s ? `?${s}` : ""}`;
  };

  async function readAgain() {
    setBusy(true);
    setError(null);
    const res = await api(`/api/accounts/${accountId}/members`, { method: "POST" });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  const bot = botUsername ? `@${botUsername}` : "the bot";
  return (
    <div className="flex flex-col gap-6">
      {!configured && (
        <Notice tone="warn" title="Member lists aren’t set up on this server">
          Telegram only lists members through its client API, which needs an app id: set TELEGRAM_API_ID and TELEGRAM_API_HASH from my.telegram.org. See docs/platforms/telegram-members.md.
        </Notice>
      )}

      <Card className="flex flex-wrap items-center gap-x-6 gap-y-3 p-5">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-wash text-accent" aria-hidden>
          <Users className="size-5" />
        </span>
        <div className="min-w-0 flex-1 basis-64">
          {reading ? (
            <p className="flex items-center gap-2 font-semibold">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Reading the member list…
            </p>
          ) : state?.currentRunId ? (
            <p className="font-semibold">
              <span className="num">{nf.format(everyone)}</span> {everyone === 1 ? "member" : "members"}
              {state.total !== null && state.total > everyone && <span className="font-normal text-ink-2"> of {nf.format(state.total)} (Telegram listed {nf.format(everyone)})</span>}
            </p>
          ) : (
            <p className="font-semibold">Not read yet</p>
          )}
          <p className="text-sm text-ink-2">
            {reading
              ? `Started ${relativeTime(state.startedAt) ?? "just now"}. Big groups take a minute or two; you can leave this page.`
              : state?.status === "done" && state.finishedAt
                ? `Read ${relativeTime(state.finishedAt)} by ${bot}. This list doesn’t update by itself.`
                : state?.status === "failed" && state.currentRunId
                  ? `The last read failed. Showing the list from before.`
                  : `${bot} reads the list. It must be an admin of the group; it needs no other rights.`}
          </p>
        </div>
        <Button onClick={readAgain} disabled={busy || reading || !configured || isSample}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
          {state?.currentRunId ? "Read again" : "Read members"}
        </Button>
      </Card>

      {state?.status === "failed" && state.error && <Notice tone="err" title="Couldn’t read the members">{state.error}</Notice>}
      {error && <Notice tone="err">{error}</Notice>}
      {isSample && <Notice>Sample account from the development seed. Its bot is fake, so it can’t read members.</Notice>}

      {state?.currentRunId && (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
            <form
              className="relative min-w-48 flex-1"
              onSubmit={(e) => {
                e.preventDefault();
                router.push(href({ q: search.trim() }));
              }}
            >
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
              <Input aria-label="Search members" placeholder="Search name, @username or ID" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} />
            </form>
            <div className="inline-flex rounded-lg bg-sunken p-1" role="group" aria-label="Show">
              {ROLE_FILTERS.map(([r, label]) => {
                const n = r === null ? everyone : r === "admin" ? result.roles.admin + result.roles.creator : result.roles[r];
                if (r === "restricted" && n === 0) return null;
                return (
                  <Link key={label} href={href({ role: r })} className={cn("h-8 rounded-md px-3 text-sm leading-8 font-medium whitespace-nowrap", role === r ? "bg-surface text-ink shadow-xs" : "text-ink-2 hover:text-ink")} aria-current={role === r ? "true" : undefined}>
                    {label} <span className="num text-ink-3">{nf.format(n)}</span>
                  </Link>
                );
              })}
            </div>
          </div>

          {q && (
            <div className="flex items-center justify-between gap-3 border-b bg-sunken/50 px-5 py-2 text-sm text-ink-2">
              <span>
                <span className="num">{nf.format(result.matching)}</span> {result.matching === 1 ? "match" : "matches"} for “{q}”
              </span>
              <Link href={href({ q: "" })} onClick={() => setSearch("")} className="font-medium text-accent hover:underline">
                Clear search
              </Link>
            </div>
          )}

          {result.members.length === 0 ? (
            <p className="px-5 py-12 text-center text-ink-2">{q || role ? "No members match." : "Telegram listed no members."}</p>
          ) : (
            <ul className="divide-y">
              {result.members.map((m) => (
                <li key={m.userId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                  <Avatar name={m.name} size="sm" />
                  <div className="min-w-0 flex-1 basis-56">
                    <p className={cn("flex items-center gap-1.5 truncate font-semibold", m.isDeleted && "font-normal text-ink-3")}>
                      <span className="truncate">{m.name}</span>
                      {m.isPremium && <BadgeCheck className="size-3.5 shrink-0 text-accent" aria-label="Telegram Premium" />}
                      {m.isBot && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-0.5 text-[11px] font-medium text-ink-2">
                          <Bot className="size-3" aria-hidden />
                          Bot
                        </span>
                      )}
                    </p>
                    <p className="flex flex-wrap gap-x-1.5 text-sm text-ink-2">
                      <span className="max-w-full truncate">{m.username ? `@${m.username}` : <span className="text-ink-3">No username</span>}</span>
                      <span className="num text-ink-3">· ID {m.userId}</span>
                      {m.phone && <span className="num whitespace-nowrap">· {m.phone}</span>}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-sm">
                    {m.joinedAt && <span className="hidden text-ink-3 sm:inline">Joined {day(m.joinedAt)}</span>}
                    <span
                      className={cn(
                        "inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium",
                        m.role === "creator" || m.role === "admin" ? "bg-accent-wash text-accent" : m.role === "restricted" ? "bg-warn-wash text-warn" : "bg-sunken text-ink-2",
                      )}
                    >
                      {ROLE_LABEL[m.role]}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {result.pages > 1 && (
            <div className="flex items-center justify-between border-t px-5 py-3 text-sm">
              <span className="num text-ink-2">
                Page {result.page} of {result.pages} · {nf.format(result.matching)} {q || role ? "matching" : "members"}
              </span>
              <div className="flex gap-2">
                <Button asChild size="sm" variant="secondary" disabled={result.page <= 1}>
                  <Link href={href({ page: result.page - 1 })} aria-disabled={result.page <= 1}>
                    <ChevronLeft aria-hidden />
                    Previous
                  </Link>
                </Button>
                <Button asChild size="sm" variant="secondary" disabled={result.page >= result.pages}>
                  <Link href={href({ page: result.page + 1 })} aria-disabled={result.page >= result.pages}>
                    Next
                    <ChevronRight aria-hidden />
                  </Link>
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      <p className="text-sm text-ink-3">
        Only what Telegram shows a group admin: names, @usernames, IDs, roles and join dates. Phone numbers appear only when a member’s own privacy settings show them. The list is kept until the group is disconnected, and only owners can see it.
      </p>
    </div>
  );
}
