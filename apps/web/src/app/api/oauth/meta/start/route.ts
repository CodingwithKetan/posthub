import { NextResponse } from "next/server";
import { metaAuthUrl, metaConfigFromEnv } from "@posthub/publishing";
import { META_STATE_COOKIE, cookieOptions, metaRedirectUri, newMetaState } from "@/server/meta-connect";
import { route } from "@/server/route";

/** "Continue with Facebook": off to Facebook's consent dialog, with a state cookie. */
export const GET = route({ permission: "account:manage", rateLimit: { name: "connect", limit: 10, windowSec: 60 } }, async ({ ctx }) => {
  const cfg = metaConfigFromEnv();
  if (!cfg.appId || !cfg.appSecret) {
    return NextResponse.redirect(new URL(`/accounts?connect_error=${encodeURIComponent("Facebook isn’t set up on this server yet. Set META_APP_ID and META_APP_SECRET (see the README).")}`, metaRedirectUri()));
  }
  const { state, cookie } = newMetaState(ctx.workspace.id);
  const res = NextResponse.redirect(metaAuthUrl(cfg, metaRedirectUri(), state));
  res.cookies.set(META_STATE_COOKIE, cookie, cookieOptions());
  return res;
});
