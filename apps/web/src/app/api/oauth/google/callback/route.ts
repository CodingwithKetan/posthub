import { NextResponse } from "next/server";
import { AppError } from "@posthub/core";
import { upsertConnectedAccount } from "@posthub/db";
import { logger } from "@posthub/log";
import { exchangeGoogleCode, fetchMyChannel, googleConfigFromEnv, youtubeQuotaMeter, PublishError } from "@posthub/publishing";
import { checkOAuthState, oauthCookieOptions, oauthRedirectUri, stateCookieName } from "@/server/oauth-state";
import { route } from "@/server/route";

/**
 * Google sends the person back here. Check the state, swap the code for tokens, read the
 * channel, and connect it. One sign-in is one channel (Google's account chooser is where a Brand
 * Account channel is picked), so there's nothing more to choose.
 */
export const GET = route({ permission: "account:manage" }, async ({ req, ctx }) => {
  const q = req.nextUrl.searchParams;
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, oauthRedirectUri("google")));
    res.cookies.set(stateCookieName("google"), "", { ...oauthCookieOptions("google"), maxAge: 0 });
    return res;
  };
  const fail = (message: string) => to(`/accounts?connect_error=${encodeURIComponent(message)}`);

  const workspaceId = checkOAuthState(req.cookies.get(stateCookieName("google"))?.value, q.get("state"));
  if (!workspaceId) return fail("That Google sign-in didn’t match this browser, or took longer than 10 minutes. Start again.");
  if (workspaceId !== ctx.workspace.id) return fail("You switched workspaces during the Google sign-in. Start again from the workspace you want to add the channel to.");
  if (q.get("error")) {
    return fail(q.get("error") === "access_denied" ? "Google sign-in was canceled. Nothing was connected." : `Google said: ${q.get("error_description") ?? q.get("error")}`);
  }
  const code = q.get("code");
  if (!code) return fail("Google didn’t send a sign-in code. Start again.");

  try {
    const cfg = googleConfigFromEnv();
    const tokens = await exchangeGoogleCode(cfg, fetch, code, oauthRedirectUri("google"));
    const channel = await fetchMyChannel(cfg, fetch, tokens.accessToken);
    await youtubeQuotaMeter.spend(1).catch(() => undefined);
    if (!channel) return fail("This Google account has no YouTube channel. Create one at youtube.com (or pick the Brand Account that owns the channel), then connect again.");
    const account = await upsertConnectedAccount({
      workspaceId: ctx.workspace.id,
      actorId: ctx.user.id,
      platform: "youtube",
      externalId: channel.id,
      displayName: channel.title,
      handle: channel.handle,
      avatarUrl: channel.avatarUrl,
      tokens,
      // The refresh token lasts until it's revoked; access tokens are renewed before each use.
      tokenExpiresAt: null,
      scopes: tokens.scopes,
      platformMeta: { longUploads: channel.longUploads },
    });
    return to(`/accounts/${account.id}?connected=1`);
  } catch (err) {
    if (err instanceof AppError) return fail(err.message);
    if (err instanceof PublishError) return fail(err.accountProblem ?? err.message);
    logger.error({ err }, "google sign-in failed");
    return fail("Something went wrong finishing the Google sign-in. Try again.");
  }
});
