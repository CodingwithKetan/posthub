import { NextResponse } from "next/server";
import { googleAuthUrl, googleConfigFromEnv, youtubeConfigured } from "@posthub/publishing";
import { newOAuthState, oauthCookieOptions, oauthRedirectUri, stateCookieName } from "@/server/oauth-state";
import { route } from "@/server/route";

/** "Continue with Google": off to Google's consent screen, with a state cookie. */
export const GET = route({ permission: "account:manage", rateLimit: { name: "connect", limit: 10, windowSec: 60 } }, async ({ ctx }) => {
  if (!youtubeConfigured()) {
    return NextResponse.redirect(new URL(`/accounts?connect_error=${encodeURIComponent("YouTube isn’t set up on this server yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see docs/platforms/youtube.md).")}`, oauthRedirectUri("google")));
  }
  const { state, cookie } = newOAuthState(ctx.workspace.id);
  const res = NextResponse.redirect(googleAuthUrl(googleConfigFromEnv(), oauthRedirectUri("google"), state));
  res.cookies.set(stateCookieName("google"), cookie, oauthCookieOptions("google"));
  return res;
});
