"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PenSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

export function NewDraftButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button
        variant="primary"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          const res = await api<{ draft: { id: string } }>("/api/drafts", { body: {} });
          if (res.ok) router.push(`/compose/${res.data.draft.id}`);
          else {
            setError(res.message);
            setPending(false);
          }
        }}
      >
        <PenSquare aria-hidden />
        {pending ? "Opening…" : "New post"}
      </Button>
      {error && <span className="text-sm text-err">{error}</span>}
    </span>
  );
}
