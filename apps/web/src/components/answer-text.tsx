"use client";

import type { CitationDto } from "@citewise/shared";
import { Fragment } from "react";
import { cx } from "./ui";

/**
 * Renders model output WITHOUT a markdown/HTML engine (R5): answers can echo text from
 * untrusted documents, so nothing in them may become a link, an image, or markup.
 * Supported: paragraphs, "- " / "1. " lists, **bold**, and [n] citation chips.
 * Everything else is shown as literal text — React escapes it.
 */
export function AnswerText({
  text,
  onCite,
  activeCitation,
  citations,
}: {
  text: string;
  onCite?: (index: number) => void;
  activeCitation?: number | null;
  /** Only numbers that map to a real citation become chips; anything else stays plain text. */
  citations?: CitationDto[];
}) {
  const knownCitations = citations ? new Map(citations.map((c) => [c.index, c])) : undefined;
  const blocks = toBlocks(text);
  return (
    <div className="flex flex-col gap-2.5 leading-relaxed">
      {blocks.map((b, i) =>
        b.kind === "p" ? (
          <p key={i} className="whitespace-pre-wrap">
            <Inline text={b.lines.join("\n")} onCite={onCite} active={activeCitation} known={knownCitations} />
          </p>
        ) : (
          <ListBlock key={i} ordered={b.kind === "ol"}>
            {b.lines.map((l, j) => (
              <li key={j}>
                <Inline text={l} onCite={onCite} active={activeCitation} known={knownCitations} />
              </li>
            ))}
          </ListBlock>
        ),
      )}
    </div>
  );
}

function ListBlock({ ordered, children }: { ordered: boolean; children: React.ReactNode }) {
  return ordered ? (
    <ol className="list-decimal space-y-1 pl-5">{children}</ol>
  ) : (
    <ul className="list-disc space-y-1 pl-5">{children}</ul>
  );
}

type Block = { kind: "p" | "ul" | "ol"; lines: string[] };

export function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const kind: Block["kind"] | null = ul ? "ul" : ol ? "ol" : line.trim() ? "p" : null;
    const last = blocks[blocks.length - 1];
    if (kind === null) {
      blocks.push({ kind: "p", lines: [] }); // paragraph break marker
      continue;
    }
    const content = ul?.[1] ?? ol?.[1] ?? line;
    if (last && last.kind === kind && (kind !== "p" || last.lines.length > 0)) last.lines.push(content);
    else blocks.push({ kind, lines: [content] });
  }
  return blocks.filter((b) => b.lines.length > 0);
}

function Inline({
  text,
  onCite,
  active,
  known,
}: {
  text: string;
  onCite: ((n: number) => void) | undefined;
  active: number | null | undefined;
  known: Map<number, CitationDto> | undefined;
}) {
  // Split on citation markers and **bold** spans; keep the delimiters.
  const parts = text.split(/(\[\d+\]|\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, i) => {
        const cite = /^\[(\d+)\]$/.exec(part);
        if (cite) {
          const n = Number(cite[1]);
          const citation = known?.get(n);
          if (onCite && (!known || citation)) {
            return (
              <span key={i} className="group/cite relative inline-block">
                <button
                  type="button"
                  onClick={() => onCite(n)}
                  className={cx(
                    "mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded px-1 align-text-top text-[11px] font-semibold transition-colors",
                    active === n ? "bg-brand-600 text-white" : "bg-brand-100 text-brand-700 hover:bg-brand-500 hover:text-white",
                  )}
                  aria-label={`Show source ${n}`}
                >
                  {n}
                </button>
                {citation && <CitationPreview citation={citation} />}
              </span>
            );
          }
          return <Fragment key={i}>{part}</Fragment>;
        }
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return <strong key={i}>{part.slice(2, -2)}</strong>;
        }
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

/** Renders a cited passage; a markdown table becomes a real (escaped) table. */
export function CitedPassage({ text, compact = false }: { text: string; compact?: boolean }) {
  const lines = text.split("\n");
  const isTable = lines.length >= 2 && lines.every((l) => l.trim().startsWith("|"));
  if (!isTable) return compact ? <span className="block whitespace-pre-wrap">{text}</span> : <p className="whitespace-pre-wrap">{text}</p>;

  const cells = (l: string) =>
    l
      .trim()
      .replace(/^\||\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((c) => c.trim().replace(/\\\|/g, "|"));
  const rows = lines.filter((l) => !/^\|\s*:?-{3}/.test(l.trim())).map(cells);
  const [head, ...body] = rows;
  if (compact) {
    // Inline-only markup: this renders inside a <p> (a <table> there is invalid HTML).
    return (
      <>
        {body.map((r, i) => (
          <span key={i} className="block">
            {r.map((c, j) => (
              <span key={j}>
                {j > 0 && <span className="text-slate-400"> · </span>}
                <span className="text-slate-500">{head?.[j]}: </span>
                <span className="font-medium text-slate-800">{c}</span>
              </span>
            ))}
          </span>
        ))}
      </>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr>
            {head?.map((c, i) => (
              <th key={i} className="border border-slate-200 bg-slate-50 px-2 py-1 font-semibold">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className="border border-slate-200 px-2 py-1">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Hover card over a citation number: where it's from and the exact quoted text. */
function CitationPreview({ citation: c }: { citation: CitationDto }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none invisible absolute bottom-full left-1/2 z-30 mb-2 block w-80 -translate-x-1/2 rounded-lg border border-slate-200 bg-white p-3 text-left text-xs font-normal leading-snug text-slate-700 opacity-0 shadow-xl transition-opacity duration-150 group-hover/cite:visible group-hover/cite:opacity-100"
    >
      <span className="mb-1.5 block truncate font-semibold text-slate-900">{c.documentTitle}</span>
      <span className="mb-2 block text-[11px] text-slate-500">
        {[c.page !== null && `Page ${c.page}`, c.section?.split(" > ").pop(), c.superseded && "outdated version"].filter(Boolean).join(" · ")}
      </span>
      <span className="block max-h-40 overflow-hidden border-l-2 border-brand-200 pl-2">
        <CitedPassage text={c.citedText} compact />
      </span>
      <span className="mt-2 block text-[11px] font-medium text-brand-700">Click to open in sources</span>
    </span>
  );
}
