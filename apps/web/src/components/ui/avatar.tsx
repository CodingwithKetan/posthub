"use client";

import { useState } from "react";
import type { PlatformId } from "@posthub/core";
import { cn } from "@/lib/utils";
import { PlatformIcon } from "./platform";

const PALETTE = ["#2b59ff", "#7a5af8", "#ee46bc", "#f04438", "#f79009", "#17b26a", "#06aed4", "#6172f3"];

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase();
}

const SIZES = { sm: "size-8 text-xs", md: "size-10 text-sm", lg: "size-14 text-lg" } as const;
const BADGE = { sm: "size-4 -right-0.5 -bottom-0.5", md: "size-[18px] -right-1 -bottom-1", lg: "size-6 -right-1 -bottom-1" } as const;

/**
 * Account avatar: profile picture when we have one, otherwise initials on a stable colour.
 * With `platform`, a small logo badge sits on the corner (the convention people know from
 * Buffer and Later), so the account's network is visible at a glance.
 */
export function Avatar({
  name,
  src,
  platform,
  size = "md",
  className,
}: {
  name: string;
  src?: string | null;
  platform?: PlatformId;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  // Platform picture links expire or can be blocked; fall back to initials when one doesn't load.
  // The ref catches an image that failed before React attached its error handler.
  const [broken, setBroken] = useState(false);
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      {src && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          className={cn("rounded-full object-cover", SIZES[size])}
          onError={() => setBroken(true)}
          ref={(img) => {
            if (img?.complete && img.naturalWidth === 0) setBroken(true);
          }}
        />
      ) : (
        <span
          aria-hidden
          className={cn("grid place-items-center rounded-full font-semibold text-white", SIZES[size])}
          style={{ backgroundColor: PALETTE[hash(name) % PALETTE.length] }}
        >
          {initials(name)}
        </span>
      )}
      {platform && (
        <span className={cn("absolute grid place-items-center rounded-full bg-white ring-2 ring-white", BADGE[size])}>
          <PlatformIcon platform={platform} className="size-full" />
        </span>
      )}
    </span>
  );
}
