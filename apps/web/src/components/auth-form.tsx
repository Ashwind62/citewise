"use client";

import { PASSWORD_MIN_LENGTH } from "@citewise/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Alert, Button, Field } from "./ui";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const { user, loading, setUser } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  // Already signed in? Go straight to the app.
  useEffect(() => {
    if (!loading && user) router.replace("/documents");
  }, [loading, user, router]);

  const isSignup = mode === "signup";

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFields({});
    if (isSignup && password.length < PASSWORD_MIN_LENGTH) {
      setFields({ password: `Use at least ${PASSWORD_MIN_LENGTH} characters` });
      return;
    }
    setSubmitting(true);
    try {
      const { user } = isSignup ? await api.signup(email, password) : await api.login(email, password);
      setUser(user);
      router.replace("/documents");
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields ?? {});
        if (!err.fields) setError(err.message);
      } else {
        setError("Could not reach the server. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-8 block text-center text-2xl font-semibold tracking-tight text-slate-900">
          Citewise
        </Link>
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="mb-1 text-xl font-semibold">{isSignup ? "Create your account" : "Welcome back"}</h1>
          <p className="mb-6 text-sm text-slate-500">
            {isSignup ? "Your documents stay private to your account." : "Log in to your documents."}
          </p>
          <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
            {error && <Alert>{error}</Alert>}
            <Field
              label="Email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              error={fields.email}
            />
            <Field
              label="Password"
              type="password"
              autoComplete={isSignup ? "new-password" : "current-password"}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={fields.password}
              hint={isSignup ? `At least ${PASSWORD_MIN_LENGTH} characters` : undefined}
            />
            <Button type="submit" loading={submitting} className="mt-2 w-full">
              {isSignup ? "Create account" : "Log in"}
            </Button>
          </form>
        </div>
        <p className="mt-6 text-center text-sm text-slate-600">
          {isSignup ? (
            <>
              Already have an account?{" "}
              <Link href="/login" className="font-medium text-brand-700 hover:underline">
                Log in
              </Link>
            </>
          ) : (
            <>
              New here?{" "}
              <Link href="/signup" className="font-medium text-brand-700 hover:underline">
                Create an account
              </Link>
            </>
          )}
        </p>
      </div>
    </main>
  );
}
