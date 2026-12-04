import { redirect } from "next/navigation";
import { PLATFORMS } from "@posthub/core";
import { Logo } from "@/components/ui/logo";
import { PlatformTile } from "@/components/ui/platform";
import { getWorkspaceContext } from "@/server/session";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  if (await getWorkspaceContext()) redirect("/");
  return (
    <main className="flex min-h-dvh flex-col items-center px-5 py-12 sm:py-20">
      <Logo />
      <div className="mt-8 w-full max-w-[25rem] rounded-2xl border bg-surface p-8 shadow-card">{children}</div>
      <div className="mt-8 flex flex-col items-center gap-3">
        <div className="flex gap-2">
          {PLATFORMS.map((p) => (
            <PlatformTile key={p} platform={p} size="sm" />
          ))}
        </div>
        <p className="max-w-xs text-center text-sm text-ink-2">
          Write once and publish to Telegram, Facebook, Instagram, YouTube, WhatsApp and Medium.
        </p>
      </div>
    </main>
  );
}
