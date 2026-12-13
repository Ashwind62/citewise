"use client";

import Link from "next/link";
import { Icons, Logo } from "@/components/ui";

const FEATURES = [
  {
    icon: Icons.quote,
    title: "Every answer is cited",
    body: "Each sentence links to the exact page and passage it came from. Hover a number to read the source without leaving the chat.",
  },
  {
    icon: Icons.warning,
    title: "Says “not found” instead of guessing",
    body: "If your documents don't contain the answer, Citewise tells you so. Partial answers and conflicting sources are flagged.",
  },
  {
    icon: Icons.shield,
    title: "Private by design",
    body: "Your files are only ever visible to you, enforced in the database itself. Text inside documents is treated as data, never as instructions.",
  },
  {
    icon: Icons.layers,
    title: "Built for real documents",
    body: "Long PDFs, multi-page tables, Word files. Tables are never split mid-row, so numbers stay next to their headers.",
  },
  {
    icon: Icons.refresh,
    title: "New version replaces old",
    body: "Upload an updated file and answers come from it straight away. Older answers are marked outdated.",
  },
  {
    icon: Icons.trash,
    title: "Delete means gone",
    body: "Deleting a document removes the file, its index, and every answer that quoted it.",
  },
];

export default function Home() {
  return (
    <div className="h-full overflow-y-auto bg-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Logo className="text-lg" />
        <nav className="flex items-center gap-2 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 font-medium text-slate-700 hover:bg-slate-100">
            Log in
          </Link>
          <Link href="/signup" className="rounded-lg bg-slate-900 px-3.5 py-2 font-medium text-white hover:bg-slate-700">
            Get started
          </Link>
        </nav>
      </header>

      <section className="relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-40 mx-auto h-[480px] max-w-4xl rounded-full bg-gradient-to-br from-brand-100 via-white to-sky-50 opacity-80 blur-3xl"
        />
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-6 pb-20 pt-12 lg:grid-cols-[1.1fr_1fr]">
          <div className="animate-fade-in-up">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700">
              <Icons.shield className="h-3.5 w-3.5" /> Answers only from your own documents
            </span>
            <h1 className="mt-5 text-4xl font-semibold leading-tight tracking-tight text-slate-900 sm:text-5xl">
              Ask your documents.
              <br />
              <span className="bg-gradient-to-r from-brand-600 to-sky-500 bg-clip-text text-transparent">See exactly where it says so.</span>
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-slate-600">
              Upload contracts, policies, manuals and reports. Ask in plain language. Every answer points to the page it came from,
              and when your documents don&apos;t say, Citewise tells you instead of guessing.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/signup"
                className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-5 py-2.5 font-medium text-white shadow-sm transition-all hover:-translate-y-px hover:bg-brand-700 hover:shadow-md"
              >
                Create a free account
              </Link>
              <Link href="/login" className="rounded-lg border border-slate-300 px-5 py-2.5 font-medium text-slate-800 transition-colors hover:bg-slate-50">
                Log in
              </Link>
            </div>
          </div>

          {/* Static product preview (illustration, not live data) */}
          <div className="animate-fade-in-up rounded-2xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-200/60" style={{ animationDelay: "120ms" }}>
            <div className="flex justify-end">
              <div className="rounded-2xl rounded-br-sm bg-brand-600 px-4 py-2 text-sm text-white">What is the hotel limit in London?</div>
            </div>
            <div className="mt-4 flex gap-3">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-[11px] font-bold text-white">
                C
              </div>
              <div className="text-sm leading-relaxed text-slate-800">
                London is a Tier 1 city, so the hotel limit is <strong>$350 per night</strong>, with meals up to $110 per day.
                <span className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-brand-600 px-1 align-text-top text-[11px] font-semibold text-white">
                  1
                </span>
              </div>
            </div>
            <div className="mt-4 rounded-xl border border-brand-200 bg-brand-50/50 p-3 text-xs">
              <div className="flex items-center justify-between font-medium text-slate-700">
                <span>1 · Employee Handbook</span>
                <span className="text-slate-500">Page 3 · Travel and expenses</span>
              </div>
              <table className="mt-2 w-full text-left text-[11px]">
                <thead className="text-slate-500">
                  <tr>
                    <th className="py-1 font-medium">City tier</th>
                    <th className="py-1 font-medium">Hotel / night</th>
                    <th className="py-1 font-medium">Meals / day</th>
                  </tr>
                </thead>
                <tbody className="text-slate-800">
                  <tr className="bg-amber-100/70">
                    <td className="py-1">Tier 1 (London…)</td>
                    <td className="py-1 font-semibold">$350</td>
                    <td className="py-1">$110</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <section className="border-t border-slate-100 bg-slate-50/60">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <h2 className="text-center text-2xl font-semibold tracking-tight text-slate-900">Built so you can trust the answer</h2>
          <p className="mx-auto mt-2 max-w-2xl text-center text-slate-600">
            A wrong answer is worse than no answer. Every part of Citewise is designed around that.
          </p>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-xl border border-slate-200 bg-white p-5 transition-all hover:-translate-y-0.5 hover:shadow-md">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
                  <Icon className="h-5 w-5" />
                </span>
                <h3 className="mt-3 font-semibold text-slate-900">{title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <footer className="mx-auto flex max-w-6xl items-center justify-between px-6 py-6 text-xs text-slate-400">
        <Logo className="text-sm text-slate-500" />
        <span>Your documents stay yours.</span>
      </footer>
    </div>
  );
}
