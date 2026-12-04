import "server-only";
import { AppError, AI_TASK_INFO, type AiTask } from "@posthub/core";
import { AiError, TEMPLATES, costUsd, createAdapter, createAiClient, isTemplateKey, type AiClient, type ConnectionConfig, type TemplateSource } from "@posthub/ai";
import { getAiSettings, latestTemplates, recordUsage, unsealAiConnection, type AiConnectionDTO } from "@posthub/db";
import { logger } from "@posthub/log";
import type { WorkspaceContext } from "./session";

export type BoundAi = { client: AiClient; connection: AiConnectionDTO; model: string };

/** Errors from the AI layer, as API errors. The message is safe to show; detail is scrubbed. */
export function aiFailure(err: unknown): unknown {
  if (err instanceof AiError) {
    const status = err.kind === "unsupported" || err.kind === "bad_request" ? 400 : err.kind === "rate_limit" ? 429 : 502;
    return new AppError("ai_failed", err.message, status, { kind: err.kind, ...(err.detail ? { detail: err.detail } : {}) });
  }
  return err;
}

export function connectionConfig(c: Pick<AiConnectionDTO, "provider" | "baseUrl" | "structuredMode" | "timeoutSec">, apiKey: string | null): ConnectionConfig {
  return { provider: c.provider, apiKey, baseUrl: c.baseUrl, structuredMode: c.structuredMode, timeoutMs: c.timeoutSec * 1000 };
}

/**
 * An AI client for one task: the per-generation override if given, else the workspace
 * default. Every provider call is written to the usage log with its cost.
 */
export async function aiFor(
  ctx: WorkspaceContext,
  task: AiTask,
  /** `tag.generationId` is read at call time, so a Generation can be created after the client. */
  opts: { override?: { connectionId: string; model: string }; tag?: { generationId: string | null } } = {},
): Promise<BoundAi> {
  const settings = await getAiSettings(ctx.workspace.id);
  const choice = opts.override ?? settings.tasks[task] ?? null;
  if (!choice) {
    throw new AppError("ai_failed", `No model is chosen for “${AI_TASK_INFO[task].name}”. ${ctx.role === "owner" ? "Choose one in Settings → AI." : "Ask a workspace owner to choose one in Settings → AI."}`, 409, { kind: "not_configured" });
  }
  const { connection, apiKey } = await unsealAiConnection(ctx.workspace.id, choice.connectionId).catch(() => {
    throw new AppError("ai_failed", "The AI connection for this task was removed. Choose another in Settings → AI.", 409, { kind: "not_configured" });
  });
  const modelCfg = connection.models.find((m) => m.id === choice.model);
  if (!modelCfg) throw new AppError("ai_failed", `${choice.model} is no longer listed on ${connection.name}.`, 409, { kind: "not_configured" });

  const client = createAiClient({
    adapter: createAdapter(connectionConfig(connection, apiKey)),
    model: modelCfg.id,
    modelCapabilities: modelCfg.capabilities,
    effort: opts.override ? undefined : (settings.tasks[task]?.effort ?? undefined),
    onUsage: (e) =>
      recordUsage({
        workspaceId: ctx.workspace.id,
        generationId: opts.tag?.generationId ?? null,
        userId: ctx.user.id,
        connectionId: connection.id,
        task: e.task,
        operation: e.operation,
        provider: e.provider,
        model: e.model,
        inputTokens: e.usage.inputTokens,
        outputTokens: e.usage.outputTokens,
        // The provider may answer with a fallback model; price it if the connection knows it.
        costUsd: costUsd(e.usage, connection.models.find((m) => m.id === e.model) ?? modelCfg),
        ms: e.ms,
        ok: e.ok,
        errorKind: e.errorKind ?? null,
        attempt: e.attempt,
      }),
  });
  return { client, connection, model: modelCfg.id };
}

/** Is a default chosen for this task? Used to skip optional steps (alt text) without failing. */
export async function hasTaskModel(workspaceId: string, task: AiTask): Promise<boolean> {
  const s = await getAiSettings(workspaceId);
  return !!s.tasks[task];
}

/** Template bodies with the workspace's edits applied; unknown keys fall back to defaults. */
export async function templateSource(workspaceId: string): Promise<TemplateSource> {
  const stored = await latestTemplates(workspaceId);
  return (key) => {
    const body = stored[key]?.body;
    if (body && isTemplateKey(key)) return body;
    return TEMPLATES[key].body;
  };
}

/** Runs `fn`; on failure logs and returns null, for optional steps such as alt text. */
export async function optional<T>(label: string, fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    logger.warn({ err: err instanceof AiError ? { kind: err.kind, detail: err.detail } : err, step: label }, "optional AI step failed");
    return { ok: false, message: err instanceof AiError || err instanceof AppError ? err.message : "Something went wrong." };
  }
}
