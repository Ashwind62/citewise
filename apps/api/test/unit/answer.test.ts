import { describe, expect, it, vi } from "vitest";

// answer.ts pulls in the env + Anthropic client; these tests exercise only pure helpers.
vi.mock("../../src/providers/claude", () => ({
  anthropic: {},
  FALLBACK_BETA: "x",
  ModelRefusalError: class extends Error {},
  supportsServerFallback: () => false,
}));

const { CitationCollector, finalStatus } = await import("../../src/rag/answer");
const { MarkerParser, splitForCitation, withTableHeader, toSearchResultBlocks } = await import("../../src/rag/prompt");
const { selectContext } = await import("../../src/rag/retrieve");

const chunk = (over: Partial<import("../../src/rag/retrieve").RetrievedChunk> = {}) => ({
  chunkId: "c1",
  documentId: "d1",
  versionId: "v1",
  versionNumber: 1,
  documentTitle: "Handbook",
  kind: "text" as const,
  headingPath: ["Leave"],
  pageStart: 4,
  pageEnd: 4,
  content: "Staff get 20 days. Part-time staff get a pro-rata share.",
  embedText: "",
  fusedScore: 0,
  relevance: 0,
  ...over,
});

/** Feeds text to the parser in arbitrary pieces, like a token stream. */
function stream(parser: InstanceType<typeof MarkerParser>, pieces: string[]): string {
  return pieces.map((p) => parser.push(p)).join("") + parser.flush();
}

describe("MarkerParser", () => {
  it("detects a marker split across many deltas and strips it", () => {
    const p = new MarkerParser();
    expect(stream(p, ["[[", "NOT_", "FOUND", "]]\n", "The documents don't say."])).toBe("The documents don't say.");
    expect(p.status).toBe("not_found");
  });

  it("passes ordinary answers through untouched", () => {
    const p = new MarkerParser();
    expect(stream(p, ["The notice ", "period is 30 days."])).toBe("The notice period is 30 days.");
    expect(p.status).toBe("answered");
  });

  it("does not hold back text that merely starts with a bracket", () => {
    const p = new MarkerParser();
    expect(p.push("[Note] Fees apply.")).toBe("[Note] Fees apply.");
  });

  it("handles PARTIAL and CONFLICT", () => {
    const a = new MarkerParser();
    stream(a, ["[[PARTIAL]] Only part."]);
    expect(a.status).toBe("partial");
    const b = new MarkerParser();
    stream(b, ["  [[CONFLICT]]\nTwo values."]);
    expect(b.status).toBe("conflict");
  });

  it("releases a short incomplete prefix at end of stream", () => {
    const p = new MarkerParser();
    expect(stream(p, ["[["])).toBe("[[");
  });
});

describe("CitationCollector", () => {
  it("numbers citations by first appearance and dedupes repeats", () => {
    const chunks = [chunk({ chunkId: "a" }), chunk({ chunkId: "b", content: "Other text." })];
    const c = new CitationCollector(chunks);
    c.add(1, "Other text.");
    expect(c.takeMarkers()).toBe(" [1]");
    c.add(0, "Staff get 20 days.");
    c.add(1, "Other text.");
    expect(c.takeMarkers()).toBe(" [1][2]");
    expect(c.all().map((x) => [x.index, x.chunk.chunkId])).toEqual([
      [1, "b"],
      [2, "a"],
    ]);
  });

  it("ignores citations to unknown search results", () => {
    const c = new CitationCollector([chunk()]);
    expect(c.add(5, "x")).toBeNull();
    expect(c.all()).toHaveLength(0);
  });

  it("re-attaches the table header to a cited row", () => {
    const table = chunk({ kind: "table", content: "| Plan | Fee |\n| --- | --- |\n| Basic | $10 |\n| Pro | $25 |" });
    const c = new CitationCollector([table]);
    c.add(0, "| Pro | $25 |");
    expect(c.all()[0]!.citedText).toBe("| Plan | Fee |\n| --- | --- |\n| Pro | $25 |");
  });
});

describe("finalStatus", () => {
  it("never presents an uncited answer as trusted", () => {
    expect(finalStatus("answered", 0)).toBe("ungrounded");
    expect(finalStatus("partial", 0)).toBe("ungrounded");
    expect(finalStatus("answered", 2)).toBe("answered");
    expect(finalStatus("not_found", 0)).toBe("not_found");
  });
});

describe("search_result blocks", () => {
  it("splits prose into sentence blocks so citations quote exact sentences", () => {
    expect(splitForCitation(chunk())).toEqual(["Staff get 20 days.", "Part-time staff get a pro-rata share."]);
  });

  it("splits tables into header+separator then one block per row", () => {
    const blocks = splitForCitation(chunk({ kind: "table", content: "Fees:\n| Plan | Fee |\n| --- | --- |\n| Basic | $10 |" }));
    expect(blocks).toEqual(["Fees:", "| Plan | Fee |\n| --- | --- |", "| Basic | $10 |"]);
  });

  it("enables citations and labels each source with document, section and page", () => {
    const [block] = toSearchResultBlocks([chunk()]);
    expect(block).toMatchObject({ type: "search_result", title: "Handbook — Leave — p. 4", citations: { enabled: true } });
  });

  it("withTableHeader leaves prose alone", () => {
    expect(withTableHeader("Some prose.", "Some prose.")).toBe("Some prose.");
  });
});

describe("selectContext", () => {
  const rows = [0, 1, 2, 3].map((i) => ({
    chunk_id: `c${i}`,
    document_id: "d",
    version_id: "v",
    version_number: 1,
    title: "T",
    kind: "text" as const,
    heading_path: [],
    page_start: 1,
    page_end: 1,
    content: i === 3 ? "Duplicate passage." : `Passage ${i}.`,
    embed_text: "",
    token_count: 100,
    score: 0.1,
  }));
  rows.push({ ...rows[3]!, chunk_id: "c4" }); // same text as c3 (overlapping chunk)

  it("keeps relevant passages, drops weak ones and duplicates", () => {
    const ranked = [
      { index: 3, score: 0.9 },
      { index: 4, score: 0.85 },
      { index: 0, score: 0.6 },
      { index: 1, score: 0.1 },
    ];
    const picked = selectContext(rows, ranked, 0.3).map((c) => c.chunkId);
    expect(picked).toEqual(["c3", "c0"]);
  });
});
