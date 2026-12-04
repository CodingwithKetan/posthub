/** Domain errors. Route handlers map these to HTTP responses; anything else becomes a 500. */
export class AppError extends Error {
  constructor(
    readonly code: "not_found" | "conflict" | "forbidden" | "invalid" | "rate_limited" | "unauthenticated" | "ai_failed",
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what: string) => new AppError("not_found", `${what} not found`, 404);
export const conflict = (message: string) => new AppError("conflict", message, 409);
export const forbidden = (message = "You don’t have permission to do that") => new AppError("forbidden", message, 403);
export const invalid = (message: string, details?: unknown) => new AppError("invalid", message, 400, details);
