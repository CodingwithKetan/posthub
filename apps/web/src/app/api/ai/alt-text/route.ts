import { AltTextBody, runAltText } from "@/server/generation";
import { route } from "@/server/route";

export const maxDuration = 120;

export const POST = route({ permission: "ai:use", body: AltTextBody, rateLimit: { name: "ai", limit: 30, windowSec: 60 } }, async ({ ctx, body, req }) => runAltText(ctx, body, req.signal));
