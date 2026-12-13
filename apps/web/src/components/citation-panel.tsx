"use client";

import type { CitationDto } from "@citewise/shared";
import { api } from "@/lib/api";
import { CitedPassage } from "./answer-text";
import { Badge, Icons, cx } from "./ui";

/** Side panel: every source an answer used, with the exact quoted passage (R1). */
export function CitationPanel({
  citations,
  active,
  onSelect,
  onClose,
}: {
  citations: CitationDto[];
  active: number | null;
  onSelect: (n: number) => void;
  onClose: () => void;
}) {
  return (
    <aside className="flex h-full flex-col border-l border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold">Sources</h2>
        <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close sources">
          <Icons.close />
        </button>
      </div>
      <ol className="flex-1 space-y-3 overflow-y-auto p-4">
        {citations.map((c) => (
          <li key={c.index}>
            <div
              role="button"
              tabIndex={0}
              onClick={() => onSelect(c.index)}
              onKeyDown={(e) => e.key === "Enter" && onSelect(c.index)}
              ref={(el) => {
                if (el && active === c.index) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
              }}
              className={cx(
                "cursor-pointer rounded-lg border p-3 text-sm transition-colors",
                active === c.index ? "border-brand-500 bg-brand-50/50 ring-1 ring-brand-500" : "border-slate-200 hover:border-slate-300",
              )}
            >
              <div className="mb-2 flex items-start gap-2">
                <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded bg-brand-100 px-1 text-[11px] font-semibold text-brand-700">
                  {c.index}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-900" title={c.documentTitle}>
                    {c.documentTitle}
                  </p>
                  <p className="text-xs text-slate-500">
                    {[c.page !== null && `Page ${c.page}`, c.section, c.versionNumber > 1 && `v${c.versionNumber}`].filter(Boolean).join(" · ")}
                  </p>
                </div>
              </div>
              <blockquote className="border-l-2 border-slate-300 pl-3 text-slate-700">
                <CitedPassage text={c.citedText} />
              </blockquote>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {c.superseded && (
                  <Badge tone="amber" title="This document has been replaced by a newer version since this answer was written.">
                    Outdated version
                  </Badge>
                )}
                {c.transcribed && (
                  <Badge tone="slate" title="This page was a scanned image; its text was transcribed by AI. Check the original page.">
                    AI-transcribed page
                  </Badge>
                )}
                {!c.superseded && (
                  <a
                    href={api.fileUrl(c.documentId, c.page)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"
                  >
                    Open {c.page !== null ? `page ${c.page}` : "document"} <Icons.external className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </aside>
  );
}
