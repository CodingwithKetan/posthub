import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { getEnv } from "@posthub/env";

/**
 * The state that ties a provider's answer (Facebook, Google, LinkedIn) to the browser and workspace that
 * asked. It lives in an httpOnly cookie for 10 minutes, scoped to that provider's OAuth paths; the
 * callback refuses an answer whose state doesn't match. SameSite=Lax: the provider sends the
 * person back with a top-level GET, which carries Lax cookies.
 */
export type OAuthProvider = "meta" | "google" | "linkedin";

export const stateCookieName = (p: OAuthProvider) => `ph_${p}_oauth`;

export const oauthRedirectUri = (p: OAuthProvider) => `${getEnv().APP_URL.replace(/\/+$/, "")}/api/oauth/${p}/callback`;

export function newOAuthState(workspaceId: string): { state: string; cookie: string } {
  const state = randomBytes(24).toString("base64url");
  return { state, cookie: `${state}.${workspaceId}` };
}

/** The workspace the sign-in was started from, when the state matches; otherwise null. */
export function checkOAuthState(cookie: string | undefined, state: string | null): string | null {
  if (!cookie || !state) return null;
  const [want, workspaceId] = cookie.split(".");
  if (!want || !workspaceId || want.length !== state.length) return null;
  return timingSafeEqual(Buffer.from(want), Buffer.from(state)) ? workspaceId : null;
}

export const oauthCookieOptions = (p: OAuthProvider) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: getEnv().APP_URL.startsWith("https://"),
  path: `/api/oauth/${p}`,
  maxAge: 600,
});
