import { GenerateBody, runGenerate } from "@/server/generation";
import { route } from "@/server/route";

// Synchronous: one request runs the whole package (a minute or two at most), and the result is
// also saved on the Generation record, so nothing is lost if the tab is closed mid-way.
export const maxDuration = 600;

export const POST = route({ permission: "ai:use", body: GenerateBody, rateLimit: { name: "ai", limit: 30, windowSec: 60 } }, async ({ ctx, body, req }) => runGenerate(ctx, body, req.signal));
