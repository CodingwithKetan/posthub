import { RewriteBody, runRewrite } from "@/server/generation";
import { route } from "@/server/route";

export const maxDuration = 300;

export const POST = route({ permission: "ai:use", body: RewriteBody, rateLimit: { name: "ai", limit: 30, windowSec: 60 } }, async ({ ctx, body, req }) => runRewrite(ctx, body, req.signal));
