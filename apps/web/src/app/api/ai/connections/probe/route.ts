import { z } from "zod";
import { AiConnectionProbeInput } from "@posthub/core";
import { AiError, createAdapter, createAiClient } from "@posthub/ai";
import { recordAiConnectionTest, unsealAiConnection } from "@posthub/db";
import { connectionConfig } from "@/server/ai";
import { route } from "@/server/route";

/**
 * "Test connection": lists the server's models (free on every provider), and when a model is
 * given, asks it for a tiny JSON reply to prove structured output works in the chosen mode.
 * Owner-only: it makes the server call the URL the owner typed, which may be on the local network.
 */
export const POST = route(
  { permission: "settings:ai", body: AiConnectionProbeInput, rateLimit: { name: "ai-probe", limit: 20, windowSec: 60 } },
  async ({ ctx, body, req }) => {
    let apiKey = body.apiKey || null;
    // No key typed while editing a saved connection = use the stored one (unless explicitly removed).
    if (!apiKey && body.apiKey !== null && body.connectionId) {
      const stored = await unsealAiConnection(ctx.workspace.id, body.connectionId);
      if (stored.connection.provider === body.provider) apiKey = stored.apiKey;
    }
    const adapter = createAdapter(connectionConfig({ ...body, timeoutSec: 30 }, apiKey));

    let models: string[] = [];
    let modelsError: string | null = null;
    try {
      models = await adapter.listModels(req.signal);
    } catch (err) {
      modelsError = err instanceof AiError ? `${err.message}${err.detail ? ` (${err.detail})` : ""}` : "Couldn't list models.";
    }

    let structured: { ok: boolean; ms: number; message: string } | null = null;
    if (body.model) {
      const started = Date.now();
      try {
        const client = createAiClient({ adapter, model: body.model, modelCapabilities: ["text"], effort: "low" });
        await client.generateStructured({
          task: "copywriting",
          operation: "connection.test",
          prompt: 'This is a connection test. Reply with the JSON object {"ok": true}.',
          schema: z.object({ ok: z.boolean() }),
          name: "connection_test",
          maxTokens: 2_000,
          maxRepairs: 1,
          signal: req.signal,
        });
        structured = { ok: true, ms: Date.now() - started, message: `${body.model} answered in the expected format.` };
      } catch (err) {
        structured = { ok: false, ms: Date.now() - started, message: err instanceof AiError ? `${err.message}${err.detail ? ` (${err.detail})` : ""}` : "The test call failed." };
      }
    }

    const ok = structured ? structured.ok : !modelsError;
    const message = structured?.message ?? modelsError ?? `Connected. ${models.length} model${models.length === 1 ? "" : "s"} available.`;
    if (body.connectionId) await recordAiConnectionTest(ctx.workspace.id, body.connectionId, ok, message).catch(() => {});
    return { ok, message, models, modelsError, structured };
  },
);
