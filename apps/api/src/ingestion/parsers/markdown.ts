import { cleanText, normalizeRows, type Block, type BlockSource } from "../blocks";

// GFM delimiter row: cells of one or more hyphens with optional alignment colons (`:-:` is valid).
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const LIST_RE = /^\s*([-*+]|\d+[.)])\s+/;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  // Split on unescaped pipes.
  return s.split(/(?<!\\)\|/).map((c) => cleanText(c.replace(/\\\|/g, "|")));
}

/**
 * Markdown / plain text -> blocks. Used for .md and .txt uploads, for DOCX (after HTML
 * conversion produces markdown-like structure) and for vision transcriptions of PDF pages.
 * Recognizes ATX headings, GFM pipe tables, list items and blank-line separated paragraphs.
 */
export function markdownToBlocks(input: string, page: number | null, source: BlockSource = "text"): Block[] {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];

  const flush = () => {
    const text = cleanText(para.join(" "));
    if (text) blocks.push({ type: "paragraph", text, page, source });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1];

    // Pipe table: a row line followed by a separator line.
    if (line.includes("|") && next !== undefined && TABLE_SEPARATOR_RE.test(next)) {
      flush();
      const rows = [splitRow(line)];
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim() !== "") {
        rows.push(splitRow(lines[i]!));
        i++;
      }
      i--; // loop increment
      blocks.push({ type: "table", rows: normalizeRows(rows), page, source });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: heading[1]!.length, text: cleanText(heading[2]!), page, source });
      continue;
    }

    if (line.trim() === "") {
      flush();
      continue;
    }
    if (LIST_RE.test(line)) flush(); // each list item is its own paragraph
    para.push(line.trim());
  }
  flush();
  return blocks;
}
