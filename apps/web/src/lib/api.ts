/** Client-side fetch for our own API. Returns field errors in a shape forms can render. */
export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string; fields: Record<string, string>; code?: string; ai?: { kind: string; detail?: string } };

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<ApiResult<T>> {
  let res: Response;
  const form = typeof FormData !== "undefined" && init.body instanceof FormData;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: init.body === undefined || form ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : form ? (init.body as FormData) : JSON.stringify(init.body),
      signal: init.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return { ok: false, status: 0, message: "Stopped.", fields: {}, code: "aborted" };
    return { ok: false, status: 0, message: "Can’t reach the server. Check your connection and try again.", fields: {} };
  }
  const json = await res.json().catch(() => ({}));
  if (res.ok) return { ok: true, data: json as T };
  return {
    ok: false,
    status: res.status,
    message: json?.error?.message ?? `Request failed (${res.status})`,
    fields: json?.error?.fields ?? {},
    code: json?.error?.code,
    ai: json?.error?.ai,
  };
}
