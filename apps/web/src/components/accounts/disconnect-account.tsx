"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

/** Two-step: the first click explains the consequence, the second does it. */
export function DisconnectAccount({ accountId, name }: { accountId: string; name: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    setPending(true);
    const res = await api(`/api/accounts/${accountId}`, { method: "DELETE" });
    setPending(false);
    if (!res.ok) return setError(res.message);
    router.push("/accounts");
    router.refresh();
  }

  return (
    <section id="disconnect" aria-labelledby="disconnect-heading" className="scroll-mt-6 rounded-xl border border-err/20 bg-surface p-5 shadow-card">
      <h2 id="disconnect-heading" className="font-semibold">Disconnect</h2>
      {confirming ? (
        <>
          <p className="mt-1 text-sm text-ink-2">
            Disconnect <span className="font-medium text-ink">{name}</span>? Its stored credentials are deleted, it leaves
            every group, and anything scheduled for it won’t be published. Posts already published stay on the platform.
          </p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="danger-solid" onClick={disconnect} disabled={pending}>
              {pending ? "Disconnecting…" : "Disconnect account"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Keep it
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-2">Removes this account from PostHub. You can connect it again later.</p>
          <Button size="sm" variant="danger" className="mt-3" onClick={() => setConfirming(true)}>
            Disconnect…
          </Button>
        </>
      )}
      {error && <p className="mt-2 text-sm text-err">{error}</p>}
    </section>
  );
}
