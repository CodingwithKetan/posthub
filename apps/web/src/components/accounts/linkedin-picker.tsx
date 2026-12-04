"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Loader2 } from "lucide-react";
import type { LinkedInTarget } from "@posthub/publishing";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, Notice } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

const key = (t: Pick<LinkedInTarget, "kind" | "externalId">) => `${t.kind}:${t.externalId}`;

/** The person's own profile, then the Company Pages they have a role on. */
export function LinkedInPicker({ pendingId, targets, pagesNote, connected, keptUntil }: { pendingId: string; targets: LinkedInTarget[]; pagesNote: string | null; connected: string[]; keptUntil: string }) {
  const router = useRouter();
  const person = targets.filter((t) => t.kind === "person");
  const pages = targets.filter((t) => t.kind === "organization");
  // Accounts already in the workspace start ticked: confirming renews their access.
  const [picked, setPicked] = useState<Set<string>>(() => new Set(targets.filter((t) => !t.problem && connected.includes(key(t))).map(key)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (t: LinkedInTarget, on: boolean) =>
    setPicked((s) => {
      const n = new Set(s);
      if (on) n.add(key(t));
      else n.delete(key(t));
      return n;
    });

  async function submit() {
    setBusy(true);
    setError(null);
    const picks = targets.filter((t) => picked.has(key(t))).map((t) => ({ kind: t.kind, externalId: t.externalId }));
    const res = await api<{ accounts: Array<{ id: string }> }>("/api/accounts/linkedin", { body: { pendingId, picks } });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.push(res.data.accounts.length === 1 ? `/accounts/${res.data.accounts[0]!.id}?connected=1` : "/accounts");
    router.refresh();
  }

  const row = (t: LinkedInTarget, first: boolean) => {
    const on = picked.has(key(t));
    const already = connected.includes(key(t));
    return (
      <label key={key(t)} className={cn("flex items-center gap-3 px-5 py-3.5", !first && "border-t", t.problem ? "cursor-not-allowed opacity-70" : "cursor-pointer hover:bg-sunken/50")}>
        <Checkbox checked={on} disabled={!!t.problem} onCheckedChange={(v) => toggle(t, v === true)} aria-label={t.name} />
        <Avatar name={t.name} src={t.avatarUrl} platform="linkedin" size="sm" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">
            {t.name}
            {t.handle && <span className="ml-1.5 font-normal text-ink-3">{t.handle}</span>}
          </span>
          <span className="block text-sm text-ink-2">{t.problem ?? (t.kind === "person" ? "Your profile" : `Company Page · you’re ${t.role?.startsWith("Super") ? "a Super admin" : t.role === "Content admin" ? "a Content admin" : (t.role ?? "an admin")}`)}</span>
        </span>
        {already && (
          <span className="shrink-0 rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-ink-2">
            <span className="sm:hidden">Added</span>
            <span className="hidden sm:inline">Already added · renews access</span>
          </span>
        )}
      </label>
    );
  };

  const count = picked.size;
  return (
    <div className="flex flex-col gap-4">
      {person.length > 0 && <Card className="overflow-hidden">{person.map((t, i) => row(t, i === 0))}</Card>}
      {pages.length > 0 ? (
        <Card className="overflow-hidden">
          <p className="flex items-center gap-2 border-b bg-sunken/40 px-5 py-2 text-xs font-bold tracking-wide text-ink-3 uppercase">
            <Building2 className="size-3.5" aria-hidden />
            Company Pages
          </p>
          {pages.map((t, i) => row(t, i === 0))}
        </Card>
      ) : (
        pagesNote && <Notice>{pagesNote}</Notice>
      )}
      {pages.length > 0 && pagesNote && <Notice tone="warn">{pagesNote}</Notice>}
      <p className="text-sm text-ink-2">
        Every account from this sign-in posts with it. LinkedIn sign-ins last 60 days; PostHub warns a week before, and signing in again renews all of them.
      </p>
      {error && <Notice tone="err">{error}</Notice>}
      <div className="sticky bottom-0 -mx-1 flex items-center justify-between gap-3 rounded-xl border bg-surface px-4 py-3 shadow-card">
        <span className="text-sm text-ink-2">
          {count ? `${count} selected` : "Nothing selected"} · this sign-in is kept until {keptUntil}
        </span>
        <Button variant="primary" disabled={!count || busy} onClick={submit}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          {count > 1 ? `Add ${count} accounts` : "Add account"}
        </Button>
      </div>
    </div>
  );
}
