import { siFacebook, siInstagram, siMedium, siTelegram, siWhatsapp, siYoutube } from "simple-icons";
import { PLATFORM_INFO, type PlatformId } from "@posthub/core";
import { cn } from "@/lib/utils";

/**
 * Official platform marks in each platform's brand colour (Simple Icons, CC0). Simple Icons no
 * longer carries LinkedIn's, so its "in" mark is drawn here.
 */
const LINKEDIN_PATH =
  "M20.45 20.45h-3.55v-5.57c0-1.33-.03-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12zM7.12 20.45H3.56V9h3.56v11.45zM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z";

const MARKS: Record<PlatformId, { path: string; color: string }> = {
  telegram: { path: siTelegram.path, color: "#26A5E4" },
  facebook: { path: siFacebook.path, color: "#0866FF" },
  instagram: { path: siInstagram.path, color: "#E4405F" },
  linkedin: { path: LINKEDIN_PATH, color: "#0A66C2" },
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
