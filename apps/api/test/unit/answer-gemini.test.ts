import { afterEach, describe, expect, it, vi } from "vitest";
import { generateAnswerGemini, verifyQuote } from "../../src/rag/answer-gemini";
import type { RetrievedChunk } from "../../src/rag/retrieve";

const chunk = (over: Partial<RetrievedChunk>): RetrievedChunk => ({
  chunkId: "c",
  documentId: "d",
  versionId: "v",
  versionNumber: 1,
  documentTitle: "Handbook",
  kind: "text",
  headingPath: [],
  pageStart: 3,
  pageEnd: 3,
  content: "",
  embedText: "",
  fusedScore: 0,
  relevance: 1,
  ...over,
});

const leave = chunk({
  chunkId: "leave",
  content: "Full-time employees receive 25 days of paid annual leave per year. Up to 5 days may be carried over.",
});
const travel = chunk({
  chunkId: "travel",
  kind: "table",
  content: "| City tier | Hotel per night |\n| --- | --- |\n| Tier 1 (London) | $350 |\n| Tier 2 (Berlin) | $250 |",
});

/** Make the next Gemini call return this JSON as the model's answer. */
function geminiReplies(reply: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ),
  );
}

const ask = (chunks: RetrievedChunk[]) =>
  generateAnswerGemini({
    chunks,
    question: "q",
    previousQuestions: [],
    signal: new AbortController().signal,
    onStatus: () => undefined,
    onDelta: () => undefined,
  });

afterEach(() => vi.unstubAllGlobals());

describe("Gemini answers: citations are verified, not trusted", () => {
  it("keeps a sentence whose quote really is in the passage, and numbers its citation", async () => {
    geminiReplies({
      status: "answered",
      sentences: [{ text: "Employees get 25 days of annual leave.", citations: [{ passage: 1, quote: "receive 25 days of paid annual leave" }] }],
    });
    const r = await ask([leave]);
    expect(r.status).toBe("answered");
    expect(r.content).toBe("Employees get 25 days of annual leave. [1]");
    expect(r.citations).toHaveLength(1);
    expect(r.citations[0]!.chunk.chunkId).toBe("leave");
  });

  it("drops a sentence with an invented quote and downgrades the answer to partial", async () => {
    geminiReplies({
      status: "answered",
      sentences: [
        { text: "Employees get 25 days.", citations: [{ passage: 1, quote: "25 days of paid annual leave" }] },
        { text: "Leave can be cashed out.", citations: [{ passage: 1, quote: "unused leave is paid out in cash" }] },
      ],
    });
    const r = await ask([leave]);
    expect(r.status).toBe("partial");
    expect(r.content).not.toContain("cashed out");
  });

  it("an answer with no verifiable quote is ungrounded, never answered", async () => {
    geminiReplies({
      status: "answered",
      sentences: [{ text: "The CEO is Jane Doe.", citations: [{ passage: 1, quote: "Jane Doe is the CEO" }] }],
    });
    const r = await ask([leave]);
    expect(r.status).toBe("ungrounded");
    expect(r.citations).toEqual([]);
  });

  it("ignores citations to passages it was never given", async () => {
    geminiReplies({
      status: "answered",
      sentences: [{ text: "25 days.", citations: [{ passage: 7, quote: "receive 25 days of paid annual leave" }] }],
    });
    const r = await ask([leave]);
    expect(r.status).toBe("ungrounded");
  });

  it("matches a table row despite pipe and spacing differences, and shows the document's own row", async () => {
    geminiReplies({
      status: "answered",
      sentences: [{ text: "London's limit is $350 per night.", citations: [{ passage: 1, quote: "Tier 1 (London)  $350" }] }],
    });
    const r = await ask([travel]);
    expect(r.status).toBe("answered");
    expect(r.citations[0]!.citedText).toContain("| Tier 1 (London) | $350 |");
    expect(r.citations[0]!.citedText).toContain("Hotel per night"); // header re-attached
  });

  it("not_found carries no citations", async () => {
    geminiReplies({ status: "not_found", sentences: [{ text: "The documents don't cover stock options.", citations: [] }] });
    const r = await ask([leave]);
    expect(r.status).toBe("not_found");
    expect(r.citations).toEqual([]);
  });

  it("output that is not valid JSON is treated as not found, not shown", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Sure! The answer is 42" }] }, finishReason: "STOP" }] }), { status: 200 })),
    );
    const r = await ask([leave]);
    expect(r.status).toBe("not_found");
    expect(r.content).not.toContain("42");
  });

  it("verifyQuote rejects tiny quotes that would match anything", () => {
    expect(verifyQuote(leave, "the")).toBeNull();
  });
});
