"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { Icons, Logo, Spinner, cx } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { useAiMode } from "@/lib/use-ai-mode";

const NAV = [
  { href: "/documents", label: "Documents", icon: Icons.file },
  { href: "/chat", label: "Ask", icon: Icons.chat },
];

/** Everything under (app) requires a session; the API enforces it too — this is only UX. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const offline = useAiMode() === "offline";

  useEffect(() => {
    if (!loading && !user) router.replace(`/login`);
  }, [loading, user, router]);

  if (loading || !user) {
    return (
      <div className="flex h-full items-center justify-center text-slate-400">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-6 border-b border-slate-200 bg-white px-4 sm:px-6">
        <Link href="/documents" className="text-base">
          <Logo />
        </Link>
        <nav className="flex gap-1">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                className={cx(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  active ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-100",
                )}
              >
                <Icon />
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm">
          <Link href="/settings" className="hidden items-center gap-2 rounded-full py-1 pl-1 pr-3 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 sm:flex" title="Account settings">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-100 text-xs font-semibold uppercase text-brand-700">
              {user.email.slice(0, 1)}
            </span>
            <span className="hidden lg:inline">{user.email}</span>
          </Link>
          <button onClick={() => void logout()} className="whitespace-nowrap rounded-md px-2 py-1 text-slate-600 hover:bg-slate-100">
            Log out
          </button>
        </div>
      </header>
      {offline && (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs text-amber-900">
          <strong>Offline demo mode</strong> — no AI keys are configured. Search matches keywords, and answers quote your documents
          directly instead of being written by AI. Citations, privacy, versions and deletion work as in the real app.
        </div>
      )}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
