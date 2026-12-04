import { NextResponse } from "next/server";
import { linkedinAuthUrl, linkedinConfigFromEnv } from "@posthub/publishing";
import { newOAuthState, oauthCookieOptions, oauthRedirectUri, stateCookieName } from "@/server/oauth-state";
import { route } from "@/server/route";

/** "Continue with LinkedIn": off to LinkedIn's consent screen, with a state cookie. */
export const GET = route({ permission: "account:manage", rateLimit: { name: "connect", limit: 10, windowSec: 60 } }, async ({ ctx }) => {
  const cfg = linkedinConfigFromEnv();
  if (!cfg.clientId || !cfg.clientSecret) {
    return NextResponse.redirect(
      new URL(`/accounts?connect_error=${encodeURIComponent("LinkedIn isn’t set up on this server yet. Set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET (see docs/platforms/linkedin.md).")}`, oauthRedirectUri("linkedin")),
    );
  }
  const { state, cookie } = newOAuthState(ctx.workspace.id);
  const res = NextResponse.redirect(linkedinAuthUrl(cfg, oauthRedirectUri("linkedin"), state));
  res.cookies.set(stateCookieName("linkedin"), cookie, oauthCookieOptions("linkedin"));
  return res;
});
