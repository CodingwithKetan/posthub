/**
 * POST/GET /webhooks/whatsapp on the worker's public server (the one the tunnel exposes).
 * GET answers Meta's verification; POST must carry a valid X-Hub-Signature-256 made with the app
 * secret, or it's refused before anything is read. Processing is idempotent, so a 500 (Meta then
 * retries) is always safe.
 */
import type http from "node:http";
import { getEnv } from "@posthub/env";
import { logger } from "@posthub/log";
import type { PublicRoute } from "@posthub/media";
import { handleWhatsAppWebhook, verifyChallenge, verifySignature, whatsappWebhookDeps } from "@posthub/publishing";

const MAX_BODY = 5 * 1024 * 1024;
export const WHATSAPP_WEBHOOK_PATH = "/webhooks/whatsapp";

function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function whatsappWebhookRoute(): PublicRoute {
  const log = logger.child({ component: "whatsapp-webhook" });
  let warned = false;
  return async (req, res, url) => {
    if (url.pathname !== WHATSAPP_WEBHOOK_PATH) return false;
    const env = getEnv();
    const send = (status: number, body = "") => {
      res.writeHead(status, { "content-type": "text/plain" });
      res.end(body);
    };
    if (req.method === "GET") {
      const challenge = verifyChallenge(url.searchParams, env.WHATSAPP_WEBHOOK_VERIFY_TOKEN);
      if (challenge === null) {
        log.warn({}, "webhook verification refused");
        send(403);
      } else {
        log.info({}, "webhook verified");
        send(200, challenge);
      }
      return true;
    }
    if (req.method !== "POST") {
      send(405);
      return true;
    }
    const secret = env.WHATSAPP_APP_SECRET ?? env.META_APP_SECRET;
    if (!secret) {
      if (!warned) log.warn({}, "WhatsApp webhook called but WHATSAPP_APP_SECRET (or META_APP_SECRET) isn't set; refusing");
      warned = true;
      send(503);
      return true;
    }
    const body = await readBody(req);
    if (!body) {
      send(413);
      return true;
    }
    if (!verifySignature(body, req.headers["x-hub-signature-256"] as string | undefined, secret)) {
      log.warn({ bytes: body.length }, "webhook signature refused");
      send(401);
      return true;
    }
    let json: unknown;
    try {
      json = JSON.parse(body.toString("utf8"));
    } catch {
      send(400);
      return true;
    }
    try {
      const summary = await handleWhatsAppWebhook(json, whatsappWebhookDeps);
      log.info(summary, "webhook handled");
      send(200, "ok");
    } catch (err) {
      log.error({ err }, "webhook handling failed; WhatsApp will send it again");
      send(500);
    }
    return true;
  };
}
