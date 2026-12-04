import "server-only";
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { SignInInput } from "@posthub/core";
import { burnPasswordCheck, verifyPassword } from "@posthub/crypto";
import { findUserForSignIn, markSignedIn } from "@posthub/db";
import { logger } from "@posthub/log";
import { assertRateLimit, clientIp } from "./rate-limit";

export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET,
  session: { strategy: "jwt", maxAge: 7 * 24 * 60 * 60 },
  pages: { signIn: "/sign-in" },
  providers: [
    CredentialsProvider({
      name: "Email or username and password",
      credentials: { login: { type: "text" }, password: { type: "password" } },
      async authorize(raw, req) {
        const parsed = SignInInput.safeParse(raw);
        if (!parsed.success) return null;
        const { login, password } = parsed.data;

        // Thrown messages are shown on the sign-in form.
        await assertRateLimit({ name: "signin-email", limit: 10, windowSec: 15 * 60 }, login);
        await assertRateLimit({ name: "signin-ip", limit: 50, windowSec: 15 * 60 }, clientIp(req?.headers ?? {}));

        const user = await findUserForSignIn(login);
        if (!user?.passwordHash) {
          await burnPasswordCheck(password); // same timing whether or not the account exists
          return null;
        }
        if (!(await verifyPassword(password, user.passwordHash)) || user.disabled) return null;

        await markSignedIn(user.id);
        logger.info({ userId: user.id }, "signed in");
        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user) token.uid = user.id;
      return token;
    },
    session({ session, token }) {
      if (session.user && token.uid) session.user.id = token.uid;
      return session;
    },
  },
};
