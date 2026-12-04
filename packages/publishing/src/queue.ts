import { Queue } from "bullmq";
import { claimDueJobs } from "@posthub/db";
import { redisConnection } from "@posthub/media";

/**
 * The publish queue only wakes the worker. What to publish, and in what state it is, lives in
 * PublishJob documents. A queue job id is the publish job id plus its attempt number, so asking
 * twice is a no-op and a later retry gets a fresh queue job.
 */
export const PUBLISH_QUEUE = "publish";

export type PublishQueueJob = { publishJobId: string };

export const publishQueueJobId = (id: string, attempts: number) => `publish_${id}_${attempts}`;

const g = globalThis as unknown as { __posthubPublishQueue?: Queue<PublishQueueJob> };
export function getPublishQueue(): Queue<PublishQueueJob> {
  g.__posthubPublishQueue ??= new Queue<PublishQueueJob>(PUBLISH_QUEUE, {
    connection: redisConnection(),
    // Retries are the publish job's business (classified, with backoff), not the queue's.
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
  });
  return g.__posthubPublishQueue;
}

export async function enqueuePublish(jobs: Array<{ id: string; attempts: number }>): Promise<void> {
  if (!jobs.length) return;
  await getPublishQueue().addBulk(jobs.map((j) => ({ name: "publish", data: { publishJobId: j.id }, opts: { jobId: publishQueueJobId(j.id, j.attempts) } })));
}

/**
 * Hand due jobs to the queue. If Redis is down the jobs stay "queued" in the database and the
 * worker's sweeper queues them again, so nothing is lost.
 */
export async function dispatchDue(now = new Date(), postId?: string): Promise<number> {
  const due = await claimDueJobs(now, 50, postId);
  await enqueuePublish(due);
  return due.length;
}
