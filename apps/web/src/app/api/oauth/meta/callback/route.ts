import { NextResponse } from "next/server";
import { AppError } from "@posthub/core";
import { createPendingConnection } from "@posthub/db";
import { logger } from "@posthub/log";
import { exchangeMetaCode, listMetaTargets, metaConfigFromEnv } from "@posthub/publishing";
import { META_STATE_COOKIE, checkMetaState, cookieOptions, metaRedirectUri } from "@/server/meta-connect";
import { route } from "@/server/route";

/**
 * Facebook sends the person back here. Check the state, swap the code for a long-lived token,
 * list their Pages and linked Instagram accounts, and keep that (tokens sealed) for 15 minutes
 * while they pick which to add. Nothing is connected until they confirm.
 */
export const GET = route({ permission: "account:manage" }, async ({ req, ctx }) => {
  const q = req.nextUrl.searchParams;
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, metaRedirectUri()));
    res.cookies.set(META_STATE_COOKIE, "", { ...cookieOptions(), maxAge: 0 });
    return res;
  };
  const fail = (message: string) => to(`/accounts?connect_error=${encodeURIComponent(message)}`);

  const workspaceId = checkMetaState(req.cookies.get(META_STATE_COOKIE)?.value, q.get("state"));
  if (!workspaceId) return fail("That Facebook sign-in didn’t match this browser, or took longer than 10 minutes. Start again.");
  if (workspaceId !== ctx.workspace.id) return fail("You switched workspaces during the Facebook sign-in. Start again from the workspace you want to add accounts to.");
  if (q.get("error")) {
    return fail(q.get("error_reason") === "user_denied" ? "Facebook sign-in was canceled. Nothing was connected." : `Facebook said: ${q.get("error_description") ?? q.get("error")}`);
  }
  const code = q.get("code");
  if (!code) return fail("Facebook didn’t send a sign-in code. Start again.");

  try {
    const cfg = metaConfigFromEnv();
    const auth = await exchangeMetaCode(cfg, fetch, code, metaRedirectUri());
    const { targets, pageTokens } = await listMetaTargets(cfg, fetch, auth.userToken);
    if (!targets.length) return fail("This Facebook login manages no Pages. Create a Page, or sign in with the account that manages yours.");
    const id = await createPendingConnection({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      provider: "meta",
      choices: targets,
      secret: {
        pageTokens,
        scopes: auth.scopes,
        userTokenExpiresAt: auth.expiresAt?.toISOString() ?? null,
        dataAccessExpiresAt: auth.dataAccessExpiresAt?.toISOString() ?? null,
      },
    });
    return to(`/accounts/connect/meta?p=${id}`);
  } catch (err) {
    if (err instanceof AppError) return fail(err.message);
    logger.error({ err }, "meta sign-in failed");
    return fail("Something went wrong finishing the Facebook sign-in. Try again.");
  }
});
