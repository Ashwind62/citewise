import { describe, expect, it } from "vitest";
import { condenseOffline, coverage, hashEmbed, rerankOffline, terms } from "../../src/providers/offline";
import { generateAnswerOffline } from "../../src/rag/answer-offline";
import type { RetrievedChunk } from "../../src/rag/retrieve";

const chunk = (over: Partial<RetrievedChunk>): RetrievedChunk => ({
  chunkId: "c",
  documentId: "d",
  versionId: "v",
  versionNumber: 1,
  documentTitle: "Handbook",
  kind: "text",
  headingPath: [],
  pageStart: null,
  pageEnd: null,
  content: "",
  embedText: "",
  fusedScore: 0,
  relevance: 1,
  ...over,
});

const leave = chunk({
  chunkId: "leave",
  headingPath: ["Leave policy"],
  content: "Full-time employees receive 24 days of paid annual leave per year. Unused leave of up to 5 days may be carried over.",
});
const notice = chunk({
  chunkId: "notice",
  kind: "table",
  headingPath: ["Notice periods"],
  content: "| Role level | Notice period | Probation |\n| --- | --- | --- |\n| Associate | 30 days | 3 months |\n| Manager | 60 days | 6 months |",
});

describe("offline demo providers", () => {
  it("scores question-term coverage, ignoring question words and plurals", () => {
    expect(terms("What are the notice periods?")).toEqual(["notic", "period"]);
    expect(terms("leaving")).toEqual(terms("leave"));
    expect(terms("401(k) match")).toEqual(terms("401k matches"));
    expect(coverage("How much annual leave do employees get?", leave.content)).toBe(1);
    expect(coverage("What is the capital of France?", leave.content)).toBe(0);
  });

  it("hashed vectors are unit length and never zero", () => {
    const v = hashEmbed("annual leave", 64);
    expect(Math.hypot(...v)).toBeCloseTo(1);
    expect(Math.hypot(...hashEmbed("the of and", 64))).toBeCloseTo(1);
  });

  it("a question whose key words appear nowhere stays below the gate, even if a common word matches", () => {
    const passages = [
      "Multi-factor authentication is mandatory on every company account.",
      "Northwind Labs is a hybrid company.",
      "Full-time employees receive 25 days of annual leave.",
    ];
    const [top] = rerankOffline("Does the company offer stock options?", passages, 3);
    expect(top!.score).toBeLessThan(0.3);
  });

  it("only real follow-ups borrow the previous question", () => {
    expect(condenseOffline(["How many office days?"], "What is the 401k match?")).toBe("What is the 401k match?");
    expect(condenseOffline(["Hotel limit in London?"], "And for Tokyo?")).toBe("Hotel limit in London? And for Tokyo?");
    expect(condenseOffline(["Stock options?"], "What does it say about leave?")).toBe("What does it say about leave?");
  });

  it("an unrelated question scores 0, so the evidence gate answers not-found", () => {
    const [top] = rerankOffline("Who won the 2022 World Cup?", [leave.content, notice.content], 5);
    expect(top!.score).toBe(0);
  });

  it("answers by quoting the matching table row, with its header attached to the citation", async () => {
    const deltas: string[] = [];
    const r = await generateAnswerOffline({
      chunks: [leave, notice],
      question: "What is the notice period for a manager?",
      signal: new AbortController().signal,
      onStatus: () => undefined,
      onDelta: (t) => deltas.push(t),
    });
    expect(r.status).toBe("answered");
    expect(r.content).toContain("Manager — Notice period: 60 days; Probation: 6 months [1]");
    expect(r.citations).toHaveLength(1); // not the Associate row, which only matches via the header
    expect(r.citations[0]!.chunk.chunkId).toBe("notice");
    expect(r.citations[0]!.citedText).toBe("| Role level | Notice period | Probation |\n| --- | --- | --- |\n| Manager | 60 days | 6 months |");
    expect(deltas.join("")).toBe(r.content + "\n");
  });

  it("quotes that never mention the question's subject are 'partial', not 'answered'", async () => {
    // "Director" is in the documents (a salary row), but the notice rows only list levels.
    const salary = chunk({
      chunkId: "salary",
      kind: "table",
      content: "| Level | Title |\n| --- | --- |\n| L6 | Director |",
    });
    const r = await generateAnswerOffline({
      chunks: [leave, notice, salary],
      question: "What is the notice period for a Director?",
      signal: new AbortController().signal,
      onStatus: () => undefined,
      onDelta: () => undefined,
    });
    expect(r.status).toBe("partial");
  });

  it("a question about something the documents never mention is 'not found', even if its other words match", async () => {
    const company = chunk({
      chunkId: "company",
      content: "This handbook explains how we work at Northwind Labs. Northwind Labs has offices in nine cities.",
    });
    const r = await generateAnswerOffline({
      chunks: [company, leave],
      question: "Who is the CEO of Northwind Labs?",
      signal: new AbortController().signal,
      onStatus: () => undefined,
      onDelta: () => undefined,
    });
    expect(r.status).toBe("not_found");
    expect(r.citations).toEqual([]);
  });
});
