"use client";

import { createContext, useCallback, useContext, useRef, useState } from "react";
import { Icons, cx } from "./ui";

type Tone = "success" | "error" | "info";
interface Toast {
  id: number;
  tone: Tone;
  title: string;
  body?: string | undefined;
}

const ToastContext = createContext<((tone: Tone, title: string, body?: string) => void) | null>(null);

/** Small, non-blocking confirmations ("Uploaded", "Deleted"). Errors stay inline where they happened. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);

  const push = useCallback((tone: Tone, title: string, body?: string) => {
    const id = next.current++;
    setToasts((t) => [...t.slice(-3), { id, tone, title, body }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex animate-slide-in-right items-start gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-lg"
          >
            <span
              className={cx(
                "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full",
                t.tone === "success" && "bg-emerald-100 text-emerald-700",
                t.tone === "error" && "bg-red-100 text-red-700",
                t.tone === "info" && "bg-brand-100 text-brand-700",
              )}
            >
              {t.tone === "error" ? <Icons.warning className="h-3 w-3" /> : <Icons.check className="h-3 w-3" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-900">{t.title}</p>
              {t.body && <p className="mt-0.5 text-xs text-slate-500">{t.body}</p>}
            </div>
            <button
              onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
              className="rounded p-0.5 text-slate-400 hover:text-slate-700"
              aria-label="Dismiss"
            >
              <Icons.close className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
