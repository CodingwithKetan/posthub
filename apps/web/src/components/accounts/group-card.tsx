"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DropdownMenu } from "radix-ui";
import { AlertCircle, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { PLATFORMS, PLATFORM_INFO } from "@posthub/core";
import type { AccountDTO, AccountGroupDTO } from "@posthub/db";
import { AvatarStack } from "@/components/ui/avatar-stack";
import { Button } from "@/components/ui/button";
import { Modal, ModalClose } from "@/components/ui/modal";
import { PlatformIcon } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { cn, plural, relativeTime } from "@/lib/utils";

export function GroupCard({ group: g, members, canEdit }: { group: AccountGroupDTO; members: AccountDTO[]; canEdit: boolean }) {
  const broken = members.filter((a) => a.status === "expired" || a.status === "error").length;
  const perPlatform = PLATFORMS.map((p) => [p, members.filter((a) => a.platform === p).length] as const).filter(([, n]) => n > 0);

  return (
    <article className={cn("relative flex flex-col rounded-xl border bg-surface p-5 shadow-card transition-shadow hover:shadow-pop", broken > 0 && "border-err/30")}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Link
            href={`/accounts/groups/${g.id}`}
            className="block truncate text-lg font-semibold text-ink after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none"
          >
            {g.name}
          </Link>
          {g.description && <p className="mt-0.5 line-clamp-2 text-sm text-ink-2">{g.description}</p>}
        </div>
        {canEdit && <GroupMenu group={g} />}
      </div>

      <div className="mt-4 flex min-h-8 items-center justify-between gap-3">
        {members.length === 0 ? (
          <span className="text-sm text-ink-3">No accounts yet</span>
        ) : (
          <AvatarStack people={members.map((a) => ({ id: a.id, name: a.displayName, src: a.avatarUrl }))} />
        )}
      </div>

      {perPlatform.length > 0 && (
        <ul className="mt-4 flex flex-wrap gap-1.5" aria-label="Accounts per platform">
          {perPlatform.map(([p, n]) => (
            <li key={p} className="num inline-flex h-7 items-center gap-1.5 rounded-full bg-sunken pr-2.5 pl-2 text-xs font-semibold text-ink-2">
              <PlatformIcon platform={p} className="size-3.5" />
              <span>
                {n}
                <span className="sr-only"> {PLATFORM_INFO[p].name}</span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="flex-1" />
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-3 text-xs whitespace-nowrap text-ink-2">
        {broken > 0 ? (
          <span className="inline-flex items-center gap-1.5 font-semibold text-err">
            <AlertCircle className="size-3.5" aria-hidden />
            {broken} can’t publish right now
          </span>
        ) : (
          <span>{plural(members.length, "account", "accounts")}</span>
        )}
        <span className="num">Edited {relativeTime(g.updatedAt)}</span>
      </div>
    </article>
  );
}

const ITEM = "flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-base outline-none";

function GroupMenu({ group }: { group: AccountGroupDTO }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          aria-label={`More actions for ${group.name}`}
          className="relative z-10 -mt-1 -mr-1 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink data-[state=open]:bg-sunken"
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-40 rounded-xl border bg-surface p-1 shadow-pop">
            <DropdownMenu.Item asChild className={cn(ITEM, "data-[highlighted]:bg-sunken")}>
              <Link href={`/accounts/groups/${group.id}`}>
                <Pencil className="size-4 text-ink-2" aria-hidden />
                Edit group
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => setConfirm(true)} className={cn(ITEM, "text-err data-[highlighted]:bg-err-wash")}>
              <Trash2 className="size-4" aria-hidden />
              Delete…
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <DeleteGroupModal group={group} open={confirm} onOpenChange={setConfirm} />
    </>
  );
}

/** Confirmation for deleting a group. Accounts are untouched. */
export function DeleteGroupModal({
  group,
  open,
  onOpenChange,
  onDeleted,
  trigger,
}: {
  group: AccountGroupDTO;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onDeleted?: () => void;
  trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setPending(true);
    setError(null);
    const res = await api(`/api/account-groups/${group.id}`, { method: "DELETE" });
    setPending(false);
    if (!res.ok) return setError(res.message);
    onOpenChange?.(false);
    if (onDeleted) onDeleted();
    else router.refresh();
  }

  return (
    <Modal
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={`Delete “${group.name}”?`}
      description="The group goes away. Its accounts stay connected and keep their settings."
    >
      {error && <p className="mb-4 text-sm text-err">{error}</p>}
      <div className="flex justify-end gap-2">
        <ModalClose asChild>
          <Button variant="secondary">Keep group</Button>
        </ModalClose>
        <Button variant="danger-solid" onClick={remove} disabled={pending}>
          {pending ? "Deleting…" : "Delete group"}
        </Button>
      </div>
    </Modal>
  );
}
