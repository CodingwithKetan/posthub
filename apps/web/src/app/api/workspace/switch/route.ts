import { NextResponse } from "next/server";
import { z } from "zod";
import { forbidden } from "@posthub/core";
import { WORKSPACE_COOKIE } from "@/server/session";
import { route } from "@/server/route";

export const POST = route({ body: z.object({ workspaceId: z.string().max(24) }) }, async ({ ctx, body }) => {
  if (!ctx.workspaces.some((w) => w.id === body.workspaceId)) throw forbidden("You’re not a member of that workspace");
  const res = NextResponse.json({ ok: true });
  res.cookies.set(WORKSPACE_COOKIE, body.workspaceId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return res;
});
