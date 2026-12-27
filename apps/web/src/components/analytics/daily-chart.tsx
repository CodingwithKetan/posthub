"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Table2, BarChart3 } from "lucide-react";
import { cn, compact, full, short } from "@/lib/utils";

export type DayRow = { day: string; posts: number; views: number | null; engagements: number | null; linkClicks: number };
export type DayMetric = "views" | "engagements" | "linkClicks";

const METRIC: Record<DayMetric, { label: string; noun: string }> = {
  views: { label: "Views", noun: "views" },
  engagements: { label: "Engagements", noun: "engagements" },
  linkClicks: { label: "Link clicks", noun: "link clicks" },
};

const H = 220;
const M = { top: 22, right: 8, bottom: 26, left: 44 };

const dayLabel = (d: string, withWeekday = false) =>
  new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", ...(withWeekday ? { weekday: "short" } : {}), timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));

/** A round top for the axis: 1, 2, 2.5 or 5 times a power of ten. */
function niceMax(v: number): number {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** A column with a 4px round top and a square foot on the baseline. */
function column(x: number, w: number, y: number, base: number): string {
  const h = base - y;
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`;
}

/**
 * Day-by-day columns for one metric at a time (they have different sizes, so never two axes).
 * Hover or arrow keys show a day's numbers; the table view lists every day without hovering.
 */
export function DailyChart({ days, metrics = ["views", "engagements", "linkClicks"], interactive = true, title }: { days: DayRow[]; metrics?: DayMetric[]; interactive?: boolean; title?: string }) {
  const [metric, setMetric] = useState<DayMetric>(metrics[0]!);
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(720);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const value = (d: DayRow) => (metric === "linkClicks" ? d.linkClicks : d[metric]) ?? 0;
  const values = days.map(value);
  const total = (m: DayMetric) => days.reduce((n, d) => n + ((m === "linkClicks" ? d.linkClicks : d[m]) ?? 0), 0);
  const max = niceMax(Math.max(0, ...values));
  const empty = values.every((v) => v === 0);

  const plotW = width - M.left - M.right;
  const plotH = H - M.top - M.bottom;
  const base = M.top + plotH;
  const slot = plotW / Math.max(1, days.length);
  const barW = Math.max(2, Math.min(24, slot * 0.62));
  const xOf = (i: number) => M.left + i * slot + (slot - barW) / 2;
  const yOf = (v: number) => M.top + plotH - (v / max) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  // As many date labels as fit (about 72 px each), always the first and the last.
  const every = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(plotW / 72))));
  const peak = values.indexOf(Math.max(...values));

  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const i = Math.floor((clientX - r.left - M.left) / slot);
    setHover(i >= 0 && i < days.length ? i : null);
  };
  const h = hover !== null ? days[hover] : null;

  return (
    <div>
      {(metrics.length > 1 || interactive) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {metrics.length > 1 ? (
            <div role="tablist" aria-label="Metric" className="flex flex-wrap gap-1">
              {metrics.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={metric === m}
                  aria-controls={`${id}-plot`}
                  onClick={() => setMetric(m)}
                  className={cn("rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-sunken", metric === m && "bg-accent-wash hover:bg-accent-wash")}
                >
                  <span className={cn("block text-xs font-semibold text-ink-2", metric === m && "text-accent")}>{METRIC[m].label}</span>
                  <span className="block text-lg font-bold tracking-[-0.01em]">{compact(total(m))}</span>
                </button>
              ))}
            </div>
          ) : (
            <span />
          )}
          {interactive && (
            <button type="button" onClick={() => setTable((t) => !t)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold text-ink-2 hover:bg-sunken hover:text-ink" aria-pressed={table}>
              {table ? <BarChart3 className="size-4" aria-hidden /> : <Table2 className="size-4" aria-hidden />}
              {table ? "Chart" : "Table"}
            </button>
          )}
        </div>
      )}
      {title && <p className="mb-2 text-sm font-semibold text-ink-2">{title}</p>}

      {table ? (
        <div className="max-h-80 overflow-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-sunken text-left text-xs font-semibold text-ink-2">
              <tr>
                <th className="px-3 py-2">Day</th>
                <th className="px-3 py-2 text-right">Posts</th>
                <th className="px-3 py-2 text-right">Views</th>
                <th className="px-3 py-2 text-right">Engagements</th>
                <th className="px-3 py-2 text-right">Link clicks</th>
              </tr>
            </thead>
            <tbody className="num">
              {days.map((d) => (
                <tr key={d.day} className="border-t">
                  <td className="px-3 py-1.5">{dayLabel(d.day, true)}</td>
                  <td className="px-3 py-1.5 text-right">{d.posts}</td>
                  <td className="px-3 py-1.5 text-right">{full(d.views)}</td>
                  <td className="px-3 py-1.5 text-right">{full(d.engagements)}</td>
                  <td className="px-3 py-1.5 text-right">{full(d.linkClicks)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={box}
          id={`${id}-plot`}
          className="relative select-none outline-none focus-visible:ring-4 focus-visible:ring-accent/15 rounded-lg"
          tabIndex={interactive ? 0 : -1}
          aria-label={`${METRIC[metric].label} by day: ${compact(total(metric))} in all.${interactive ? " Use the arrow keys to read each day." : ""}`}
          onPointerMove={interactive ? (e) => pick(e.clientX) : undefined}
          onPointerLeave={interactive ? () => setHover(null) : undefined}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (!interactive) return;
            if (e.key === "ArrowRight") setHover((i) => Math.min(days.length - 1, (i ?? -1) + 1));
            else if (e.key === "ArrowLeft") setHover((i) => Math.max(0, (i ?? days.length) - 1));
            else if (e.key === "Escape") setHover(null);
            else return;
            e.preventDefault();
          }}
        >
          <svg viewBox={`0 0 ${width} ${H}`} width={width} height={H} aria-hidden className="block h-auto max-w-full">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={M.left} x2={width - M.right} y1={yOf(t)} y2={yOf(t)} stroke="var(--ph-rule)" strokeWidth={1} shapeRendering="crispEdges" />
                <text x={M.left - 8} y={yOf(t)} dy="0.32em" textAnchor="end" className="num fill-ink-3 text-[11px]">
                  {max >= 10_000 ? short(t) : full(t)}
                </text>
              </g>
            ))}
            {days.map((d, i) =>
              (i % every === 0 && days.length - 1 - i >= every * 0.75) || i === days.length - 1 ? (
                <text key={d.day} x={M.left + i * slot + slot / 2} y={H - 6} textAnchor={i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"} className="fill-ink-3 text-[11px]">
                  {dayLabel(d.day)}
                </text>
              ) : null,
            )}
            {h && <rect x={M.left + hover! * slot} y={M.top} width={slot} height={plotH} fill="var(--ph-sunken)" />}
            {values.map((v, i) => (
              <path key={days[i]!.day} d={column(xOf(i), barW, yOf(v), base)} fill="var(--ph-accent)" opacity={hover === null || hover === i ? 1 : 0.45} />
            ))}
            {!empty && values[peak]! > 0 && hover === null && (
              <text x={xOf(peak) + barW / 2} y={yOf(values[peak]!) - 7} textAnchor={peak === 0 ? "start" : peak === days.length - 1 ? "end" : "middle"} className="num fill-ink-2 text-[11px] font-semibold">
                {compact(values[peak])}
              </text>
            )}
          </svg>
          {empty && <p className="absolute inset-x-0 top-[38%] text-center text-sm text-ink-2">No {METRIC[metric].noun} in this period yet.</p>}
          {h && (
            <div
              className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-lg border bg-surface px-3 py-2 text-sm shadow-pop"
              style={{ left: Math.min(Math.max(0, M.left + hover! * slot + slot / 2 - 72), width - 150) }}
              role="status"
            >
              <p className="text-xs text-ink-2">{dayLabel(h.day, true)}</p>
              <p className="mt-0.5 flex items-center gap-2">
                <span className="h-0.5 w-3 rounded-full bg-accent" aria-hidden />
                <b className="num text-base font-bold">{full(value(h))}</b>
                <span className="text-ink-2">{METRIC[metric].noun}</span>
              </p>
              <p className="mt-0.5 text-xs text-ink-2">{h.posts === 1 ? "1 post" : `${h.posts} posts`} that day</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
