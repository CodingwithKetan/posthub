/** Runs once when the server starts: fail fast on bad configuration instead of on first request. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getEnv } = await import("@posthub/env");
  const { getKeyring } = await import("@posthub/crypto");
  getEnv();
  getKeyring();
}
