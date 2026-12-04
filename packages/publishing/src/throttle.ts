import type { Redis } from "ioredis";
import type { Throttle } from "./processor";

/**
 * One post at a time per account, with a gap after each (platforms rate-limit per chat/page).
 * The lock expires on its own if a worker dies, after longer than any publish can take.
 */
const LOCK_TTL_MS = 15 * 60_000;
const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export function redisThrottle(redis: Redis): Throttle {
  return {
    async acquire(accountId, holder) {
      if (await redis.exists(`publish:gap:${accountId}`)) return false;
      return (await redis.set(`publish:lock:${accountId}`, holder, "PX", LOCK_TTL_MS, "NX")) === "OK";
    },
    async release(accountId, holder, gapMs) {
      await redis.eval(RELEASE, 1, `publish:lock:${accountId}`, holder);
      if (gapMs > 0) await redis.set(`publish:gap:${accountId}`, "1", "PX", gapMs);
    },
  };
}

/** For tests and single-process runs. */
export function memoryThrottle(): Throttle & { locks: Map<string, string> } {
  const locks = new Map<string, string>();
  const gaps = new Map<string, number>();
  return {
    locks,
    async acquire(accountId, holder) {
      if ((gaps.get(accountId) ?? 0) > Date.now() || locks.has(accountId)) return false;
      locks.set(accountId, holder);
      return true;
    },
    async release(accountId, holder, gapMs) {
      if (locks.get(accountId) === holder) locks.delete(accountId);
      if (gapMs > 0) gaps.set(accountId, Date.now() + gapMs);
    },
  };
}
