import { invalid } from "@posthub/core";
import { fetchLinkPreview } from "@/server/link-preview";
import { route } from "@/server/route";

/** Open Graph preview for the composer. See server/link-preview.ts for the SSRF guards. */
export const GET = route({ permission: "post:write", rateLimit: { name: "link-preview", limit: 30, windowSec: 60 } }, async ({ req }) => {
  const url = req.nextUrl.searchParams.get("url");
  if (!url || url.length > 2000) throw invalid("Give a link to preview.");
  return { preview: await fetchLinkPreview(url) };
});
