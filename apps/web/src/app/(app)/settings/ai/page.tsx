import { existsSync } from "node:fs";
import type { Metadata } from "next";
import { AI_TASKS, AI_TASK_INFO, can } from "@posthub/core";
import { getAiSettings, listAiConnections, usageSummary } from "@posthub/db";
import { AiConnections } from "@/components/settings/ai-connections";
import { AiDefaultsForm } from "@/components/settings/ai-defaults";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { Card, Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "AI settings" };

const usd = (n: number | null) => (n === null ? "—" : n === 0 ? "$0" : n < 0.01 ? "< $0.01" : `$${n.toFixed(2)}`);
const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}k` : String(n));

export default async function AiSettingsPage() {
  const ctx = await requireContext();
  const canEdit = can(ctx.role, "settings:ai");
  const [connections, settings, usage] = await Promise.all([
    listAiConnections(ctx.workspace.id),
    getAiSettings(ctx.workspace.id),
    canEdit ? usageSummary(ctx.workspace.id, 30) : Promise.resolve(null),
  ]);
  const usedBy: Record<string, string[]> = {};
  for (const t of AI_TASKS) {
    const c = settings.tasks[t];
    if (c) (usedBy[c.connectionId] ??= []).push(AI_TASK_INFO[t].name.toLowerCase());
  }
  // In Docker, "localhost" is the container itself; the host machine is host.docker.internal.
  const localHost = existsSync("/.dockerenv") ? "host.docker.internal" : "localhost";
  const total = usage?.rows.reduce<{ calls: number; cost: number | null }>(
    (a, r) => ({ calls: a.calls + r.calls, cost: a.cost === null || r.costUsd === null ? null : a.cost + r.costUsd }),
    { calls: 0, cost: 0 },
  );

  return (
    <Page>
      <PageHeader title="Settings" description="The AI that drafts your posts. Everything it writes is a draft that a person reviews." />
      <SettingsTabs role={ctx.role} />
      {!canEdit && <Notice className="mb-4">Only owners can change AI settings.</Notice>}

      <div className="flex flex-col gap-8">
        <section aria-labelledby="conn-h">
          <div className="mb-3">
            <h2 id="conn-h" className="text-lg font-bold">Connections</h2>
            <p className="text-sm text-ink-2">Providers and the models you&apos;ve enabled on each.</p>
          </div>
          <AiConnections connections={connections} usedBy={usedBy} canEdit={canEdit} localHost={localHost} />
        </section>

        {connections.length > 0 && <AiDefaultsForm connections={connections} settings={settings} disabled={!canEdit} />}

        {usage && (
          <section aria-labelledby="usage-h">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 id="usage-h" className="text-lg font-bold">Usage, last 30 days</h2>
                <p className="text-sm text-ink-2">Every call to a provider, including repairs and retries. Costs use the prices on each connection.</p>
              </div>
              {total && total.calls > 0 && (
                <p className="text-sm text-ink-2">
                  <span className="num text-lg font-bold text-ink">{usd(total.cost)}</span> across <span className="num">{total.calls.toLocaleString("en-IN")}</span> calls
                </p>
              )}
            </div>
            <Card className="overflow-x-auto">
              {usage.rows.length === 0 ? (
                <p className="px-6 py-8 text-center text-sm text-ink-2">No AI calls yet. Usage appears here after the first generation.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-ink-2">
                      <th className="px-5 py-3 font-semibold">Model</th>
                      <th className="px-3 py-3 text-right font-semibold">Calls</th>
                      <th className="px-3 py-3 text-right font-semibold">Failed</th>
                      <th className="px-3 py-3 text-right font-semibold">Tokens in</th>
                      <th className="px-3 py-3 text-right font-semibold">Tokens out</th>
                      <th className="px-5 py-3 text-right font-semibold">Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {usage.rows.map((r) => (
                      <tr key={`${r.provider}:${r.model}`}>
                        <td className="px-5 py-3 font-mono text-xs font-medium">{r.model}</td>
                        <td className="num px-3 py-3 text-right">{r.calls.toLocaleString("en-IN")}</td>
                        <td className={r.failed ? "num px-3 py-3 text-right text-err" : "num px-3 py-3 text-right text-ink-3"}>{r.failed}</td>
                        <td className="num px-3 py-3 text-right">{tokens(r.inputTokens)}</td>
                        <td className="num px-3 py-3 text-right">{tokens(r.outputTokens)}</td>
                        <td className="num px-5 py-3 text-right font-semibold">{usd(r.costUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            {usage.rows.some((r) => r.costUsd === null) && <p className="mt-2 text-sm text-ink-3">“—” means a model has no price set. Add one on its connection.</p>}
          </section>
        )}
      </div>
    </Page>
  );
}
