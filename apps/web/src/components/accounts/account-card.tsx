"use client";

import Link from "next/link";
import { DropdownMenu } from "radix-ui";
import { AlertCircle, MoreHorizontal, RefreshCw, Settings2, Unplug } from "lucide-react";
import type { AccountDTO } from "@posthub/db";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/misc";
import { AccountStatusBadge } from "@/components/ui/status";
import { cn, relativeTime } from "@/lib/utils";
import { ConnectDialog } from "./connect-dialog";

const MAX_LABELS = 3;

export function AccountCard({ account: a, canManage }: { account: AccountDTO; canManage: boolean }) {
  const broken = a.status === "expired" || a.status === "error";
  const attention = a.status !== "active";
  const labels = a.labels.filter((l) => l !== "sample");
  const expiry = a.tokenExpiresAt ? relativeTime(a.tokenExpiresAt) : null;

  return (
    <article
      className={cn(
        "group relative flex flex-col rounded-xl border bg-surface p-4 shadow-card transition-shadow hover:shadow-pop",
        broken && "border-err/30",
        a.status === "expiring" && "border-warn/30",
      )}
    >
      <div className="flex items-start gap-3">
        <span className="relative">
          <Avatar name={a.displayName} src={a.avatarUrl} platform={a.platform} />
          {broken && (
            <span className="absolute -top-1 -left-1 grid size-4 place-items-center rounded-full bg-white">
              <AlertCircle className="size-4 fill-err text-white" aria-hidden />
            </span>
          )}
        </span>
        <div className="min-w-0 flex-1">
          <Link
            href={`/accounts/${a.id}`}
            className="block truncate font-semibold text-ink after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none"
          >
            {a.displayName}
          </Link>
          <p className="truncate text-sm text-ink-2">
            {a.linkedinKind && <span className="text-ink-3">{a.linkedinKind === "organization" ? "Company Page" : "Profile"} · </span>}
            {a.handle ?? `ID ${a.externalId}`}
          </p>
        </div>
        <AccountMenu account={a} canManage={canManage} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <AccountStatusBadge status={a.status} />
        {labels.slice(0, MAX_LABELS).map((l) => (
          <Chip key={l}>{l}</Chip>
        ))}
        {labels.length > MAX_LABELS && <Chip>+{labels.length - MAX_LABELS}</Chip>}
      </div>

      {attention && a.statusReason && <p className="mt-3 text-sm text-ink-2">{a.statusReason}</p>}

      <div className="flex-1" />
      <div className="mt-4 flex min-h-8 items-center justify-between gap-3 border-t pt-3 text-xs text-ink-2">
        <span className="num">
          {expiry && a.status !== "active"
            ? `Token ${new Date(a.tokenExpiresAt!) < new Date() ? "expired" : "expires"} ${expiry}`
            : `Checked ${relativeTime(a.lastVerifiedAt) ?? "never"}`}
        </span>
        {attention && canManage && (
          <ConnectDialog highlight={a.platform} reconnectChat={a.platform === "telegram" ? (a.handle ?? a.externalId) : undefined}>
            <Button size="sm" variant={broken ? "primary" : "secondary"} className="relative z-10">
              <RefreshCw aria-hidden />
              Reconnect
            </Button>
          </ConnectDialog>
        )}
      </div>
    </article>
  );
}

function AccountMenu({ account, canManage }: { account: AccountDTO; canManage: boolean }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={`More actions for ${account.displayName}`}
        className="relative z-10 -mt-1 -mr-1 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink data-[state=open]:bg-sunken"
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-44 rounded-xl border bg-surface p-1 shadow-pop">
          <DropdownMenu.Item asChild className="flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-base outline-none data-[highlighted]:bg-sunken">
            <Link href={`/accounts/${account.id}`}>
              <Settings2 className="size-4 text-ink-2" aria-hidden />
              Account settings
            </Link>
          </DropdownMenu.Item>
          {canManage && (
            <DropdownMenu.Item asChild className="flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-base text-err outline-none data-[highlighted]:bg-err-wash">
              <Link href={`/accounts/${account.id}#disconnect`}>
                <Unplug className="size-4" aria-hidden />
                Disconnect…
              </Link>
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
