"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { BadgeCheck, Crown, PenLine, UserPlus, UserX } from "lucide-react";
import { ROLES, ROLE_DESCRIPTIONS, type Role } from "@posthub/core";
import type { MemberDTO } from "@posthub/db";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Card, Notice } from "@/components/ui/misc";
import { Modal, ModalClose } from "@/components/ui/modal";
import { api } from "@/lib/api";
import { cn, plural } from "@/lib/utils";

const roleName = (r: Role) => r[0]!.toUpperCase() + r.slice(1);
const ROLE_ICON: Record<Role, typeof Crown> = { owner: Crown, editor: PenLine, approver: BadgeCheck };

export function MembersManager({ members, currentUserId, canManage }: { members: MemberDTO[]; currentUserId: string; canManage: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function changeRole(m: MemberDTO, role: Role) {
    setBusy(m.userId);
    setError(null);
    const res = await api(`/api/workspace/members/${m.userId}`, { method: "PATCH", body: { role } });
    setBusy(null);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-8">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b px-6 py-4">
          <div>
            <h2 className="font-bold">People in this workspace</h2>
            <p className="num text-sm text-ink-2">{plural(members.length, "member", "members")}</p>
          </div>
          {canManage && <AddMember onAdded={() => router.refresh()} />}
        </div>
        {error && (
          <div className="border-b px-6 py-3">
            <Notice tone="err">{error}</Notice>
          </div>
        )}
        <ul className="divide-y">
          {members.map((m) => {
            const you = m.userId === currentUserId;
            return (
              <li key={m.userId} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-6 py-3.5">
                <Avatar name={m.name} />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 truncate font-semibold">
                    {m.name}
                    {you && <span className="rounded-full bg-accent-wash px-2 py-0.5 text-xs font-semibold text-accent">You</span>}
                  </p>
                  <p className="truncate text-sm text-ink-2">{m.email}</p>
                </div>
                {canManage ? (
                  <RolePicker member={m} disabled={busy !== null} onChange={(r) => changeRole(m, r)} />
                ) : (
                  <RolePill role={m.role} />
                )}
                {canManage && <RemoveMember member={m} you={you} onRemoved={() => router.refresh()} />}
              </li>
            );
          })}
        </ul>
      </Card>

      <section aria-labelledby="roles-heading">
        <h2 id="roles-heading" className="font-bold">What each role can do</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          {ROLES.map((r) => {
            const Icon = ROLE_ICON[r];
            const n = members.filter((m) => m.role === r).length;
            return (
              <Card key={r} className="p-5">
                <span className="grid size-9 place-items-center rounded-lg bg-accent-wash text-accent">
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                <p className="mt-3 font-semibold">{roleName(r)}</p>
                <p className="mt-1 text-sm text-ink-2">{ROLE_DESCRIPTIONS[r]}</p>
                <p className="num mt-3 text-xs font-medium text-ink-3">{n === 0 ? "Nobody yet" : plural(n, "person", "people")}</p>
              </Card>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function RolePill({ role }: { role: Role }) {
  const Icon = ROLE_ICON[role];
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-sunken px-2.5 text-sm font-medium text-ink-2">
      <Icon className="size-3.5" aria-hidden />
      {roleName(role)}
    </span>
  );
}

function RolePicker({ member, disabled, onChange }: { member: MemberDTO; disabled: boolean; onChange: (r: Role) => void }) {
  const Icon = ROLE_ICON[member.role];
  return (
    <label className="relative">
      <span className="sr-only">Role for {member.name}</span>
      <Icon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-ink-2" aria-hidden />
      <select
        value={member.role}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as Role)}
        className="h-9 w-36 cursor-pointer appearance-none rounded-lg border bg-surface bg-[length:16px] bg-[right_0.625rem_center] bg-no-repeat pr-8 pl-8 text-base font-medium shadow-xs hover:border-rule-strong focus:border-accent focus:ring-4 focus:ring-accent/10 focus:outline-none disabled:opacity-60"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2398A2B3' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
        }}
      >
        {ROLES.map((r) => (
          <option key={r} value={r}>
            {roleName(r)}
          </option>
        ))}
      </select>
    </label>
  );
}

function RemoveMember({ member, you, onRemoved }: { member: MemberDTO; you: boolean; onRemoved: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setPending(true);
    setError(null);
    const res = await api(`/api/workspace/members/${member.userId}`, { method: "DELETE" });
    setPending(false);
    if (!res.ok) return setError(res.message);
    setOpen(false);
    onRemoved();
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setError(null);
      }}
      size="sm"
      title={you ? "Leave this workspace?" : `Remove ${member.name}?`}
      description={
        you
          ? "You’ll lose access to its accounts and posts. Another owner can add you back."
          : `${member.name} loses access to this workspace. Their PostHub account stays, and posts they wrote stay here.`
      }
      trigger={
        <button
          type="button"
          aria-label={you ? "Leave workspace" : `Remove ${member.name}`}
          title={you ? "Leave workspace" : "Remove from workspace"}
          className="grid size-9 place-items-center rounded-lg text-ink-3 hover:bg-err-wash hover:text-err"
        >
          <UserX className="size-4" aria-hidden />
        </button>
      }
    >
      {error && <Notice tone="err" className="mb-4">{error}</Notice>}
      <div className="flex justify-end gap-2">
        <ModalClose asChild>
          <Button variant="secondary">Cancel</Button>
        </ModalClose>
        <Button variant="danger-solid" onClick={remove} disabled={pending}>
          {pending ? "Removing…" : you ? "Leave workspace" : "Remove"}
        </Button>
      </div>
    </Modal>
  );
}

function AddMember({ onAdded }: { onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function reset() {
    setEmail("");
    setRole("editor");
    setFields({});
    setError(null);
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setFields({});
    setError(null);
    const res = await api("/api/workspace/members", { body: { email, role } });
    setPending(false);
    if (!res.ok) {
      setFields(res.fields);
      if (!res.fields.email) setError(res.message);
      return;
    }
    setOpen(false);
    reset();
    onAdded();
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
      title="Add a member"
      description="They need a PostHub account already. Email invitations come in a later update."
      trigger={
        <Button variant="primary">
          <UserPlus aria-hidden />
          Add member
        </Button>
      }
    >
      <form onSubmit={add} noValidate className="flex flex-col gap-5">
        {error && <Notice tone="err">{error}</Notice>}
        <Field label="Email" error={fields.email}>
          {(p) => <Input {...p} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" autoFocus />}
        </Field>
        <fieldset>
          <legend className="text-sm font-semibold">Role</legend>
          <div className="mt-1.5 flex flex-col gap-2">
            {ROLES.map((r) => {
              const Icon = ROLE_ICON[r];
              const on = role === r;
              return (
                <label
                  key={r}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10",
                    on ? "border-accent bg-accent-wash/60 ring-1 ring-accent" : "hover:border-rule-strong",
                  )}
                >
                  <input type="radio" name="role" value={r} checked={on} onChange={() => setRole(r)} className="sr-only" />
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", on ? "bg-accent text-white" : "bg-sunken text-ink-2")}>
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span>
                    <span className="block font-semibold">{roleName(r)}</span>
                    <span className="block text-sm text-ink-2">{ROLE_DESCRIPTIONS[r]}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="secondary">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={pending || !email}>
            {pending ? "Adding…" : "Add member"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
