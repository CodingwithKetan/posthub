import { scrubString } from "@posthub/log";

export const AI_ERROR_KINDS = [
  "auth", // bad or missing key
  "permission", // key works but not for this model / feature
  "not_found", // unknown model or wrong base URL path
  "rate_limit",
  "quota", // out of credit
  "bad_request",
  "unavailable", // provider 5xx / overloaded
  "timeout",
  "network", // cannot reach the server at all
  "refused", // model declined (safety)
  "truncated", // hit max tokens
  "invalid_output", // never produced schema-valid output after repairs
  "unsupported", // provider/model can't do this task
] as const;
export type AiErrorKind = (typeof AI_ERROR_KINDS)[number];

const RETRYABLE: ReadonlySet<AiErrorKind> = new Set(["rate_limit", "unavailable", "timeout", "network"]);

const MESSAGES: Record<AiErrorKind, string> = {
  auth: "The provider rejected the API key. Check it in Settings → AI.",
  permission: "This key can't use that model or feature.",
  not_found: "The provider doesn't know that model, or the server URL is wrong.",
  rate_limit: "The provider is rate limiting requests. Try again in a minute.",
  quota: "The provider account is out of credit or over its quota.",
  bad_request: "The provider rejected the request.",
  unavailable: "The provider is having problems right now. Try again shortly.",
  timeout: "The model took too long to answer.",
  network: "Couldn't reach the AI server. Is it running, and is the URL right?",
  refused: "The model declined to write this. Rephrase the brief and try again.",
  truncated: "The answer was cut off because it ran past the length limit.",
  invalid_output: "The model kept returning output in the wrong shape.",
  unsupported: "This provider or model can't do that.",
};

/** Provider-neutral error. `message` is safe to show; `detail` is scrubbed provider text for logs/UI. */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  readonly retryable: boolean;
  readonly detail?: string;
  readonly status?: number;
  constructor(kind: AiErrorKind, opts: { detail?: string; status?: number; message?: string; cause?: unknown } = {}) {
    super(opts.message ?? MESSAGES[kind], { cause: opts.cause });
    this.name = "AiError";
    this.kind = kind;
    this.retryable = RETRYABLE.has(kind);
    this.detail = opts.detail ? scrubString(opts.detail).slice(0, 500) : undefined;
    this.status = opts.status;
  }
}

/** Map an HTTP status (+ provider message) to an error kind. Shared by every adapter. */
export function kindFromStatus(status: number, detail = ""): AiErrorKind {
  const d = detail.toLowerCase();
  if (status === 401) return "auth";
  if (status === 403) return "permission";
  if (status === 404) return "not_found";
  if (status === 408) return "timeout";
  if (status === 402 || (status === 429 && /quota|credit|billing|insufficient/.test(d))) return "quota";
  if (status === 429) return "rate_limit";
  if (status === 400 && /credit balance|billing/.test(d)) return "quota";
  if (status >= 500) return "unavailable";
  return "bad_request";
}
