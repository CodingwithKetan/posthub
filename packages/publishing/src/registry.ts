import { PLATFORM_INFO, type PlatformId } from "@posthub/core";
import type { PlatformAdapter } from "./adapter";
import { facebookAdapter } from "./facebook/adapter";
import { instagramAdapter } from "./instagram/adapter";
import { telegramAdapter } from "./telegram/adapter";
import { youtubeAdapter } from "./youtube/adapter";
import { whatsappAdapter } from "./whatsapp/adapter";
import { mediumAdapter } from "./medium/adapter";
import { linkedinAdapter } from "./linkedin/adapter";

/**
 * Platforms that can publish. Adding one is a new folder plus one line here; the planner,
 * processor, worker and web routes find it through this map.
 */
const ADAPTERS: Partial<Record<PlatformId, PlatformAdapter<any, any>>> = {
  telegram: telegramAdapter,
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  linkedin: linkedinAdapter,
  youtube: youtubeAdapter,
  whatsapp: whatsappAdapter,
  medium: mediumAdapter,
};

export function getAdapter(platform: PlatformId): PlatformAdapter<unknown, Record<string, unknown>> | null {
  return (ADAPTERS[platform] as PlatformAdapter<unknown, Record<string, unknown>> | undefined) ?? null;
}

export const canPublishTo = (platform: PlatformId) => platform in ADAPTERS;

/** Why a platform can't be published to yet, in words for the UI. */
export const notYetMessage = (platform: PlatformId) => `Publishing to ${PLATFORM_INFO[platform].name} arrives in phase ${PLATFORM_INFO[platform].availableInPhase}.`;
