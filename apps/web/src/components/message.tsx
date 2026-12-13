"use client";

import type { AnswerStatus, CitationDto } from "@citewise/shared";
import { useState } from "react";
import { AnswerText } from "./answer-text";
import { Icons, cx } from "./ui";

const STATUS_BANNER: Partial<Record<AnswerStatus, { text: string; hint: string; className: string }>> = {
  not_found: {
    text: "Not found in your documents",
    hint: "None of your documents contains enough evidence to answer, so no answer was generated.",
    className: "bg-slate-100 text-slate-700",
  },
  partial: {
    text: "Only partly answered by your documents",
    hint: "Part of the question isn't covered by your documents. Check what's missing before relying on this.",
    className: "bg-amber-50 text-amber-800",
  },
  conflict: {
    text: "Your documents disagree — compare the sources",
    hint: "Two or more passages give different information. Each is shown with its source.",
    className: "bg-amber-50 text-amber-800",
  },
  ungrounded: {
    text: "No source could be attached — don't rely on this answer",
    hint: "The answer couldn't be linked to a passage in your documents.",
    className: "bg-red-50 text-red-700",
  },
  redacted: { text: "Removed", hint: "A document this answer quoted was deleted.", className: "bg-slate-100 text-slate-500" },
};

export function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex animate-fade-in-up justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-brand-600 px-4 py-2.5 text-white shadow-sm">{text}</div>
    </div>
  );
}

function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1" aria-hidden="true">
      {[0, 150, 300].map((d) => (
        <span key={d} className="h-1.5 w-1.5 animate-bounce-dot rounded-full bg-brand-500" style={{ animationDelay: `${d}ms` }} />
      ))}
    </span>
  );
}

/** Plain-text copy of an answer, with its sources listed underneath. */
function toClipboardText(content: string, citations: CitationDto[]): string {
  if (citations.length === 0) return content;
  const sources = citations.map(
    (c) => `[${c.index}] ${c.documentTitle}${c.page !== null ? `, page ${c.page}` : ""}${c.section ? ` (${c.section.split(" > ").pop()})` : ""}`,
  );
  return `${content}\n\nSources:\n${sources.join("\n")}`;
}

export function AssistantMessage({
  content,
  status,
  citations,
  streaming = false,
  activeCitation,
  onCite,
  onStop,
}: {
  content: string;
  status: AnswerStatus | null;
  citations: CitationDto[];
  streaming?: boolean;
  activeCitation: number | null;
  onCite: (n: number) => void;
  onStop?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const banner = status ? STATUS_BANNER[status] : undefined;

  return (
    <div className="group flex animate-fade-in-up gap-3">
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-[11px] font-bold text-white shadow-sm">
        C
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {banner && (
          <div
            title={banner.hint}
            className={cx("inline-flex w-fit cursor-help items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium", banner.className)}
          >
            {status !== "not_found" && status !== "redacted" && <Icons.warning className="h-3.5 w-3.5" />}
            {banner.text}
          </div>
        )}

        <div className={cx("text-[15px] text-slate-800", status === "redacted" && "italic text-slate-500")}>
          {content ? (
            <AnswerText text={content} onCite={onCite} activeCitation={activeCitation} citations={citations} />
          ) : streaming ? (
            <span className="inline-flex items-center gap-2.5 text-sm text-slate-500">
              <TypingDots /> {status ? "Writing the answer…" : "Searching your documents…"}
            </span>
          ) : null}
          {streaming && content && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-slate-400 align-text-bottom" />}
        </div>

        {citations.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {citations.map((c) => (
              <button
                key={c.index}
                onClick={() => onCite(c.index)}
                className={cx(
                  "inline-flex max-w-xs items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-all",
                  activeCitation === c.index
                    ? "border-brand-500 bg-brand-50 text-brand-700 shadow-sm"
                    : "border-slate-200 bg-white text-slate-600 hover:-translate-y-px hover:border-slate-300 hover:shadow-sm",
                )}
              >
                <span className="font-semibold">{c.index}</span>
                <span className="truncate">{c.documentTitle}</span>
                {c.page !== null && <span className="shrink-0 text-slate-400">p.{c.page}</span>}
                {c.superseded && <span className="shrink-0 text-amber-600">outdated</span>}
              </button>
            ))}
          </div>
        )}

        {streaming && onStop && (
          <button
            onClick={onStop}
            className="inline-flex w-fit items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <Icons.stop className="h-3.5 w-3.5" /> Stop
          </button>
        )}

        {!streaming && content && status !== "redacted" && (
          <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(toClipboardText(content, citations)).catch(() => undefined);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              {copied ? <Icons.check className="h-3.5 w-3.5 text-emerald-600" /> : <Icons.copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
            {citations.length > 0 && (
              <button
                onClick={() => onCite(citations[0]!.index)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <Icons.quote className="h-3.5 w-3.5" /> Sources ({citations.length})
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
