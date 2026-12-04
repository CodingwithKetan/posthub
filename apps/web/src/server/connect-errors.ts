import "server-only";
import { invalid } from "@posthub/core";
import { PublishError } from "@posthub/publishing";

/** A platform's refusal while connecting, as a form error people can act on. */
export function asConnectError(err: unknown, fields: Record<string, string> = {}): unknown {
  if (!(err instanceof PublishError)) return err;
  if (err.code === "network_unreachable" || err.code === "no_response") return invalid("Couldn’t reach the platform just now. Try again in a minute.");
  const field = Object.entries(fields).find(([code]) => err.code === code || err.code.startsWith(code));
  return invalid(err.accountProblem ?? err.message, field ? { [field[1].split(":")[0]!]: field[1].split(":").slice(1).join(":") } : undefined);
}
