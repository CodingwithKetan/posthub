import { NextResponse } from "next/server";
import { pingDb } from "@posthub/db";
import { getRedis } from "@/server/redis";

export const dynamic = "force-dynamic";

/** Liveness + dependencies, for Docker/uptime checks. No auth, no details beyond up/down. */
export async function GET() {
  const check = async (fn: () => Promise<unknown>) =>
    Promise.race([fn().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 2000))]).catch(() => false);
  const [mongo, redis] = await Promise.all([
    check(pingDb),
    check(() => getRedis().ping()),
  ]);
  const ok = mongo && redis;
  return NextResponse.json({ ok, mongo, redis }, { status: ok ? 200 : 503 });
}
