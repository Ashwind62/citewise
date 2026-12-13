import { describe, expect, it } from "vitest";
import type { Block } from "../../src/ingestion/blocks";
import { buildEmbedText, chunkBlocks, estimateTokens, splitSentences } from "../../src/ingestion/chunker";
import { markdownToBlocks } from "../../src/ingestion/parsers/markdown";

const para = (text: string, page: number | null = 1): Block => ({ type: "paragraph", text, page, source: "text" });
const heading = (text: string, level = 1, page: number | null = 1): Block => ({ type: "heading", text, level, page, source: "text" });
const sentence = (i: number) => `Sentence number ${i} talks about the policy in some detail here.`;

describe("chunkBlocks", () => {
  it("never crosses a heading boundary and records the section path", () => {
    const chunks = chunkBlocks([heading("Leave"), heading("Sick leave", 2), para("Ten days."), heading("Pay"), para("Monthly.")]);
    expect(chunks.map((c) => [c.headingPath, c.content])).toEqual([
      [["Leave", "Sick leave"], "Ten days."],
      [["Pay"], "Monthly."],
    ]);
  });

  it("splits long sections at sentence boundaries with overlap, within size limits", () => {
    const text = Array.from({ length: 120 }, (_, i) => sentence(i)).join(" ");
    const chunks = chunkBlocks([para(text)], { targetTokens: 200, maxTokens: 300, overlapTokens: 40 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.tokenCount).toBeLessThanOrEqual(300);
      expect(c.content).toMatch(/^Sentence number \d+ .*here\.$/); // starts and ends on sentence boundaries
    }
    // Overlap: chunk N+1 opens with sentences from the end of chunk N (bounded by overlapTokens).
    for (let n = 0; n + 1 < chunks.length; n++) {
      const firstOfNext = chunks[n + 1]!.content.split(/(?<=\.)\s/)[0]!;
      expect(chunks[n]!.content).toContain(firstOfNext);
    }
    // Every sentence is somewhere.
    for (let i = 0; i < 120; i++) expect(chunks.some((c) => c.content.includes(`number ${i} `))).toBe(true);
  });

  it("keeps a small table whole, with its caption", () => {
    const chunks = chunkBlocks([
      para("Table 4: Fees by plan.", 3),
      { type: "table", rows: [["Plan", "Fee"], ["Basic", "$10"], ["Pro", "$25"]], page: 3, source: "text" },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.kind).toBe("table");
    expect(chunks[0]!.content).toContain("Table 4: Fees by plan.");
    expect(chunks[0]!.content).toContain("| Pro | $25 |");
    expect(chunks[0]!.pageStart).toBe(3);
  });

  it("splits a big table by rows and repeats the header in every piece", () => {
    const rows = [["Region", "Quarter", "Revenue"], ...Array.from({ length: 300 }, (_, i) => [`Region ${i}`, "Q3", `${i * 7}`])];
    const chunks = chunkBlocks([{ type: "table", rows, page: 12, source: "text" }], {
      targetTokens: 300,
      maxTokens: 500,
      overlapTokens: 50,
    });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.kind).toBe("table");
      expect(c.content.startsWith("| Region | Quarter | Revenue |\n| --- | --- | --- |")).toBe(true);
      expect(c.tokenCount).toBeLessThanOrEqual(500);
    }
    // No row lost, none duplicated.
    const dataRows = chunks.flatMap((c) => c.content.split("\n").slice(2));
    expect(dataRows).toHaveLength(300);
  });

  it("marks chunks from vision transcription", () => {
    const chunks = chunkBlocks([{ type: "paragraph", text: "Scanned text.", page: 2, source: "vision" }]);
    expect(chunks[0]!.kind).toBe("transcribed");
  });

  it("tracks page ranges across pages", () => {
    const chunks = chunkBlocks([para("First part.", 4), para("Second part.", 5)]);
    expect(chunks[0]).toMatchObject({ pageStart: 4, pageEnd: 5 });
  });
});

describe("buildEmbedText", () => {
  it("prefixes document, section and page context", () => {
    const [c] = chunkBlocks([heading("Termination"), heading("Notice", 2, 7), para("Thirty days written notice.", 7)]);
    expect(buildEmbedText("Master Services Agreement", c!)).toBe(
      "Document: Master Services Agreement\nSection: Termination > Notice\nPage: 7\n\nThirty days written notice.",
    );
  });
});

describe("markdownToBlocks", () => {
  it("parses headings, pipe tables (with escaped pipes) and paragraphs", () => {
    const blocks = markdownToBlocks(
      ["# Title", "", "Intro line one", "continues here.", "", "| A | B |", "|---|:--:|", "| 1 | x \\| y |", "", "- item"].join("\n"),
      null,
    );
    expect(blocks).toEqual([
      { type: "heading", level: 1, text: "Title", page: null, source: "text" },
      { type: "paragraph", text: "Intro line one continues here.", page: null, source: "text" },
      { type: "table", rows: [["A", "B"], ["1", "x | y"]], page: null, source: "text" },
      { type: "paragraph", text: "- item", page: null, source: "text" },
    ]);
  });
});

it("estimateTokens is roughly chars/4", () => {
  expect(estimateTokens("a".repeat(400))).toBe(100);
});

describe("splitSentences", () => {
  it("never drops text, including decimals and abbreviations", () => {
    const samples = [
      "Project Bluefin launches on 14 March with a budget of 2.4 million euros. The sponsor is the CFO.",
      "Version 1.2.3 ships today! Is it ready? Yes (mostly). Fees are $3.50/mo.",
      "Use e.g. the portal. Then stop",
      "No punctuation at all",
    ];
    for (const s of samples) {
      expect(splitSentences(s).join(" ")).toBe(s.replace(/\s+/g, " ").trim());
    }
    expect(splitSentences(samples[0]!)).toEqual([
      "Project Bluefin launches on 14 March with a budget of 2.4 million euros.",
      "The sponsor is the CFO.",
    ]);
  });
});
