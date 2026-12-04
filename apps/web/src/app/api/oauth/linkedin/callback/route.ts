import { NextResponse } from "next/server";
import { AppError } from "@posthub/core";
import { createPendingConnection } from "@posthub/db";
import { logger } from "@posthub/log";
import { PublishError, exchangeLinkedInCode, linkedinConfigFromEnv, listLinkedInTargets } from "@posthub/publishing";
import { checkOAuthState, oauthCookieOptions, oauthRedirectUri, stateCookieName } from "@/server/oauth-state";
import { route } from "@/server/route";

/**
 * LinkedIn sends the person back here. Check the state, swap the code for tokens, find who signed
 * in and (with Page access) their Company Pages, and keep that (tokens sealed) for 15 minutes while
 * they pick what to add. Nothing is connected until they confirm.
 */
export const GET = route({ permission: "account:manage" }, async ({ req, ctx }) => {
  const q = req.nextUrl.searchParams;
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, oauthRedirectUri("linkedin")));
    res.cookies.set(stateCookieName("linkedin"), "", { ...oauthCookieOptions("linkedin"), maxAge: 0 });
    return res;
  };
  const fail = (message: string) => to(`/accounts?connect_error=${encodeURIComponent(message)}`);

  const workspaceId = checkOAuthState(req.cookies.get(stateCookieName("linkedin"))?.value, q.get("state"));
  if (!workspaceId) return fail("That LinkedIn sign-in didn’t match this browser, or took longer than 10 minutes. Start again.");
  if (workspaceId !== ctx.workspace.id) return fail("You switched workspaces during the LinkedIn sign-in. Start again from the workspace you want to add accounts to.");
  const error = q.get("error");
  if (error) {
    return fail(error === "user_cancelled_login" || error === "user_cancelled_authorize" ? "LinkedIn sign-in was canceled. Nothing was connected." : `LinkedIn said: ${q.get("error_description") ?? error}`);
  }
  const code = q.get("code");
  if (!code) return fail("LinkedIn didn’t send a sign-in code. Start again.");

  try {
    const cfg = linkedinConfigFromEnv();
    const auth = await exchangeLinkedInCode(cfg, fetch, code, oauthRedirectUri("linkedin"));
    const { member, targets, pagesNote } = await listLinkedInTargets(cfg, fetch, auth.accessToken, auth.scopes);
    const id = await createPendingConnection({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      provider: "linkedin",
      choices: [...targets, ...(pagesNote ? [{ kind: "note", note: pagesNote }] : [])],
      secret: { tokens: { ...auth, memberId: member.id } },
    });
    return to(`/accounts/connect/linkedin?p=${id}`);
  } catch (err) {
    if (err instanceof AppError) return fail(err.message);
    if (err instanceof PublishError) return fail(err.accountProblem ?? err.message);
    logger.error({ err }, "linkedin sign-in failed");
    return fail("Something went wrong finishing the LinkedIn sign-in. Try again.");
  }
});
