/**
 * The normalized, format-independent representation every parser produces.
 * PDF, DOCX, TXT/MD and vision transcriptions all become a flat list of blocks, so the
 * chunker has exactly one input shape to get right.
 */
export type BlockSource = "text" | "vision";

interface BlockBase {
  /** 1-based page number; null for formats without pages (DOCX, TXT, MD). */
  page: number | null;
  source: BlockSource;
}

export interface HeadingBlock extends BlockBase {
  type: "heading";
  /** 1 = most prominent. */
  level: number;
  text: string;
}

export interface ParagraphBlock extends BlockBase {
  type: "paragraph";
  text: string;
}

export interface TableBlock extends BlockBase {
  type: "table";
  /** rows[0] is treated as the header row. Every row has the same number of cells. */
  rows: string[][];
}

export type Block = HeadingBlock | ParagraphBlock | TableBlock;

export interface ParsedDocument {
  blocks: Block[];
  /** Null for formats without pages. */
  pageCount: number | null;
  /** Pages whose text came from the vision fallback. */
  transcribedPages: number[];
  /** Pages with no usable text that could not be transcribed (cap reached / provider failure). */
  unreadablePages: number[];
}

/** Collapse whitespace and strip control characters that break prompts and indexes. */
export function cleanText(s: string): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/ /g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Pads ragged rows so every row has the same width. */
export function normalizeRows(rows: string[][]): string[][] {
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r.map(cleanText), ...Array<string>(width - r.length).fill("")]);
}

/** GitHub-flavored markdown table. LLMs read this format reliably, row/column relations intact. */
export function tableToMarkdown(rows: string[][]): string {
  if (rows.length === 0) return "";
  const esc = (c: string) => c.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
  const [header, ...body] = rows as [string[], ...string[][]];
  const line = (r: string[]) => `| ${r.map(esc).join(" | ")} |`;
  return [line(header), `| ${header.map(() => "---").join(" | ")} |`, ...body.map(line)].join("\n");
}
