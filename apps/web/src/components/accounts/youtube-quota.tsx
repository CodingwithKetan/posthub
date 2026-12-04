import { formatDateTime } from "@/lib/utils";

/**
 * The Google project's YouTube quota for today. It's one budget for the whole server (every
 * channel uploads through the same Google project), reset at midnight Pacific Time.
 */
export function YouTubeQuota({ units, uploads, dailyUnits, dailyUploads, resetsAt, timezone }: { units: number; uploads: number; dailyUnits: number; dailyUploads: number; resetsAt: string; timezone: string }) {
  const rows: Array<[string, number, number]> = [
    ["Uploads", uploads, dailyUploads],
    ["Other API units", units, dailyUnits],
  ];
  return (
    <section aria-labelledby="quota-heading" className="rounded-xl border bg-surface p-5 shadow-card">
      <h2 id="quota-heading" className="text-lg font-semibold">YouTube quota today</h2>
      <p className="mt-1 text-sm text-ink-2">Shared by every channel on this server. An upload with a thumbnail uses about 60 units; each caption file 400.</p>
      <dl className="mt-4 flex flex-col gap-3">
        {rows.map(([label, used, max]) => {
          const pct = Math.min(100, (used / max) * 100);
          return (
            <div key={label}>
              <div className="flex items-baseline justify-between text-sm">
                <dt className="font-medium">{label}</dt>
                <dd className="num text-ink-2">
                  {used.toLocaleString("en-US")} / {max.toLocaleString("en-US")}
                </dd>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sunken" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={used}>
                <div className={pct >= 90 ? "h-full rounded-full bg-err" : pct >= 70 ? "h-full rounded-full bg-warn" : "h-full rounded-full bg-accent"} style={{ width: `${Math.max(pct, used ? 2 : 0)}%` }} />
              </div>
            </div>
          );
        })}
      </dl>
      <p className="mt-3 text-sm text-ink-3">Resets {formatDateTime(resetsAt, timezone)} (midnight Pacific Time). Posts over the limit wait for the reset.</p>
    </section>
  );
}
