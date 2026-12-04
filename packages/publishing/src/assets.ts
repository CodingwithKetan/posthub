import { getMediaAssetsForPublish } from "@posthub/db";
import type { PublishAsset } from "./adapter";

/** The media a package uses, with its platform copies (server-side: includes storage keys). */
export async function publishAssetsFor(workspaceId: string, pkg: Record<string, unknown>): Promise<Record<string, PublishAsset>> {
  // The media items, and the files that go with them: caption files and a YouTube thumbnail.
  const media = (pkg.media ?? []) as Array<{ assetId?: string; captions?: unknown; thumbnailAssetId?: string }>;
  const captionIds = media.flatMap((m) => (Array.isArray(m.captions) ? m.captions : m.captions ? [m.captions] : []).map((c) => (c as { assetId?: string }).assetId));
  const yt = ((pkg.platformOverrides ?? {}) as { youtube?: { thumbnailAssetId?: string } }).youtube;
  const ids = [...new Set([...media.map((m) => m.assetId), ...media.map((m) => m.thumbnailAssetId), ...captionIds, yt?.thumbnailAssetId].filter((x): x is string => !!x))];
  const docs = await getMediaAssetsForPublish(workspaceId, ids);
  return Object.fromEntries(
    docs.map((d) => [
      String(d._id),
      {
        id: String(d._id),
        kind: d.kind,
        status: d.status,
        mimeType: d.mimeType,
        sizeBytes: d.sizeBytes,
        storageKey: d.storageKey,
        video: d.video ? { ...d.video, durationSec: d.durationSec ?? undefined } : null,
        variants: (d.variants ?? []).map((v) => ({ key: v.key, status: v.status, storageKey: v.storageKey ?? null, mimeType: v.mimeType ?? null, width: v.width ?? null, height: v.height ?? null, error: v.error ?? null })),
      } satisfies PublishAsset,
    ]),
  );
}
