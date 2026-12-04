import type { Metadata } from "next";
import Link from "next/link";
import { getEnv } from "@posthub/env";
import { SignUpForm } from "@/components/auth/sign-up-form";

export const metadata: Metadata = { title: "Create an account" };

export default function SignUpPage() {
  const allowed = getEnv().ALLOW_SIGNUP;
  return (
    <>
      <h1 className="text-xl font-bold tracking-[-0.02em]">Create your account</h1>
      {allowed ? (
        <>
          <p className="mt-1 text-ink-2">You’ll get your own workspace. Invite your team later.</p>
          <SignUpForm />
        </>
      ) : (
        <p className="mt-2 text-ink-2">Sign-up is turned off on this server. Ask a workspace owner to create your account.</p>
      )}
      <p className="mt-6 text-center text-sm text-ink-2">
        Already have an account?{" "}
        <Link href="/sign-in" className="font-semibold text-accent hover:text-accent-hover">
          Sign in
        </Link>
      </p>
    </>
  );
}
