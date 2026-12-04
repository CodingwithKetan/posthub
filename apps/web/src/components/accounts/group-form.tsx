"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { AlertCircle, Trash2 } from "lucide-react";
import { PLATFORMS, PLATFORM_INFO } from "@posthub/core";
import type { AccountDTO, AccountGroupDTO } from "@posthub/db";
import { AvatarStack } from "@/components/ui/avatar-stack";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Card, Notice } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { plural } from "@/lib/utils";
import { AccountTree } from "./account-tree";
import { DeleteGroupModal } from "./group-card";

export function GroupForm({ group, accounts, disabled }: { group?: AccountGroupDTO; accounts: AccountDTO[]; disabled: boolean }) {
  const router = useRouter();
  const [name, setName] = useState(group?.name ?? "");
  const [description, setDescription] = useState(group?.description ?? "");
  const [selected, setSelected] = useState(new Set(group?.accountIds ?? []));
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const chosen = useMemo(() => accounts.filter((a) => selected.has(a.id)), [accounts, selected]);
  const perPlatform = PLATFORMS.map((p) => [p, chosen.filter((a) => a.platform === p).length] as const).filter(([, n]) => n > 0);
  const broken = chosen.filter((a) => a.status === "expired" || a.status === "error").length;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setFields({});
    setError(null);
    const body = { name, description, accountIds: [...selected] };
    const res = group
      ? await api(`/api/account-groups/${group.id}`, { method: "PUT", body })
      : await api("/api/account-groups", { method: "POST", body });
    setPending(false);
    if (!res.ok) {
      setFields(res.fields);
      if (!res.fields.name) setError(res.message);
      return;
    }
    router.push("/accounts/groups");
    router.refresh();
  }

  return (
    <form onSubmit={save} noValidate className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-6">
        {error && <Notice tone="err">{error}</Notice>}

        <Card className="p-5">
          <h2 className="text-lg font-bold tracking-[-0.01em]">Details</h2>
          <div className="mt-4 grid gap-5 sm:grid-cols-2">
            <Field label="Name" error={fields.name}>
              {(p) => (
                <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Client A, all channels" autoFocus={!group} />
              )}
            </Field>
            <Field label="Note" error={fields.description} hint="Optional. Who this group is for.">
              {(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder="Owned by the Pune team" />}
            </Field>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <div className="px-5 pt-5 pb-3">
            <h2 className="text-lg font-bold tracking-[-0.01em]">Accounts</h2>
            <p className="mt-0.5 text-ink-2">Tick a platform to take all of its accounts, or pick them one by one.</p>
            {fields.accountIds && <p className="mt-2 text-sm text-err">{fields.accountIds}</p>}
          </div>
          {accounts.length === 0 ? (
            <div className="px-5 pb-5">
              <Notice action={<Button asChild size="sm" variant="secondary"><Link href="/accounts">Go to accounts</Link></Button>}>
                Connect an account first. Groups are made of connected accounts.
              </Notice>
            </div>
          ) : (
            <AccountTree accounts={accounts} selected={selected} onChange={setSelected} disabled={disabled} />
          )}
        </Card>
      </fieldset>

      <aside className="lg:sticky lg:top-6" aria-label="Summary">
        <Card className="p-5">
          <p className="text-sm font-semibold text-ink-2">In this group</p>
          <p className="num mt-1 text-2xl font-bold tracking-[-0.02em]" aria-live="polite">
            {plural(chosen.length, "account", "accounts")}
          </p>

          {chosen.length > 0 ? (
            <>
              <div className="mt-4">
                <AvatarStack people={chosen.map((a) => ({ id: a.id, name: a.displayName, src: a.avatarUrl }))} max={6} />
              </div>
              <ul className="mt-4 flex flex-col gap-2 border-t pt-4">
                {perPlatform.map(([p, n]) => (
                  <li key={p} className="flex items-center gap-2.5 text-base">
                    <PlatformIcon platform={p} />
                    <span className="flex-1">{PLATFORM_INFO[p].name}</span>
                    <span className="num font-semibold">{n}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="mt-2 text-ink-2">Nothing picked yet.</p>
          )}

          {broken > 0 && (
            <p className="mt-4 flex items-start gap-2 rounded-lg bg-err-wash px-3 py-2 text-sm text-err">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {broken === 1 ? "1 account can’t publish until it’s reconnected." : `${broken} accounts can’t publish until they’re reconnected.`}
            </p>
          )}

          {!disabled && (
            <div className="mt-5 flex flex-col gap-2">
              <Button type="submit" variant="primary" size="lg" disabled={pending}>
                {pending ? "Saving…" : group ? "Save changes" : "Create group"}
              </Button>
              <Button asChild variant="ghost">
                <Link href="/accounts/groups">Cancel</Link>
              </Button>
            </div>
          )}
        </Card>

        {group && !disabled && (
          <DeleteGroupModal
            group={group}
            onDeleted={() => {
              router.push("/accounts/groups");
              router.refresh();
            }}
            trigger={
              <button type="button" className="mt-3 inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg text-base font-semibold text-err hover:bg-err-wash">
                <Trash2 className="size-4" aria-hidden />
                Delete group
              </button>
            }
          />
        )}
      </aside>
    </form>
  );
}
