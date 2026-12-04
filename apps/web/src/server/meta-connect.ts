import "server-only";
import { checkOAuthState, newOAuthState, oauthCookieOptions, oauthRedirectUri, stateCookieName } from "./oauth-state";

/** Facebook's sign-in state (see oauth-state.ts). */
export const META_STATE_COOKIE = stateCookieName("meta");
export const metaRedirectUri = () => oauthRedirectUri("meta");
export const newMetaState = newOAuthState;
export const checkMetaState = checkOAuthState;
export const cookieOptions = () => oauthCookieOptions("meta");
