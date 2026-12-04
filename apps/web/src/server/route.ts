import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { AppError, can, forbidden, invalid, type Permission } from "@posthub/core";
import { logger, withLogContext } from "@posthub/log";
import { assertRateLimit, clientIp, type RateLimit } from "./rate-limit";
import { getWorkspaceContext, type WorkspaceContext } from "./session";

/**
 * Every API route goes through here. In order:
 *   correlation id → same-origin check (writes) → auth → permission → rate limit → Zod body → handler
 * Errors become { error: { code, message, fields? } }. Unknown errors are logged with the
 * correlation id and returned as a generic 500 that quotes the id, never the internal message.
 */

type Handler<B, P, Authed extends boolean> = (args: {
  req: NextRequest;
  body: B;
  params: P;
  ctx: Authed extends true ? WorkspaceContext : WorkspaceContext | null;
}) => Promise<unknown>;

type Options<S extends z.ZodType | undefined, Authed extends boolean> = {
  permission?: Permission;
  body?: S;
  rateLimit?: RateLimit;
  /** Default true. Only sign-up and health are public. */
  auth?: Authed;
};

const DEFAULT_WRITE_LIMIT: RateLimit = { name: "write", limit: 120, windowSec: 60 };
const DEFAULT_READ_LIMIT: RateLimit = { name: "read", limit: 600, windowSec: 60 };

export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    out[key] ??= issue.message;
  }
  return out;
}

function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return false;
  }
}

export function route<S extends z.ZodType | undefined = undefined, P = Record<string, string>, Authed extends boolean = true>(
  opts: Options<S, Authed>,
  handler: Handler<S extends z.ZodType ? z.output<S> : undefined, P, Authed>,
) {
  return async (req: NextRequest, segment: { params: Promise<P> }): Promise<Response> => {
    const correlationId = req.headers.get("x-request-id")?.slice(0, 64) || randomUUID();
    return withLogContext({ correlationId }, async () => {
      const started = Date.now();
      const isWrite = !["GET", "HEAD", "OPTIONS"].includes(req.method);
      let status = 500;
      try {
        if (isWrite && !sameOrigin(req)) throw forbidden("Cross-site request blocked");

        const ctx = opts.auth === false ? await getWorkspaceContext().catch(() => null) : await getWorkspaceContext();
        if (opts.auth !== false && !ctx) throw new AppError("unauthenticated", "Sign in to continue", 401);
        if (opts.permission && (!ctx || !can(ctx.role, opts.permission))) throw forbidden();

        const rl = opts.rateLimit ?? (isWrite ? DEFAULT_WRITE_LIMIT : DEFAULT_READ_LIMIT);
        await assertRateLimit(rl, ctx?.user.id ?? clientIp(req.headers));

        let body: unknown = undefined;
        if (opts.body) {
          const json = await req.json().catch(() => {
            throw invalid("Request body must be JSON");
          });
          const parsed = opts.body.safeParse(json);
          if (!parsed.success) throw invalid("Some fields need attention", fieldErrors(parsed.error));
          body = parsed.data;
        }

        const result = await handler({ req, body: body as never, params: await segment.params, ctx: ctx as never });
        const res = result instanceof Response ? result : NextResponse.json(result ?? { ok: true });
        status = res.status;
        res.headers.set("x-request-id", correlationId);
        return res;
      } catch (err) {
        if (err instanceof AppError) {
          status = err.status;
          const fields = err.code === "invalid" ? err.details : undefined;
          // AI failures carry { kind, detail? }: the kind drives UI hints, detail is pre-scrubbed provider text.
          const ai = err.code === "ai_failed" ? err.details : undefined;
          if (ai) logger.warn({ ai, path: req.nextUrl.pathname }, "AI request failed");
          return NextResponse.json(
            { error: { code: err.code, message: err.message, ...(fields ? { fields } : {}), ...(ai ? { ai } : {}) } },
            { status, headers: { "x-request-id": correlationId } },
          );
        }
        logger.error({ err, method: req.method, path: req.nextUrl.pathname }, "unhandled error");
        return NextResponse.json(
          { error: { code: "internal", message: `Something failed on our side. Reference ${correlationId.slice(0, 8)}.` } },
          { status: 500, headers: { "x-request-id": correlationId } },
        );
      } finally {
        logger.info({ method: req.method, path: req.nextUrl.pathname, status, ms: Date.now() - started }, "request");
      }
    });
  };
}
