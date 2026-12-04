import { ImageBody, runImage } from "@/server/generation";
import { route } from "@/server/route";

export const maxDuration = 300;

export const POST = route({ permission: "ai:use", body: ImageBody, rateLimit: { name: "ai-image", limit: 10, windowSec: 60 } }, async ({ ctx, body, req }) => runImage(ctx, body, req.signal));
