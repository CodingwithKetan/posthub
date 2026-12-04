import { siAnthropic, siGooglegemini } from "simple-icons";
import { Server, Sparkles } from "lucide-react";
import type { AiProviderId } from "@posthub/core";
import { cn } from "@/lib/utils";

/** Provider logo on a soft tile. OpenAI has no freely licensed mark, so it gets a neutral glyph. */
export function ProviderTile({ provider, size = "md" }: { provider: AiProviderId; size?: "sm" | "md" }) {
  const box = cn("grid shrink-0 place-items-center rounded-lg", size === "sm" ? "size-7" : "size-9");
  const glyph = size === "sm" ? "size-3.5" : "size-[18px]";
  if (provider === "anthropic" || provider === "gemini") {
    const icon = provider === "anthropic" ? siAnthropic : siGooglegemini;
    const color = provider === "anthropic" ? "#D97757" : "#8E75B2";
    return (
      <span className={box} style={{ backgroundColor: `${color}1f` }} aria-hidden>
        <svg viewBox="0 0 24 24" className={glyph} fill={color}>
          <path d={icon.path} />
        </svg>
      </span>
    );
  }
  if (provider === "openai") {
    return (
      <span className={cn(box, "bg-ink text-white")} aria-hidden>
        <Sparkles className={glyph} />
      </span>
    );
  }
  return (
    <span className={cn(box, "bg-sunken text-ink-2")} aria-hidden>
      <Server className={glyph} />
    </span>
  );
}
