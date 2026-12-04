import { SignUpInput, forbidden } from "@posthub/core";
import { hashPassword } from "@posthub/crypto";
import { createUserWithWorkspace } from "@posthub/db";
import { getEnv } from "@posthub/env";
import { route } from "@/server/route";

export const POST = route(
  { auth: false, body: SignUpInput, rateLimit: { name: "sign-up", limit: 5, windowSec: 60 * 60 } },
  async ({ body }) => {
    if (!getEnv().ALLOW_SIGNUP) throw forbidden("Sign-up is turned off. Ask a workspace owner to create your account.");
    await createUserWithWorkspace({ name: body.name, email: body.email, passwordHash: await hashPassword(body.password) });
    return { ok: true };
  },
);
