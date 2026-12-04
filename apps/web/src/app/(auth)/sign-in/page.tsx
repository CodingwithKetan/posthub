import type { Metadata } from "next";
import Link from "next/link";
import { SignInForm } from "@/components/auth/sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ created?: string }> }) {
  const { created } = await searchParams;
  return (
    <>
      <h1 className="text-xl font-bold tracking-[-0.02em]">Welcome back</h1>
      <p className="mt-1 text-ink-2">{created ? "Your account is ready. Sign in to continue." : "Sign in to your workspace."}</p>
      <SignInForm />
      <p className="mt-6 text-center text-sm text-ink-2">
        New here?{" "}
        <Link href="/sign-up" className="font-semibold text-accent hover:text-accent-hover">
          Create an account
        </Link>
      </p>
    </>
  );
}
