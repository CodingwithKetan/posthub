import type { Metadata } from "next";
import Link from "next/link";
import { Download, ScrollText } from "lucide-react";
import { can } from "@posthub/core";
import { getWorkspace, listAudit, listMembers } from "@posthub/db";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Card, Notice, Page, PageHeader } from "@/components/ui/misc";
import { AUDIT_AREAS, auditDetails, auditHref, auditLabel } from "@/lib/audit";
import { auditQueryFrom } from "@/lib/audit-query";
import { formatDateTime, relativeTime } from "@/lib/utils";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Audit log" };

type SP = { area?: string; actor?: string; from?: string; to?: string; before?: string; target?: string };

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireContext();
  if (!can(ctx.role, "audit:read")) {
    return (
      <Page>
        <PageHeader title="Settings" />
        <SettingsTabs role={ctx.role} />
        <Notice>Only owners can see the audit log.</Notice>
      </Page>
    );
  }
  const sp = await searchParams;
  const workspace = await getWorkspace(ctx.workspace.id);
  const tz = workspace.settings.timezone;
  const q = auditQueryFrom(sp, tz);
  const [{ entries, next }, members] = await Promise.all([listAudit(ctx.workspace.id, { ...q, limit: 50 }), listMembers(ctx.workspace.id)]);

  const filters = new URLSearchParams(Object.entries({ area: sp.area, actor: sp.actor, from: sp.from, to: sp.to, target: sp.target }).filter((e): e is [string, string] => !!e[1]));
  const filtered = filters.size > 0;
  const olderHref = next ? `/settings/audit?${new URLSearchParams([...filters, ["before", next]])}` : null;

  return (
    <Page>
      <PageHeader title="Settings" description="Who did what in this workspace. Entries can’t be edited or deleted." />
      <SettingsTabs role={ctx.role} />

      <form method="get" className="mb-4 flex flex-wrap items-end gap-3" aria-label="Filter the audit log">
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          Area
          <Select name="area" defaultValue={sp.area ?? ""} className="w-48">
            <option value="">Everything</option>
            {AUDIT_AREAS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          Who
          <Select name="actor" defaultValue={sp.actor ?? ""} className="w-48">
            <option value="">Anyone</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name || m.email}
              </option>
            ))}
            <option value="system">PostHub (automatic)</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          From
          <Input type="date" name="from" defaultValue={q.fromDate ?? ""} className="w-40" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          To
          <Input type="date" name="to" defaultValue={q.toDate ?? ""} className="w-40" />
        </label>
        {sp.target && <input type="hidden" name="target" value={sp.target} />}
        <Button type="submit">Filter</Button>
        {filtered && (
          <Link href="/settings/audit" className="h-10 content-center px-1 text-sm font-semibold text-ink-2 hover:text-ink">
            Clear
          </Link>
        )}
        <a href={`/api/audit/export?${filters}`} className="ml-auto inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-accent hover:bg-accent-wash" download>
          <Download className="size-4" aria-hidden />
          Export CSV
        </a>
      </form>

      {sp.target && (
        <Notice className="mb-4" action={<Link href={`/settings/audit?${new URLSearchParams([...filters].filter(([k]) => k !== "target"))}`} className="text-sm font-semibold text-accent hover:underline">Show everything</Link>}>
          Showing entries about one item only.
        </Notice>
      )}

      {entries.length === 0 ? (
        <Card className="flex flex-col items-center px-6 py-16 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-accent-wash text-accent">
            <ScrollText className="size-5" aria-hidden />
          </span>
          <p className="mt-4 text-lg font-semibold">{filtered || sp.before ? "Nothing matches" : "Nothing recorded yet"}</p>
          <p className="mt-1 max-w-md text-ink-2">{filtered ? "Try a wider date range or another area." : "Changes to accounts, members, settings and posts are recorded here as they happen."}</p>
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b bg-sunken/50 text-left text-xs font-semibold text-ink-3">
              <tr>
                <th scope="col" className="w-44 px-5 py-2.5">When</th>
                <th scope="col" className="w-48 px-3 py-2.5">Who</th>
                <th scope="col" className="px-3 py-2.5">What</th>
                <th scope="col" className="px-5 py-2.5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {entries.map((e) => {
                const href = auditHref(e.targetType, e.targetId, e.meta);
                const details = auditDetails(e.meta, tz);
                return (
                  <tr key={e.id} className="align-top hover:bg-sunken/30">
                    <td className="px-5 py-3 whitespace-nowrap">
                      <time dateTime={e.at} title={formatDateTime(e.at, tz)}>
                        {relativeTime(e.at)}
                      </time>
                      <span className="block text-xs text-ink-3">{formatDateTime(e.at, tz)}</span>
                    </td>
                    <td className="px-3 py-3">
                      {e.actor ? (
                        <span className="flex items-center gap-2">
                          <Avatar name={e.actor.name} size="sm" />
                          <span className="truncate font-medium">{e.actor.name}</span>
                        </span>
                      ) : (
                        <span className="text-ink-2">PostHub</span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <span className="font-medium">{auditLabel(e.action)}</span>
                      {href && (
                        <Link href={href} className="ml-2 text-accent hover:underline">
                          Open
                        </Link>
                      )}
                      <span className="block font-mono text-xs text-ink-3">{e.action}</span>
                    </td>
                    <td className="max-w-md px-5 py-3 break-words text-ink-2">{details || <span className="text-ink-3">–</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t px-5 py-3 text-sm text-ink-2">
            <span>
              {entries.length} {entries.length === 1 ? "entry" : "entries"}
              {sp.before ? " (older)" : ""}
            </span>
            <span className="flex gap-4">
              {sp.before && (
                <Link href={`/settings/audit?${filters}`} className="font-semibold text-accent hover:underline">
                  Newest
                </Link>
              )}
              {olderHref && (
                <Link href={olderHref} className="font-semibold text-accent hover:underline">
                  Older
                </Link>
              )}
            </span>
          </div>
        </Card>
      )}
    </Page>
  );
}
