/**
 * Reading a group's members runs in the worker: logging in over MTProto and paging through a big
 * group takes seconds to minutes. The web app starts a read (startMembersRead) and queues this;
 * the page shows the read's state until it finishes. One queue job per read, never retried by the
 * queue: a failed read says why on the page and a person starts another.
 */
import { Queue } from "bullmq";
import { failMembersRead, finishMembersRead, getAccount, saveMemberBatch, saveRefreshedTokens, unsealAccountTokens } from "@posthub/db";
import { getEnv } from "@posthub/env";
import { logger } from "@posthub/log";
import { redisConnection } from "@posthub/media";
import { PublishError } from "../adapter";
import { checkBotIsAdmin, httpFakeReader, mtprotoReader, type MembersReader } from "./members";

export const MEMBERS_QUEUE = "telegram-members";
export type MembersQueueJob = { workspaceId: string; accountId: string; runId: string };

const g = globalThis as unknown as { __posthubMembersQueue?: Queue<MembersQueueJob> };
export function getMembersQueue(): Queue<MembersQueueJob> {
  g.__posthubMembersQueue ??= new Queue<MembersQueueJob>(MEMBERS_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
  });
  return g.__posthubMembersQueue;
}

export async function enqueueMembersRead(job: MembersQueueJob): Promise<void> {
  await getMembersQueue().add("read", job, { jobId: `members_${job.runId}` });
}

/** The reader this server uses: the test double when configured, else MTProto with the app id. */
export function membersReaderFromEnv(): MembersReader | null {
  const env = getEnv();
  if (env.TELEGRAM_MEMBERS_FAKE_BASE) return httpFakeReader(env.TELEGRAM_MEMBERS_FAKE_BASE);
  if (env.TELEGRAM_API_ID && env.TELEGRAM_API_HASH) return mtprotoReader(Number(env.TELEGRAM_API_ID), env.TELEGRAM_API_HASH);
  return null;
}
export const membersConfigured = () => {
  const env = getEnv();
  return !!(env.TELEGRAM_MEMBERS_FAKE_BASE || (env.TELEGRAM_API_ID && env.TELEGRAM_API_HASH));
};

type Tokens = { botToken: string; mtprotoSession?: string | null };

export type MembersDeps = { reader: MembersReader | null; apiBase: string; fetch: typeof fetch };

const log = logger.child({ component: "telegram-members" });

/** Run one read to the end: finished (the new list shows) or failed (the old list stays, with why). */
export async function runMembersRead(job: MembersQueueJob, deps: MembersDeps): Promise<"done" | "failed"> {
  const { workspaceId, accountId, runId } = job;
  try {
    if (!deps.reader) throw new PublishError("permanent", "not_configured", "Member lists aren’t set up on this server: set TELEGRAM_API_ID and TELEGRAM_API_HASH (see docs/platforms/telegram-members.md).");
    const account = await getAccount(workspaceId, accountId);
    const tokens = await unsealAccountTokens<Tokens>(workspaceId, accountId);
    await checkBotIsAdmin(deps.apiBase, tokens.botToken, account.externalId, deps.fetch);
    const result = await deps.reader.read({ botToken: tokens.botToken, chatId: account.externalId, session: tokens.mtprotoSession ?? null }, (rows) => saveMemberBatch(workspaceId, accountId, runId, rows));
    if (result.session && result.session !== tokens.mtprotoSession) {
      await saveRefreshedTokens(workspaceId, accountId, { ...tokens, mtprotoSession: result.session });
    }
    const count = await finishMembersRead(workspaceId, accountId, runId, result.total ?? result.read);
    log.info({ accountId, count, total: result.total, reader: deps.reader.kind }, "group members read");
    return "done";
  } catch (err) {
    const known = err instanceof PublishError;
    if (!known) log.error({ err, accountId }, "reading group members failed");
    else log.warn({ accountId, code: err.code }, "reading group members failed");
    const retryAfter = known && err.code === "flood_wait" && err.retryAfterMs ? new Date(Date.now() + err.retryAfterMs) : null;
    await failMembersRead(workspaceId, accountId, runId, known ? err.message : "Something went wrong reading the members. Try again.", retryAfter);
    return "failed";
  }
}
