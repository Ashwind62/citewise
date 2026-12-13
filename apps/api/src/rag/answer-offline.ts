/**
 * OFFLINE DEMO MODE answers: no model writes anything. The answer is the passages' own
 * sentences / table rows that best match the question, each cited through the same
 * CitationCollector as live answers — so every word shown is verifiably from the document.
 */
import type { AnswerStatus } from "@citewise/shared";
import { env } from "../config/env";
import { WeightedCoverage, terms } from "../providers/offline";
import { CitationCollector, finalStatus, type AnswerResult } from "./answer";
import { splitForCitation } from "./prompt";
import type { RetrievedChunk } from "./retrieve";

const MAX_QUOTES = 3;

interface Candidate {
  chunkIndex: number;
  text: string;
  score: number;
  header: string | null;
}

/** "| Manager | 60 days | 6 months |" + header -> "Manager — Notice period: 60 days; Probation: 6 months" */
function describeRow(row: string, header: string | null): string {
  const cells = (l: string) =>
    l
      .trim()
      .replace(/^\||\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((c) => c.trim());
  const values = cells(row);
  const names = header ? cells(header.split("\n")[0]!) : [];
  if (names.length !== values.length || values.length < 2) return values.join(" · ");
  return `${values[0]} — ${values
    .slice(1)
    .map((v, i) => `${names[i + 1]}: ${v}`)
    .join("; ")}`;
}

export async function generateAnswerOffline(opts: {
  chunks: RetrievedChunk[];
  question: string;
  signal: AbortSignal;
  onStatus: (status: AnswerStatus) => void;
  onDelta: (text: string) => void;
}): Promise<AnswerResult> {
  const { chunks, question, signal, onStatus, onDelta } = opts;

  // Every sentence / table row of the retrieved passages, with the text it should be judged by:
  // a table row is judged together with its header row and caption ("Salary bands", "Notice").
  const blocks: { chunkIndex: number; text: string; header: string | null; judged: string; context: string }[] = [];
  chunks.forEach((c, chunkIndex) => {
    let header: string | null = null;
    let caption = "";
    for (const block of splitForCitation(c)) {
      if (/^\|[^\n]*\n\|\s*-{3}/.test(block)) {
        header = block;
        continue;
      }
      const isRow = block.startsWith("|");
      if (!isRow) caption = block; // the latest prose line before a table is usually its caption
      blocks.push({
        chunkIndex,
        text: block,
        header: isRow ? header : null,
        judged: isRow && header ? `${caption}\n${header}\n${block}` : block,
        context: c.headingPath.join(" "),
      });
    }
  });

  const wc = new WeightedCoverage(blocks.map((b) => b.judged));
  const candidates: Candidate[] = blocks
    .map((b) => ({
      chunkIndex: b.chunkIndex,
      text: b.text,
      header: b.header,
      score: wc.score(question, b.judged) + 0.25 * wc.score(question, b.context),
    }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);

  // The evidence gate, applied to individual quotes: nothing weakly related gets shown.
  const best = candidates[0]?.score ?? 0;
  if (best < env.RETRIEVAL_MIN_SCORE) candidates.length = 0;
  // Keep only quotes nearly as relevant as the best one: otherwise every row of a table matches
  // through its shared header ("notice period") even when the question names one row ("manager").
  const picked = candidates.filter((c) => c.score >= best * 0.85).slice(0, MAX_QUOTES);

  // How much of the question (weighted by term rarity) do the quotes cover together?
  const pickedText = picked.map((p) => blocks.find((b) => b.text === p.text)?.judged ?? p.text).join("\n");
  const fraction = picked.length ? wc.score(question, pickedText) : 0;
  // Words that name the question's subject are the ones a user capitalises or writes with
  // digits ("Director", "Pune", "L4", "401k"). Quotes that never mention one answer a
  // neighbouring question ("notice period" for everyone, not for a Director): only "partial".
  // Generic words ("employees") are not subjects; using rarity alone made those trip the rule.
  const qTerms = [...new Set(terms(question))];
  const subjectTerms = new Set(
    question
      .split(/\s+/)
      .slice(1) // the first word is capitalised anyway
      .filter((w) => /^[A-Z]|\d/.test(w))
      .flatMap((w) => terms(w)),
  );
  // A quote "mentions" a word if the quote, its table header/caption or its section title does
  // ("periods" in "4. Probation and notice periods").
  const pickedContext = picked.map((p) => blocks.find((b) => b.text === p.text)?.context ?? "").join("\n");
  const quoted = new Set(terms(`${pickedText}\n${pickedContext}`));
  const missesSubject = [...subjectTerms].some((t) => wc.occurs(t) && !quoted.has(t));
  // A word found in none of the passages ("CEO") is fine when the rest of the question is well
  // covered (a synonym: "caregiver" for "parental"), but with weak coverage it means the
  // documents are about something else: say not found rather than show loosely related text.
  const hasAbsentTerm = qTerms.some((t) => !wc.occurs(t));

  const collector = new CitationCollector(chunks);
  let content = "";
  let marker: AnswerStatus = "answered";
  if (picked.length === 0 || (hasAbsentTerm && fraction < 0.6)) {
    marker = "not_found";
    picked.length = 0;
  } else if (fraction < 0.6 || missesSubject) {
    // Quotes covering under 60% of the question (rarity-weighted) are flagged "partial".
    // Thresholds are measured with `pnpm eval` on the sample handbook, not guessed.
    marker = "partial";
  }
  onStatus(finalStatus(marker, picked.length));

  const emit = async (text: string) => {
    content += text;
    onDelta(text);
    await new Promise((r) => setTimeout(r, 40)); // stream like a live answer
    if (signal.aborted) throw new Error("aborted");
  };

  if (picked.length === 0) {
    await emit("Your documents don't contain a passage that answers this.");
  } else {
    await emit(
      marker === "partial"
        ? "Your documents only partly cover this. The closest passages say:\n"
        : "Here is what your documents say:\n",
    );
    for (const p of picked) {
      const text = p.text.startsWith("|") ? describeRow(p.text, p.header) : p.text.replace(/^[-•*]\s+/, "");
      collector.add(p.chunkIndex, p.text);
      await emit(`- ${text}${collector.takeMarkers()}\n`);
    }
  }

  const citations = collector.all();
  return {
    content: content.trim(),
    status: finalStatus(marker, citations.length),
    citations,
    usage: null,
    truncated: false,
  };
}
