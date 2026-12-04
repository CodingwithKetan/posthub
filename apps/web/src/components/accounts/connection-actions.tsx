"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import type { PlatformId } from "@posthub/core";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { ConnectDialog } from "./connect-dialog";

type Health = { ok: true } | { ok: false; reason: string } | { ok: null; reason: string };

/** "Check now" (is the token still good, can it still post?) and "Reconnect". */
export function ConnectionActions({ accountId, platform, chat, canCheck }: { accountId: string; platform: PlatformId; chat: string; canCheck: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    setBusy(true);
    setError(null);
    setResult(null);
    const res = await api<{ result: Health }>(`/api/accounts/${accountId}/verify`, { method: "POST" });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    setResult(res.data.result);
    router.refresh();
  }

  return (
    <div className="mt-4 flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-wrap gap-2">
        {canCheck && (
          <Button size="sm" onClick={check} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <ShieldCheck aria-hidden />}
            {busy ? "Checking…" : "Check now"}
          </Button>
        )}
        {(

          <ConnectDialog highlight={platform} reconnectChat={platform === "telegram" ? chat : undefined}>
            <Button size="sm">
              <RefreshCw aria-hidden />
              Reconnect
            </Button>
          </ConnectDialog>
        )}
      </div>
      {result?.ok === true && (
        <Notice tone="ok">
          {platform === "telegram"
            ? "Connected, and the bot can post."
            : platform === "whatsapp"
              ? "Connected. The number can send, and its templates were read again."
              : platform === "medium"
                ? "Connected."
                : "Connected, with the permissions PostHub needs to post."}
        </Notice>
      )}
      {result?.ok === false && <Notice tone="err">{result.reason}</Notice>}
      {result?.ok === null && <Notice tone="warn">Couldn’t check right now. {result.reason}</Notice>}
      {error && <Notice tone="err">{error}</Notice>}
    </div>
  );
}
