"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarClock, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { localParts, zonedTimeToUtc, type PostStatus } from "@posthub/core";
import type { CalendarItem } from "@posthub/db";
import { MoveDialog, PlanProblems, movePost, type MovePlan } from "@/components/posts/move-dialog";
import { postStatusLabel } from "@/components/posts/status";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export type CalendarView = "month" | "week";

// ---------- plain-date helpers (YYYY-MM-DD, no time zone involved) ----------

const toUtc = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: string, n: number) => fmt(new Date(toUtc(d).getTime() + n * 86_400_000));
const weekStart = (d: string) => addDays(d, -((toUtc(d).getUTCDay() + 6) % 7)); // Monday
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const addMonths = (d: string, n: number) => {
  const x = toUtc(monthStart(d));
  x.setUTCMonth(x.getUTCMonth() + n);
  return fmt(x);
};
const dayNum = (d: string) => Number(d.slice(8, 10));
const label = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...o, timeZone: "UTC" }).format(toUtc(d));
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => (h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`);
const clock = (t: string) => {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "a" : "p"}`;
};

/** The days the view shows. */
function daysOf(view: CalendarView, anchor: string): string[] {
  if (view === "week") return Array.from({ length: 7 }, (_, i) => addDays(weekStart(anchor), i));
  const first = weekStart(monthStart(anchor));
  const lastOfMonth = addDays(addMonths(anchor, 1), -1);
  const out: string[] = [];
  for (let d = first; d <= lastOfMonth || out.length % 7 !== 0; d = addDays(d, 1)) out.push(d);
  return out;
}

const TONE: Record<PostStatus, { chip: string; bar: string }> = {
  scheduled: { chip: "bg-accent-wash/70 hover:bg-accent-wash", bar: "bg-accent" },
  publishing: { chip: "bg-accent-wash/70 hover:bg-accent-wash", bar: "bg-accent" },
  pending_approval: { chip: "bg-warn-wash/80 hover:bg-warn-wash", bar: "bg-warn" },
  published: { chip: "bg-ok-wash/70 hover:bg-ok-wash", bar: "bg-ok" },
  partially_published: { chip: "bg-warn-wash/80 hover:bg-warn-wash", bar: "bg-warn" },
  needs_verification: { chip: "bg-warn-wash/80 hover:bg-warn-wash", bar: "bg-warn" },
  failed: { chip: "bg-err-wash/80 hover:bg-err-wash", bar: "bg-err" },
  canceled: { chip: "bg-sunken", bar: "bg-rule-strong" },
};

type Placed = CalendarItem & { date: string; time: string };

/**
 * The publishing calendar: month and week, in the workspace's time zone. Posts that haven't
 * started can be dragged to another day (month) or hour (week); the server checks the new time
 * like a new schedule and moves the whole post. "Move…" on each post does the same by keyboard.
 */
export function Calendar({ timezone, today, initialView, initialDate, canMove }: { timezone: string; today: string; initialView: CalendarView; initialDate: string; canMove: boolean }) {
  const [view, setView] = useState<CalendarView>(initialView);
  const [anchor, setAnchor] = useState(initialDate);
  const [items, setItems] = useState<CalendarItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<Placed | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ title: string; message: string; plan: MovePlan | null } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const scroller = useRef<HTMLDivElement>(null);

  const days = useMemo(() => daysOf(view, anchor), [view, anchor]);
  const range = useMemo(() => ({ from: zonedTimeToUtc(days[0]!, "00:00", timezone), to: zonedTimeToUtc(addDays(days[days.length - 1]!, 1), "00:00", timezone) }), [days, timezone]);

  const load = useCallback(async () => {
    const r = await api<{ items: CalendarItem[] }>(`/api/calendar?from=${range.from.toISOString()}&to=${range.to.toISOString()}`);
    if (r.ok) {
      setItems(r.data.items);
      setLoadError(null);
    } else setLoadError(r.message);
  }, [range]);

  useEffect(() => {
    setItems(null);
    void load();
  }, [load]);

  // Keep the URL in step, so reload and sharing land on the same view.
  useEffect(() => {
    const u = new URL(window.location.href);
    u.searchParams.set("view", view);
    u.searchParams.set("date", anchor);
    window.history.replaceState(null, "", u);
  }, [view, anchor]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Week view opens at the morning (or the first post of the week, if earlier).
  useEffect(() => {
    if (view !== "week" || !scroller.current || !items) return;
    const first = items.map((i) => Number(localParts(new Date(i.at), timezone).time.slice(0, 2))).sort((a, b) => a - b)[0];
    scroller.current.scrollTop = Math.max(0, Math.min(first ?? 8, 8) - 0.5) * 56;
  }, [view, items, timezone, anchor]);

  const placed = useMemo<Placed[]>(() => (items ?? []).map((i) => ({ ...i, ...localParts(new Date(i.at), timezone) })), [items, timezone]);
  const byDay = useMemo(() => {
    const m = new Map<string, Placed[]>();
    for (const p of placed) m.set(p.date, [...(m.get(p.date) ?? []), p]);
    return m;
  }, [placed]);

  const isPast = (date: string, time = "23:59") => zonedTimeToUtc(date, time, timezone).getTime() <= now;

  async function drop(date: string, time: string) {
    const item = dragging;
    setDragging(null);
    setOver(null);
    if (!item || (item.date === date && item.time === time)) return;
    if (isPast(date, time)) {
      setProblem({ title: item.title, message: "That time has already passed. Pick a later time.", plan: null });
      return;
    }
    // Show it in its new place at once; put it back if the server says no.
    const before = items;
    const at = zonedTimeToUtc(date, time, timezone).toISOString();
    setItems((xs) => (xs ?? []).map((x) => (x.postId === item.postId ? { ...x, at } : x)));
    setPending(item.postId);
    setProblem(null);
    const r = await movePost(item.postId, { date, time, timezone });
    setPending(null);
    if (!r.ok) {
      setItems(before);
      setProblem({ title: item.title, message: r.message, plan: r.plan });
      return;
    }
    void load();
  }

  const dropProps = (key: string, date: string, time: (it: Placed) => string, past: boolean) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragging || past) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (over !== key) setOver(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && over === key) setOver(null);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      if (dragging) void drop(date, time(dragging));
    },
  });

  const title =
    view === "month"
      ? label(anchor, { month: "long", year: "numeric" })
      : (() => {
          const a = days[0]!;
          const b = days[6]!;
          return a.slice(0, 7) === b.slice(0, 7) ? `${dayNum(a)} – ${label(b, { day: "numeric", month: "short", year: "numeric" })}` : `${label(a, { day: "numeric", month: "short" })} – ${label(b, { day: "numeric", month: "short", year: "numeric" })}`;
        })();

  const step = (n: number) => setAnchor((a) => (view === "month" ? addMonths(a, n) : addDays(a, 7 * n)));

  const moveButton = (p: Placed, className?: string) => (
    <MoveDialog
      postId={p.postId}
      title={p.title}
      at={p.at}
      timezone={timezone}
      onMoved={() => void load()}
      trigger={
        <button type="button" aria-label={`Move ${p.title}`} title="Move…" className={cn("grid size-6 place-items-center rounded-md text-ink-2 hover:bg-surface hover:text-ink", className)}>
          <CalendarClock className="size-3.5" aria-hidden />
        </button>
      }
    />
  );

  /** A post on the grid: time and platforms on top, the title below, a colour bar for its status. */
  const chip = (p: Placed) => {
    const movable = canMove && p.movable;
    const tone = TONE[p.status];
    return (
      <div
        key={p.postId}
        draggable={movable}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", p.postId);
          setDragging(p);
        }}
        onDragEnd={() => {
          setDragging(null);
          setOver(null);
        }}
        className={cn(
          "group/chip relative min-w-0 rounded-md py-1 pr-1.5 pl-3 text-xs transition-colors",
          tone.chip,
          movable && "cursor-grab active:cursor-grabbing",
          dragging?.postId === p.postId && "opacity-40",
          pending === p.postId && "animate-pulse",
        )}
        title={`${p.title} · ${postStatusLabel(p.status)}${movable ? " · drag to move" : ""}`}
      >
        <span className={cn("absolute inset-y-1 left-1 w-[3px] rounded-full", tone.bar)} aria-hidden />
        <span className="flex items-center gap-1">
          <span className="num font-semibold text-ink-2">{clock(p.time)}</span>
          <span className="flex items-center gap-0.5">
            {p.platforms.map((pl) => (
              <PlatformIcon key={pl} platform={pl} className="size-3" />
            ))}
          </span>
        </span>
        <Link href={`/posts/${p.postId}`} className="block truncate font-medium text-ink after:absolute after:inset-0 focus-visible:outline-none" draggable={false}>
          {p.title}
          <span className="sr-only">, {postStatusLabel(p.status)}</span>
        </Link>
        {movable && (
          <span className="absolute top-0.5 right-0.5 z-10 hidden rounded-md bg-surface/90 shadow-xs group-focus-within/chip:block group-hover/chip:block">{moveButton(p)}</span>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" aria-label={view === "month" ? "Previous month" : "Previous week"} onClick={() => step(-1)}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button variant="ghost" size="sm" aria-label={view === "month" ? "Next month" : "Next week"} onClick={() => step(1)}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
        <h2 className="text-lg font-bold tracking-[-0.01em]" aria-live="polite">
          {title}
        </h2>
        {items === null && !loadError && <Loader2 className="size-4 animate-spin text-ink-3" aria-label="Loading" />}
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" onClick={() => setAnchor(today)}>
            Today
          </Button>
          <div className="flex rounded-lg bg-sunken p-0.5" role="group" aria-label="View">
            {(["month", "week"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={cn("h-8 rounded-md px-3 text-sm font-semibold capitalize", view === v ? "bg-surface text-ink shadow-card" : "text-ink-2 hover:text-ink")}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loadError && <Notice tone="err">{loadError}</Notice>}
      {problem && (
        <Notice
          tone="err"
          title={`“${problem.title}” didn’t move`}
          action={
            <Button variant="ghost" size="sm" onClick={() => setProblem(null)}>
              Dismiss
            </Button>
          }
        >
          {problem.plan ? <PlanProblems plan={problem.plan} /> : problem.message}
        </Notice>
      )}

      {/* Phones: the same days as a list (dragging needs a pointer; "Move" works everywhere). */}
      <div className="flex flex-col gap-3 md:hidden">
        {days
          .filter((d) => (byDay.get(d)?.length ?? 0) > 0 && (view === "week" || d.slice(0, 7) === anchor.slice(0, 7)))
          .map((d) => (
            <section key={d} className="rounded-xl border bg-surface shadow-card">
              <h3 className={cn("border-b px-4 py-2 text-xs font-bold tracking-wide uppercase", d === today ? "text-accent" : "text-ink-3")}>
                {d === today ? "Today · " : ""}
                {label(d, { weekday: "long", day: "numeric", month: "short" })}
              </h3>
              <ul className="divide-y">
                {(byDay.get(d) ?? []).map((p) => (
                  <li key={p.postId} className="relative flex items-center gap-3 px-4 py-2.5">
                    <span className={cn("h-8 w-[3px] shrink-0 rounded-full", TONE[p.status].bar)} aria-hidden />
                    <span className="num w-12 shrink-0 text-sm text-ink-2">{clock(p.time)}</span>
                    <Link href={`/posts/${p.postId}`} className="min-w-0 flex-1 after:absolute after:inset-0">
                      <span className="block truncate font-medium">{p.title}</span>
                      <span className="block text-xs text-ink-3">{postStatusLabel(p.status)}</span>
                    </Link>
                    {canMove && p.movable && <span className="relative z-10">{moveButton(p, "size-9")}</span>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
      </div>

      <div className="hidden overflow-x-auto rounded-xl border bg-surface shadow-card md:block">
        <div className="min-w-[760px]">
          {view === "month" ? (
            <>
              <div className="grid grid-cols-7 border-b bg-sunken/50">
                {WEEKDAYS.map((d) => (
                  <div key={d} className="px-3 py-2 text-xs font-semibold text-ink-3">
                    {d}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7">
                {days.map((d, i) => {
                  const list = byDay.get(d) ?? [];
                  const inMonth = d.slice(0, 7) === anchor.slice(0, 7);
                  const past = isPast(d);
                  const key = `m:${d}`;
                  return (
                    <div
                      key={d}
                      {...dropProps(key, d, (it) => it.time, past)}
                      className={cn(
                        "flex min-h-32 flex-col gap-1 border-b p-1.5 transition-colors",
                        i % 7 !== 6 && "border-r",
                        i >= days.length - 7 && "border-b-0",
                        !inMonth && "bg-sunken/40",
                        past && "bg-sunken/60",
                        over === key && "bg-accent-wash ring-2 ring-accent ring-inset",
                      )}
                    >
                      <span
                        className={cn(
                          "num grid size-6 place-items-center self-start rounded-full text-xs font-semibold",
                          d === today ? "bg-accent text-accent-ink" : inMonth ? "text-ink" : "text-ink-3",
                        )}
                        aria-label={label(d, { weekday: "long", day: "numeric", month: "long" })}
                      >
                        {dayNum(d)}
                      </span>
                      {list.slice(0, 3).map((p) => chip(p))}
                      {list.length > 3 && (
                        <button
                          type="button"
                          onClick={() => {
                            setAnchor(d);
                            setView("week");
                          }}
                          className="self-start rounded px-1.5 text-xs font-semibold text-ink-2 hover:bg-sunken hover:text-ink"
                        >
                          +{list.length - 3} more
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-[4rem_repeat(7,minmax(0,1fr))] border-b bg-sunken/50">
                <div />
                {days.map((d) => (
                  <div key={d} className="flex items-baseline gap-1.5 px-2 py-2">
                    <span className="text-xs font-semibold text-ink-3">{label(d, { weekday: "short" })}</span>
                    <span className={cn("num grid size-6 place-items-center rounded-full text-sm font-bold", d === today ? "bg-accent text-accent-ink" : "text-ink")}>{dayNum(d)}</span>
                  </div>
                ))}
              </div>
              <div ref={scroller} className="max-h-[min(70dvh,44rem)] overflow-y-auto">
                {HOURS.map((h) => (
                  <div key={h} className="grid min-h-14 grid-cols-[4rem_repeat(7,minmax(0,1fr))] border-b last:border-b-0">
                    <div className="-mt-2 pr-2 text-right text-[11px] text-ink-3">{h === 0 ? "" : hourLabel(h)}</div>
                    {days.map((d) => {
                      const hh = String(h).padStart(2, "0");
                      const list = (byDay.get(d) ?? []).filter((p) => p.time.startsWith(hh));
                      const past = isPast(d, `${hh}:59`);
                      const key = `w:${d}:${hh}`;
                      return (
                        <div
                          key={d}
                          {...dropProps(key, d, (it) => `${hh}:${it.time.slice(3, 5)}`, past)}
                          className={cn("flex min-w-0 flex-col gap-1 border-l p-1 transition-colors", past && "bg-sunken/50", over === key && "bg-accent-wash ring-2 ring-accent ring-inset")}
                        >
                          {list.map((p) => chip(p))}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-ink-2">
        {(
          [
            ["scheduled", "Scheduled"],
            ["pending_approval", "Waiting for approval"],
            ["published", "Published"],
            ["failed", "Failed"],
          ] as const
        ).map(([s, l]) => (
          <span key={s} className="flex items-center gap-1.5">
            <span className={cn("size-2.5 rounded-sm", TONE[s].bar)} aria-hidden />
            {l}
          </span>
        ))}
        <span className="ml-auto">
          Times in {timezone.replace(/_/g, " ")}.<span className="hidden md:inline">{canMove ? " Drag a scheduled post to move it, or use the calendar button on it." : ""}</span>
        </span>
        {items && items.length === 0 && <span className="w-full text-ink-3">Nothing {view === "month" ? "this month" : "this week"}. Schedule a post from a draft and it shows up here.</span>}
      </div>
    </div>
  );
}
