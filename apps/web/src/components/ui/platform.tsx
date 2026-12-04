import { siFacebook, siInstagram, siMedium, siTelegram, siWhatsapp, siYoutube } from "simple-icons";
import { PLATFORM_INFO, type PlatformId } from "@posthub/core";
import { cn } from "@/lib/utils";

/** Official platform marks (Simple Icons, CC0) in each platform's brand colour. */
const MARKS: Record<PlatformId, { path: string; color: string }> = {
  telegram: { path: siTelegram.path, color: "#26A5E4" },
  facebook: { path: siFacebook.path, color: "#0866FF" },
  instagram: { path: siInstagram.path, color: "#E4405F" },
  youtube: { path: siYoutube.path, color: "#FF0000" },
  whatsapp: { path: siWhatsapp.path, color: "#25D366" },
  medium: { path: siMedium.path, color: "#000000" },
};

export const platformColor = (p: PlatformId) => MARKS[p].color;

/** The bare logo in brand colour. */
export function PlatformIcon({ platform, className, title }: { platform: PlatformId; className?: string; title?: string }) {
  const m = MARKS[platform];
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4 shrink-0", className)} fill={m.color} role={title ? "img" : undefined} aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <path d={m.path} />
    </svg>
  );
}

/** Logo on a soft tile, for section headers and the connect grid. */
export function PlatformTile({ platform, size = "md" }: { platform: PlatformId; size?: "sm" | "md" | "lg" }) {
  const m = MARKS[platform];
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-lg",
        size === "sm" && "size-7",
        size === "md" && "size-9",
        size === "lg" && "size-12 rounded-xl",
      )}
      style={{ backgroundColor: `${m.color}14` }}
    >
      <PlatformIcon platform={platform} className={size === "lg" ? "size-6" : size === "md" ? "size-[18px]" : "size-3.5"} title={PLATFORM_INFO[platform].name} />
    </span>
  );
}
