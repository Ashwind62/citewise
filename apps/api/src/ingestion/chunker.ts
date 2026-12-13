/**
 * Structure-aware chunking.
 *
 * Rules (each one fixes a concrete RAG failure):
 *  1. Chunks never cross a heading boundary — a chunk is about one section.
 *  2. Sentences are never split; prose chunks overlap by a sentence or two when a section is
 *     too long for one chunk, so a fact on the boundary is still retrievable with context.
 *  3. Tables are never split mid-row. A table too big for one chunk is split into row groups
 *     and EVERY group repeats the header row, so "312" still knows it is "Q3 revenue, APAC".
 *  4. A short caption right before a table ("Table 4: Fees") travels with the table.
 *  5. Every chunk remembers its section path and page range — that is what citations show.
 *
 * Token counts are estimated (≈4 chars/token for English). Exactness doesn't matter here: the
 * targets only need to keep chunks focused and well under the embedding model's input limit.
 */
import { tableToMarkdown, type Block } from "./blocks";

export interface Chunk {
  ordinal: number;
  kind: "text" | "table" | "transcribed";
  headingPath: string[];
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  tokenCount: number;
}

export interface ChunkOptions {
  targetTokens: number;
  maxTokens: number;
  overlapTokens: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { targetTokens: 450, maxTokens: 750, overlapTokens: 70 };

export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/** Sentence end: terminal punctuation (plus closing quotes/brackets) followed by whitespace or the end. */
const SENTENCE_END = /[.!?]+["'\u201d\u2019)\]]*(?=\s|$)/g;

/**
 * Splits prose into sentences by cutting at sentence ends. It only ever cuts, so no text can be
 * lost: joining the result with spaces gives back the input (whitespace normalised). A "." inside
 * "2.4" or "v1.2" is not followed by whitespace, so it is not an end.
 */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence) out.push(sentence);
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out.length ? out : [text];
}

interface Piece {
  text: string;
  page: number | null;
  vision: boolean;
}

export function chunkBlocks(blocks: Block[], options: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const { targetTokens, maxTokens, overlapTokens } = options;
  const chunks: Chunk[] = [];
  const headingStack: { level: number; text: string }[] = [];
  let buffer: Piece[] = [];
  /** How many leading pieces of `buffer` are overlap carried from the previous chunk. */
  let carried = 0;

  const headingPath = () => headingStack.map((h) => h.text);

  const emit = (pieces: Piece[], kind: Chunk["kind"] | null) => {
    const content = pieces.map((p) => p.text).join(kind === "table" ? "\n\n" : " ").trim();
    if (!content) return;
    const pages = pieces.map((p) => p.page).filter((p): p is number => p !== null);
    const vision = pieces.some((p) => p.vision);
    chunks.push({
      ordinal: chunks.length,
      kind: vision ? "transcribed" : (kind ?? "text"),
      headingPath: headingPath(),
      pageStart: pages.length ? Math.min(...pages) : null,
      pageEnd: pages.length ? Math.max(...pages) : null,
      content,
      tokenCount: estimateTokens(content),
    });
  };

  const bufferTokens = () => estimateTokens(buffer.map((p) => p.text).join(" "));

  /** Emits the buffer; when `carryOverlap`, the tail sentences seed the next chunk. */
  const flushText = (carryOverlap: boolean) => {
    // Nothing new since the last chunk (only carried overlap): emitting would duplicate it.
    if (buffer.length <= carried) {
      buffer = [];
      carried = 0;
      return;
    }
    emit(buffer, "text");
    if (!carryOverlap) {
      buffer = [];
      carried = 0;
      return;
    }
    const carry: Piece[] = [];
    let tokens = 0;
    for (let i = buffer.length - 1; i >= 0; i--) {
      const t = estimateTokens(buffer[i]!.text);
      if (tokens + t > overlapTokens) break;
      carry.unshift(buffer[i]!);
      tokens += t;
    }
    // Never carry the whole buffer (would duplicate the chunk forever).
    buffer = carry.length < buffer.length ? carry : [];
    carried = buffer.length;
  };

  const addSentence = (piece: Piece) => {
    const t = estimateTokens(piece.text);
    if (buffer.length > 0 && bufferTokens() + t > targetTokens) flushText(true);
    if (t > maxTokens) {
      // A single "sentence" longer than a chunk (no punctuation, e.g. a giant list): hard-wrap it.
      const size = maxTokens * 4;
      for (let i = 0; i < piece.text.length; i += size) {
        emit([{ ...piece, text: piece.text.slice(i, i + size) }], "text");
      }
      return;
    }
    buffer.push(piece);
  };

  const addTable = (block: Extract<Block, { type: "table" }>) => {
    const vision = block.source === "vision";
    // Rule 4: a short lead-in paragraph becomes the table's caption.
    let caption: Piece[] = [];
    if (buffer.length > carried && bufferTokens() <= 60) {
      caption = buffer.slice(carried);
      buffer = [];
      carried = 0;
    } else {
      flushText(false);
    }

    const [header, ...body] = block.rows;
    if (!header) return;
    const whole = tableToMarkdown(block.rows);
    const captionTokens = estimateTokens(caption.map((c) => c.text).join(" "));
    if (estimateTokens(whole) + captionTokens <= maxTokens) {
      emit([...caption, { text: whole, page: block.page, vision }], "table");
      return;
    }

    // Rule 3: split into row groups, each repeating the header.
    const headerTokens = estimateTokens(tableToMarkdown([header]));
    let group: string[][] = [];
    let groupTokens = headerTokens + captionTokens;
    const flushGroup = () => {
      if (group.length === 0) return;
      emit([...caption, { text: tableToMarkdown([header, ...group]), page: block.page, vision }], "table");
      group = [];
      groupTokens = headerTokens + captionTokens;
    };
    for (const row of body) {
      const rowTokens = estimateTokens(tableToMarkdown([row])) / 2; // tableToMarkdown adds a separator line
      if (group.length > 0 && groupTokens + rowTokens > targetTokens) flushGroup();
      group.push(row);
      groupTokens += rowTokens;
    }
    flushGroup();
  };

  for (const [i, block] of blocks.entries()) {
    switch (block.type) {
      case "heading": {
        flushText(false); // Rule 1
        while (headingStack.length && headingStack[headingStack.length - 1]!.level >= block.level) headingStack.pop();
        headingStack.push({ level: block.level, text: block.text });
        break;
      }
      case "paragraph":
        if (blocks[i + 1]?.type === "table" && estimateTokens(block.text) <= 40) {
          // Rule 4: a short line right before a table is its caption ("Table 4. Daily travel limits"),
          // even when a long paragraph precedes it: end that text chunk here so the caption (kept
          // whole, not sentence-split) travels with the table and says what its numbers mean.
          flushText(false);
          buffer = [{ text: block.text, page: block.page, vision: block.source === "vision" }];
          carried = 0;
          break;
        }
        for (const s of splitSentences(block.text)) {
          addSentence({ text: s, page: block.page, vision: block.source === "vision" });
        }
        break;
      case "table":
        addTable(block);
        break;
    }
  }
  flushText(false);

  return mergeTinyChunks(chunks, maxTokens);
}

/** A 1-sentence leftover at the end of a section is merged into the previous chunk of that section. */
function mergeTinyChunks(chunks: Chunk[], maxTokens: number): Chunk[] {
  const out: Chunk[] = [];
  for (const c of chunks) {
    const prev = out[out.length - 1];
    if (
      prev &&
      c.kind === "text" &&
      prev.kind === "text" &&
      c.tokenCount < 40 &&
      prev.tokenCount + c.tokenCount <= maxTokens &&
      prev.headingPath.join("\u0000") === c.headingPath.join("\u0000")
    ) {
      // Overlap means the tiny chunk may already be at the end of prev.
      if (!prev.content.endsWith(c.content)) prev.content = `${prev.content} ${c.content}`;
      prev.tokenCount = estimateTokens(prev.content);
      prev.pageEnd = c.pageEnd ?? prev.pageEnd;
      prev.pageStart = prev.pageStart ?? c.pageStart;
      continue;
    }
    out.push({ ...c, ordinal: out.length });
  }
  return out;
}

/**
 * What gets embedded and keyword-indexed: the chunk plus where it sits. "The notice period is
 * 30 days" alone doesn't say WHAT notice period; with "Section: Termination > Notice" it does.
 */
export function buildEmbedText(documentTitle: string, chunk: Chunk): string {
  const lines = [`Document: ${documentTitle}`];
  if (chunk.headingPath.length) lines.push(`Section: ${chunk.headingPath.join(" > ")}`);
  if (chunk.pageStart !== null) {
    lines.push(chunk.pageStart === chunk.pageEnd ? `Page: ${chunk.pageStart}` : `Pages: ${chunk.pageStart}-${chunk.pageEnd}`);
  }
  return `${lines.join("\n")}\n\n${chunk.content}`;
}
