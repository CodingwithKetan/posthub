import { stat } from "node:fs/promises";
import { mediaTarget, parseVariantKey, planImage, planVideo, type VideoFacts } from "@posthub/core";
import { claimVariant, completeMediaProcessing, failMediaProcessing, failVariant, finishVariant, getMediaAssetById, getWorkspace } from "@posthub/db";
import { logger } from "@posthub/log";
import { inspectImage, renderImageVariant } from "./images";
import { derivedKey, getStorage, newStorageKey, type MediaExt } from "./storage";
import { MediaToolError, probeVideo, stripVideoMetadata, transcodeVideo, videoPoster } from "./video";

/**
 * The worker's two jobs:
 *   processAsset   a new video: probe it, strip location/device metadata (remux, no re-encode),
 *                  make a poster frame. Images are done at upload time (sharp is fast).
 *   buildVariant   one platform's copy of one asset, from the plan in @posthub/core.
 * Both are safe to run twice. `final` = last attempt: failures are then written to the asset
 * for the person to see; earlier failures are retried by the queue.
 */
const log = logger.child({ component: "media" });

const friendly = (err: unknown) =>
  err instanceof MediaToolError ? err.message : err instanceof Error && /Input buffer|unsupported image/i.test(err.message) ? "The file couldn't be read." : "Processing failed. Try uploading the file again.";

const extOf = (key: string) => (key.split(".").pop() ?? "mp4") as MediaExt;

export async function processAsset(assetId: string, final: boolean): Promise<void> {
  const asset = await getMediaAssetById(assetId);
  if (!asset || asset.status !== "processing") return;
  if (asset.kind !== "video") {
    await completeMediaProcessing(assetId, {
      width: asset.width,
      height: asset.height,
      durationSec: null,
      video: null,
      storageKey: asset.storageKey,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      posterKey: null,
      metadataStripped: asset.metadataStripped,
    });
    return;
  }
  const storage = getStorage();
  const workspaceId = String(asset.workspaceId);
  try {
    const container = extOf(asset.storageKey);
    const input = await storage.localPath(asset.storageKey);
    const probed = await probeVideo(input, container);
    const { stripMediaMetadata } = (await getWorkspace(workspaceId)).settings;

    let storageKey = asset.storageKey;
    let sizeBytes = asset.sizeBytes;
    if (stripMediaMetadata) {
      const tmp = await storage.tempPath(container);
      await stripVideoMetadata(input, tmp, container);
      const after = await probeVideo(tmp, container);
      if (after.hasLocation) throw new MediaToolError("Location data couldn't be removed from this video.");
      storageKey = newStorageKey(workspaceId, container);
      sizeBytes = (await stat(tmp)).size;
      await storage.putFile(storageKey, tmp);
    }

    const posterTmp = await storage.tempPath("jpg");
    await videoPoster(await storage.localPath(storageKey), posterTmp, probed.durationSec);
    const posterKey = derivedKey(storageKey, "poster", "jpg");
    await storage.putFile(posterKey, posterTmp);

    await completeMediaProcessing(assetId, {
      width: probed.width,
      height: probed.height,
      durationSec: Math.round(probed.durationSec * 100) / 100,
      video: { videoCodec: probed.videoCodec, audioCodec: probed.audioCodec, fps: probed.fps, container: probed.container, bitrateKbps: probed.bitrateKbps },
      storageKey,
      mimeType: asset.mimeType,
      sizeBytes,
      posterKey,
      metadataStripped: stripMediaMetadata,
    });
    if (storageKey !== asset.storageKey) await storage.delete(asset.storageKey);
    log.info({ assetId, durationSec: probed.durationSec, codec: probed.videoCodec, stripped: stripMediaMetadata }, "video processed");
  } catch (err) {
    log.warn({ assetId, err: err instanceof Error ? err.message : String(err), detail: err instanceof MediaToolError ? err.detail : undefined, final }, "video processing failed");
    if (final) await failMediaProcessing(assetId, friendly(err));
    throw err;
  }
}

export async function buildVariant(assetId: string, variant: string, final: boolean): Promise<void> {
  const parsed = parseVariantKey(variant);
  if (!parsed) {
    await failVariant(assetId, variant, "Unknown platform format.", true);
    return;
  }
  if (!(await claimVariant(assetId, variant))) return;
  const asset = await getMediaAssetById(assetId);
  if (!asset || asset.status !== "ready") {
    await failVariant(assetId, variant, "The original isn't ready.", final);
    return;
  }
  const storage = getStorage();
  const target = mediaTarget(parsed.target);
  try {
    if (target.kind === "image") {
      if (asset.kind !== "image") throw new MediaToolError("That platform format needs an image.");
      const data = await storage.get(asset.storageKey);
      const info = await inspectImage(data);
      const plan = planImage(parsed.target, { width: info.width, height: info.height, format: info.format, sizeBytes: data.length }, parsed.aspect === undefined ? {} : { aspect: parsed.aspect });
      if (!plan.ok) return void (await failVariant(assetId, variant, plan.message, true));
      if (!plan.reencode) {
        await finishVariant(assetId, variant, { storageKey: asset.storageKey, mimeType: asset.mimeType, sizeBytes: data.length, width: info.width, height: info.height, notes: ["Sent as uploaded."] });
        return;
      }
      const out = await renderImageVariant(data, plan);
      const key = derivedKey(asset.storageKey, variant, out.ext);
      await storage.put(key, out.data);
      await finishVariant(assetId, variant, { storageKey: key, mimeType: out.mimeType, sizeBytes: out.data.length, width: out.width, height: out.height, notes: plan.notes });
      return;
    }

    if (asset.kind !== "video" || !asset.video || !asset.durationSec) throw new MediaToolError("That platform format needs a video.");
    const facts: VideoFacts = { width: asset.width, height: asset.height, durationSec: asset.durationSec, sizeBytes: asset.sizeBytes, ...asset.video };
    const plan = planVideo(parsed.target, facts);
    if (!plan.ok) return void (await failVariant(assetId, variant, plan.message, true));
    if (!plan.transcode) {
      await finishVariant(assetId, variant, { storageKey: asset.storageKey, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes, width: asset.width, height: asset.height, notes: plan.notes.length ? plan.notes : ["Sent as uploaded."] });
      return;
    }
    const input = await storage.localPath(asset.storageKey);
    const tmp = await storage.tempPath("mp4");
    let size = 0;
    // Single-pass bitrate control lands near the target, not under it; one tighter retry covers the rest.
    for (const scale of [1, 0.8]) {
      await transcodeVideo(input, tmp, plan, asset.durationSec, !!asset.video.audioCodec, scale);
      size = (await stat(tmp)).size;
      if (size <= plan.maxBytes) break;
    }
    if (size > plan.maxBytes) throw new MediaToolError(`The encoded video is still over ${Math.round(plan.maxBytes / 1024 / 1024)} MB. Trim it and try again.`);
    const key = derivedKey(asset.storageKey, variant, "mp4");
    await storage.putFile(key, tmp);
    await finishVariant(assetId, variant, { storageKey: key, mimeType: "video/mp4", sizeBytes: size, width: plan.width, height: plan.height, notes: plan.notes });
    log.info({ assetId, variant, sizeBytes: size }, "video variant ready");
  } catch (err) {
    log.warn({ assetId, variant, err: err instanceof Error ? err.message : String(err), detail: err instanceof MediaToolError ? err.detail : undefined, final }, "variant failed");
    await failVariant(assetId, variant, friendly(err), final);
    if (!final) throw err;
  }
}
