import { NextResponse, type NextRequest } from "next/server";
import { SHORT_CODE_RE, isBotUserAgent } from "@posthub/core";
import { findShortLink, recordClick } from "@posthub/db";
import { logger } from "@posthub/log";

/**
 * PostHub short links (<base>/l/<code>): count the click, then send the person on. Public, with
 * no session and no rate limit: a post's readers must always get through, even many at once from
 * one mobile network. Link previews, crawlers, HEAD requests and browser prefetches are sent on
 * without being counted. Nothing about the visitor is stored: only a count per link per day.
 */

const log = logger.child({ component: "short-links" });

const HEADERS = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };

function notFound() {
  return new NextResponse(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Link not found</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1f2328"><h1 style="font-size:1.25rem">This link doesn’t exist</h1><p>Check that it was copied in full.</p></body>`,
    { status: 404, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } },
  );
}

const isPrefetch = (req: NextRequest) => {
  const p = `${req.headers.get("sec-purpose") ?? ""} ${req.headers.get("purpose") ?? ""} ${req.headers.get("x-moz") ?? ""}`.toLowerCase();
  return p.includes("prefetch") || p.includes("prerender");
};

async function go(req: NextRequest, code: string, count: boolean) {
  if (!SHORT_CODE_RE.test(code)) return notFound();
  let link: Awaited<ReturnType<typeof findShortLink>>;
  try {
    link = await findShortLink(code);
  } catch (err) {
    log.error({ err }, "short link lookup failed");
    return new NextResponse("Try again in a moment.", { status: 503, headers: { ...HEADERS, "retry-after": "5" } });
  }
  if (!link || !/^https?:\/\//i.test(link.url)) return notFound();
  if (count && !isPrefetch(req) && !isBotUserAgent(req.headers.get("user-agent"))) {
    // The redirect matters more than the count: a failed count is logged, not shown.
    await recordClick(link.id).catch((err: unknown) => log.warn({ err }, "click not counted"));
  }
  return NextResponse.redirect(link.url, { status: 302, headers: HEADERS });
}

type Segment = { params: Promise<{ code: string }> };

export async function GET(req: NextRequest, { params }: Segment) {
  return go(req, (await params).code, true);
}

export async function HEAD(req: NextRequest, { params }: Segment) {
  return go(req, (await params).code, false);
}
