/**
 * PDF layout analysis: positioned text fragments -> headings, paragraphs and TABLES.
 *
 * Why this exists (R4: "long PDFs full of tables"): naive PDF text extraction emits a table as
 * a stream of numbers with no row/column structure, so "What was Q3 revenue in APAC?" retrieves
 * a soup of digits. We rebuild the grid from glyph positions instead.
 *
 * Pure functions only — pdf.js is used by pdf.ts to produce `TextFragment`s; everything here is
 * deterministic and unit-tested with synthetic pages.
 *
 * Coordinates: x grows right, y grows DOWN (top of page = 0). pdf.js reports PDF user space
 * where y grows UP, so pdf.ts flips it before calling in here.
 */
import { cleanText, type Block } from "../blocks";

export interface TextFragment {
  text: string;
  x: number;
  /** Baseline y, top-down. */
  y: number;
  width: number;
  fontSize: number;
}

export interface PageText {
  page: number;
  width: number;
  height: number;
  fragments: TextFragment[];
}

interface Cell {
  x0: number;
  x1: number;
  text: string;
}

export interface Line {
  y: number;
  fontSize: number;
  cells: Cell[];
  text: string;
}

// ------------------------------------------------------------------ lines & cells

/** Groups fragments into visual lines, and splits each line into cells at wide horizontal gaps. */
export function buildLines(fragments: TextFragment[]): Line[] {
  const frags = fragments
    .filter((f) => f.text.trim().length > 0 && f.fontSize > 0)
    .sort((a, b) => a.y - b.y || a.x - b.x);

  const rawLines: TextFragment[][] = [];
  for (const f of frags) {
    const current = rawLines[rawLines.length - 1];
    const ref = current?.[0];
    // Same line if baselines are within ~half a font height (handles sub/superscripts, mixed fonts).
    if (current && ref && Math.abs(f.y - ref.y) <= 0.5 * Math.min(f.fontSize, ref.fontSize)) {
      current.push(f);
    } else {
      rawLines.push([f]);
    }
  }

  return rawLines.map((lineFrags) => {
    lineFrags.sort((a, b) => a.x - b.x);
    const fontSize = median(lineFrags.map((f) => f.fontSize));
    const cells: Cell[] = [];
    let cur: Cell | undefined;
    let prevEnd = -Infinity;
    for (const f of lineFrags) {
      const gap = f.x - prevEnd;
      // A gap wider than ~1.2 em can't be an inter-word space: it separates table cells
      // (or columns). Normal word spacing is ~0.25-0.35 em.
      if (!cur || gap > 1.2 * fontSize) {
        cur = { x0: f.x, x1: f.x + f.width, text: f.text };
        cells.push(cur);
      } else {
        const needsSpace = gap > 0.15 * fontSize && !cur.text.endsWith(" ") && !f.text.startsWith(" ");
        cur.text += (needsSpace ? " " : "") + f.text;
        cur.x1 = Math.max(cur.x1, f.x + f.width);
      }
      prevEnd = Math.max(prevEnd, f.x + f.width);
    }
    for (const c of cells) c.text = cleanText(c.text);
    const nonEmpty = cells.filter((c) => c.text.length > 0);
    return {
      y: median(lineFrags.map((f) => f.y)),
      fontSize,
      cells: nonEmpty,
      text: nonEmpty.map((c) => c.text).join("  "),
    };
  }).filter((l) => l.cells.length > 0);
}

// ------------------------------------------------------------------ running headers / footers

const normalizeForRepeat = (s: string) => s.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
const PAGE_NUMBER_RE = /^(page\s*)?#(\s*(of|\/)\s*#)?$/i;

/**
 * Returns, per page, the set of line indexes that are running headers/footers or page numbers.
 * A line in the top/bottom 8% of the page counts as boilerplate if (normalized, digits masked)
 * it appears on at least half the pages (min 3), or if it is just a page number.
 */
export function findBoilerplate(pages: { page: PageText; lines: Line[] }[]): Set<number>[] {
  const isMargin = (l: Line, p: PageText) => l.y < p.height * 0.08 || l.y > p.height * 0.92;
  const counts = new Map<string, number>();
  for (const { page, lines } of pages) {
    const seen = new Set<string>();
    for (const l of lines) if (isMargin(l, page)) seen.add(normalizeForRepeat(l.text));
    for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  return pages.map(({ page, lines }) => {
    const drop = new Set<number>();
    lines.forEach((l, i) => {
      if (!isMargin(l, page)) return;
      const key = normalizeForRepeat(l.text);
      if (PAGE_NUMBER_RE.test(key) || (pages.length >= 3 && (counts.get(key) ?? 0) >= threshold)) drop.add(i);
    });
    return drop;
  });
}

// ------------------------------------------------------------------ tables

interface TableRegion {
  start: number;
  end: number; // exclusive
  rows: string[][];
}

/** Horizontal intervals covered by cells; the empty space between them separates columns. */
function columnIntervals(lines: Line[]): [number, number][] {
  const spans = lines.flatMap((l) => l.cells.map((c) => [c.x0, c.x1] as [number, number])).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

function assignColumn(cell: Cell, cols: [number, number][]): number {
  const center = (cell.x0 + cell.x1) / 2;
  let best = 0;
  let bestDist = Infinity;
  cols.forEach(([a, b], i) => {
    const d = center < a ? a - center : center > b ? center - b : 0;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

/**
 * Tries to read lines[start..end) as a table. Column boundaries come from the "whitespace
 * rivers" of the body rows (works for left-, right- and center-aligned cells). Header cells that
 * span several columns are excluded from the boundary computation and assigned by their center.
 */
function readTable(lines: Line[]): string[][] | null {
  const cellCounts = lines.map((l) => l.cells.length);
  const modeCount = mode(cellCounts.filter((c) => c >= 2));
  if (modeCount === undefined) return null;
  const body = lines.filter((l) => l.cells.length === modeCount);
  if (body.length < 2) return null;

  const cols = columnIntervals(body);
  if (cols.length < 2) return null;

  const rows: string[][] = [];
  for (const line of lines) {
    const row = Array<string>(cols.length).fill("");
    for (const cell of line.cells) {
      const c = assignColumn(cell, cols);
      row[c] = row[c] ? `${row[c]} ${cell.text}` : cell.text;
    }
    const prev = rows[rows.length - 1];
    // A wrapped cell continues on the next visual line with the first column empty:
    // merge it into the row above instead of creating a bogus row.
    if (prev && row[0] === "" && line.cells.length < modeCount) {
      row.forEach((v, i) => {
        if (v) prev[i] = prev[i] ? `${prev[i]} ${v}` : v;
      });
    } else {
      rows.push(row);
    }
  }
  return rows.length >= 2 ? rows : null;
}

/**
 * Finds runs of consecutive multi-cell lines that form a table. Rejects two-column prose
 * (each "cell" a long sentence fragment), which otherwise looks exactly like a 2-column table.
 */
export function detectTables(lines: Line[]): TableRegion[] {
  const regions: TableRegion[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.cells.length < 2) {
      i++;
      continue;
    }
    const closeEnough = (a: Line, b: Line) => b.y - a.y <= 2.5 * Math.max(a.fontSize, b.fontSize);
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j]!;
      if (!closeEnough(lines[j - 1]!, line)) break; // vertical break ends the table
      if (line.cells.length >= 2) {
        j++;
        continue;
      }
      // Single-cell lines inside a table are wrapped cell text. Accept up to 3 of them, but only
      // if another multi-cell row follows closely; otherwise the table has ended.
      let k = j;
      while (k < lines.length && k - j < 3 && lines[k]!.cells.length < 2 && closeEnough(lines[k - 1]!, lines[k]!)) k++;
      if (k < lines.length && lines[k]!.cells.length >= 2 && closeEnough(lines[k - 1]!, lines[k]!)) {
        j = k;
      } else {
        break;
      }
    }
    const run = lines.slice(i, j);
    const multi = run.filter((l) => l.cells.length >= 2);
    const avgCellLen = mean(multi.flatMap((l) => l.cells.map((c) => c.text.length)));
    const looksLikeColumnsOfProse = multi.length > 0 && multi.every((l) => l.cells.length === 2) && avgCellLen > 35;

    const rows = multi.length >= 3 && !looksLikeColumnsOfProse ? readTable(run) : null;
    if (rows) regions.push({ start: i, end: j, rows });
    i = j;
  }
  return regions;
}

// ------------------------------------------------------------------ paragraphs & headings

const LIST_ITEM_RE = /^(•|●|◦|–|-|\*|\(?[0-9ivxlcdm]{1,4}[.)]|\(?[a-z][.)])\s+/i;

function linesToBlocks(lines: Line[], page: number, bodyFontSize: number): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let paraFont = 0;
  let lastY = -Infinity;

  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", text: cleanText(para.join(" ")), page, source: "text" });
    para = [];
  };

  for (const line of lines) {
    // Multi-column prose: read the cells as separate text fragments in left-to-right order.
    const text = line.cells.map((c) => c.text).join(" ");
    const isHeading =
      line.fontSize >= bodyFontSize * 1.2 && text.length <= 150 && !/[.;,]$/.test(text) && /[A-Za-z]/.test(text);

    if (isHeading) {
      flush();
      const ratio = line.fontSize / bodyFontSize;
      const level = ratio >= 1.8 ? 1 : ratio >= 1.45 ? 2 : 3;
      const prev = blocks[blocks.length - 1];
      // A heading that wraps onto two lines arrives as two heading lines of the same size.
      if (prev?.type === "heading" && prev.level === level && line.y - lastY < 1.6 * line.fontSize) {
        prev.text = cleanText(`${prev.text} ${text}`);
      } else {
        blocks.push({ type: "heading", level, text, page, source: "text" });
      }
      lastY = line.y;
      continue;
    }

    const gap = line.y - lastY;
    const newParagraph =
      para.length === 0 ||
      gap > 1.7 * line.fontSize || // blank line between paragraphs
      Math.abs(line.fontSize - paraFont) > 0.5 || // font change
      LIST_ITEM_RE.test(text); // each list item stands alone
    if (newParagraph) {
      flush();
      paraFont = line.fontSize;
    }
    const last = para[para.length - 1];
    if (last && /[A-Za-z]-$/.test(last) && /^[a-z]/.test(text)) {
      para[para.length - 1] = last.slice(0, -1) + text; // re-join hyphenated word
    } else {
      para.push(text);
    }
    lastY = line.y;
  }
  flush();
  return blocks;
}

// ------------------------------------------------------------------ public entry

export interface PageLayout {
  page: number;
  blocks: Block[];
  /** Characters of real text on the page — used to detect scanned/empty pages. */
  charCount: number;
  /** Share of characters that are replacement/private-use glyphs (broken font encodings). */
  garbledRatio: number;
}

export function layoutPages(pages: PageText[]): PageLayout[] {
  const withLines = pages.map((page) => ({ page, lines: buildLines(page.fragments) }));
  const boilerplate = findBoilerplate(withLines);
  const bodyFontSize = median(withLines.flatMap(({ lines }) => lines.map((l) => l.fontSize))) || 10;

  return withLines.map(({ page, lines }, idx) => {
    const kept = lines.filter((_, i) => !boilerplate[idx]!.has(i));
    const blocks: Block[] = [];
    let cursor = 0;
    for (const region of detectTables(kept)) {
      blocks.push(...linesToBlocks(kept.slice(cursor, region.start), page.page, bodyFontSize));
      blocks.push({ type: "table", rows: region.rows, page: page.page, source: "text" });
      cursor = region.end;
    }
    blocks.push(...linesToBlocks(kept.slice(cursor), page.page, bodyFontSize));

    const allText = kept.map((l) => l.text).join("");
    const garbled = (allText.match(/[�-]/g) ?? []).length;
    return {
      page: page.page,
      blocks,
      charCount: allText.replace(/\s/g, "").length,
      garbledRatio: allText.length ? garbled / allText.length : 0,
    };
  });
}

// ------------------------------------------------------------------ small stats helpers

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}
function mode(xs: number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: number | undefined;
  let bestCount = 0;
  for (const [x, c] of counts) if (c > bestCount || (c === bestCount && best !== undefined && x > best)) [best, bestCount] = [x, c];
  return best;
}
