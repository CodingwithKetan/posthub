import type { RenderedPost } from "@posthub/core";
import { PublishError, type AdapterContext, type PublishAsset } from "./adapter";

export type ReadyItem = {
  index: number;
  mediaId: string;
  type: "image" | "video";
  assetId: string;
  variant: string;
  storageKey: string;
  mimeType: string;
  width: number;
  height: number;
  durationSec?: number;
  altText: string;
  decorative: boolean;
  /** How the alt text reaches the platform (from renderPost). */
  alt: RenderedPost["media"][number]["alt"];
  fileName: string;
};

/**
 * The rendered post's media, each resolved to its ready platform copy. Missing or failed media
 * is a permanent error; copies still being made mean "wait" (not an attempt) and are named, so
 * the processor can ask for them.
 */
export function readyMedia(post: RenderedPost, assets: Record<string, PublishAsset | undefined>, platformName: string): ReadyItem[] {
  const items: ReadyItem[] = [];
  const waiting: Array<{ assetId: string; variant: string }> = [];
  post.media.forEach((m, i) => {
    const n = `${m.type === "video" ? "Video" : "Image"} ${i + 1}`;
    if (m.type === "document" || !m.target || !m.variant) throw new PublishError("permanent", "media_unsupported", `${n} can’t be posted to ${platformName}.`);
    const asset = assets[m.assetId];
    if (!asset) throw new PublishError("permanent", "media_missing", `${n} was deleted from the media library.`);
    if (asset.status === "failed") throw new PublishError("permanent", "media_failed", `${n} couldn’t be processed, so it can’t be posted.`);
    const v = asset.variants.find((x) => x.key === m.variant);
    if (v?.status === "failed") throw new PublishError("permanent", "media_failed", `The ${platformName} copy of ${n.toLowerCase()} couldn’t be made: ${v.error ?? "unknown error"}.`);
    if (asset.status !== "ready" || !v || v.status !== "ready" || !v.storageKey) {
      waiting.push({ assetId: m.assetId, variant: m.variant });
      return;
    }
    const mimeType = v.mimeType ?? asset.mimeType;
    const ext = mimeType.split("/")[1]?.replace("jpeg", "jpg").replace("quicktime", "mov") ?? "bin";
    items.push({
      index: i,
      mediaId: m.id,
      type: m.type,
      assetId: m.assetId,
      variant: m.variant,
      storageKey: v.storageKey,
      mimeType,
      width: v.width ?? m.width,
      height: v.height ?? m.height,
      ...(m.durationSec ? { durationSec: m.durationSec } : {}),
      altText: m.altText,
      decorative: m.decorative,
      alt: m.alt,
      fileName: `${m.type}-${i + 1}.${ext}`,
    });
  });
  if (waiting.length) {
    throw new PublishError("retryable", "media_processing", `Waiting for the ${platformName} copy of the media to be made.`, { retryAfterMs: 30_000, countsAsAttempt: false, needsVariants: waiting });
  }
  return items;
}

/** A stored file as an upload body. File-backed where possible, so big videos aren't held in memory. */
export async function mediaBlob(ctx: AdapterContext, storageKey: string, mimeType: string): Promise<Blob> {
  if (ctx.openMedia) return ctx.openMedia(storageKey, mimeType);
  return new Blob([new Uint8Array(await ctx.readMedia(storageKey))], { type: mimeType });
}

export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
