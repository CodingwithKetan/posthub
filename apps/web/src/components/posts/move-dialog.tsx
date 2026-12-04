"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, Loader2, XCircle } from "lucide-react";
import { localParts, type PlatformId } from "@posthub/core";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Modal, ModalClose } from "@/components/ui/modal";
import { PlatformIcon } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";

export type MovePlan = {
  ok: boolean;
  blockers: string[];
  scheduledAt: string | null;
  items: Array<{ accountId: string; platform: PlatformId; displayName: string; runAt: string; warnings: string[]; errors: string[] }>;
};

export type MoveResult = { ok: true; plan: MovePlan } | { ok: false; message: string; plan: MovePlan | null };

/** Ask the server to move a post (or only check, with dryRun). Every move is re-checked there. */
export async function movePost(postId: string, when: { date: string; time: string; timezone: string }, dryRun = false): Promise<MoveResult> {
  const r = await api<{ plan: MovePlan; moved: boolean }>(`/api/posts/${postId}/reschedule`, { body: { ...when, dryRun } });
  if (r.ok) return r.data.plan.ok || !dryRun ? { ok: true, plan: r.data.plan } : { ok: false, message: "The post can’t move there.", plan: r.data.plan };
  const plan = (r.fields as unknown as { plan?: MovePlan } | undefined)?.plan ?? null;
  return { ok: false, message: r.message, plan };
}

/** What stops a move, and what to look out for: one list, worst first. */
export function PlanProblems({ plan }: { plan: MovePlan }) {
  const errors = [...plan.blockers.map((m) => ({ m, who: null as null | MovePlan["items"][number] })), ...plan.items.flatMap((i) => i.errors.map((m) => ({ m, who: i })))];
  const warnings = plan.items.flatMap((i) => i.warnings.map((m) => ({ m, who: i })));
  if (!errors.length && !warnings.length) return null;
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {errors.map((e, i) => (
        <li key={`e${i}`} className="flex gap-2">
          <XCircle className="mt-0.5 size-4 shrink-0 text-err" aria-label="Problem" />
          <span>
            {e.who && (
              <span className="mr-1 inline-flex items-center gap-1 font-semibold">
                <PlatformIcon platform={e.who.platform} className="size-3.5" />
                {e.who.displayName}:
              </span>
            )}
            {e.m}
          </span>
        </li>
      ))}
      {warnings.map((w, i) => (
        <li key={`w${i}`} className="flex gap-2 text-ink-2">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" aria-label="Note" />
          <span>
            <span className="mr-1 inline-flex items-center gap-1 font-semibold text-ink">
              <PlatformIcon platform={w.who.platform} className="size-3.5" />
              {w.who.displayName}:
            </span>
            {w.m}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * "Move…": pick a new date and time for the post's first account; the others keep their spacing.
 * The keyboard-friendly way to do what dragging on the calendar does.
 */
export function MoveDialog({
  postId,
  title,
  at,
  timezone,
  onMoved,
  trigger,
}: {
  postId: string;
  title: string;
  /** The current time of the first account that can move. */
  at: string;
  timezone: string;
  onMoved: () => void;
  trigger?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [check, setCheck] = useState<MoveResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const p = localParts(new Date(at), timezone);
    setDate(p.date);
    setTime(p.time);
    setCheck(null);
    setError(null);
  }, [open, at, timezone]);

  // Check the new time as it's picked, so problems show before pressing Move.
  useEffect(() => {
    if (!open || !date || !time) return;
    let stop = false;
    setChecking(true);
    const t = setTimeout(async () => {
      const r = await movePost(postId, { date, time, timezone }, true);
      if (stop) return;
      setCheck(r);
      setChecking(false);
    }, 300);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [open, date, time, postId, timezone]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await movePost(postId, { date, time, timezone });
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      if (r.plan) setCheck(r);
      return;
    }
    setOpen(false);
    onMoved();
  }

  const unchanged = (() => {
    const p = localParts(new Date(at), timezone);
    return p.date === date && p.time === time;
  })();

  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title="Move post"
      description={
        <>
          <b className="font-semibold text-ink">{title}</b> is planned for {formatDateTime(at, timezone)}. Pick a new time; accounts that go out after the first keep their spacing.
        </>
      }
      trigger={
        trigger ?? (
          <Button>
            <CalendarClock aria-hidden />
            Move…
          </Button>
        )
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">{(p) => <Input type="date" {...p} value={date} onChange={(e) => setDate(e.target.value)} required />}</Field>
          <Field label="Time" hint={timezone.replace(/_/g, " ")}>
            {(p) => <Input type="time" {...p} value={time} onChange={(e) => setTime(e.target.value)} required />}
          </Field>
        </div>
        <div aria-live="polite" className="min-h-6">
          {checking ? (
            <p className="flex items-center gap-2 text-sm text-ink-3">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Checking that time…
            </p>
          ) : check?.plan ? (
            check.plan.blockers.length + check.plan.items.reduce((n, i) => n + i.errors.length + i.warnings.length, 0) === 0 ? (
              unchanged ? null : (
                <p className="flex items-center gap-2 text-sm text-ok">
                  <CheckCircle2 className="size-4" aria-hidden />
                  That time works for {check.plan.items.length === 1 ? "its account" : check.plan.items.length === 2 ? "both accounts" : `all ${check.plan.items.length} accounts`}.
                </p>
              )
            ) : (
              <PlanProblems plan={check.plan} />
            )
          ) : check && !check.ok ? (
            <p className="text-sm text-err">{check.message}</p>
          ) : null}
        </div>
        {error && (
          <p role="alert" className="text-sm text-err">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={busy || checking || unchanged || (check !== null && !check.ok)}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Move
          </Button>
        </div>
      </form>
    </Modal>
  );
}
