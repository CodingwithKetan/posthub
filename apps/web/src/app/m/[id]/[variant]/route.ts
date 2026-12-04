import { NextResponse } from "next/server";
import { getMediaAssetById } from "@posthub/db";
import { verifyMediaSignature } from "@posthub/media";
import { route } from "@/server/route";
import { serveStored } from "@/server/serve-media";

type Params = { id: string; variant: string };

/**
 * Public, signed media links (see signing.ts in @posthub/media). No session: Instagram's and
 * Medium's servers fetch these. Every failure is the same 404, so nothing can be probed.
 */
export const GET = route<undefined, Params, false>({ auth: false }, async ({ req, params }) => {
  const missing = () => NextResponse.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  const variant = decodeURIComponent(params.variant);
  const q = req.nextUrl.searchParams;
  if (!/^[a-f0-9]{24}$/.test(params.id) || !verifyMediaSignature(params.id, variant, q.get("e"), q.get("s"))) return missing();
  const asset = await getMediaAssetById(params.id);
  const v = asset?.variants.find((x) => x.key === variant);
  if (!v || v.status !== "ready" || !v.storageKey || !v.mimeType) return missing();
  const remaining = Math.max(0, Number(q.get("e")) - Math.floor(Date.now() / 1000));
  return serveStored(req, v.storageKey, v.mimeType, `public, max-age=${Math.min(remaining, 3600)}`);
});
