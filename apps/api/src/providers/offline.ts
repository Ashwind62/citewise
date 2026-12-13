/**
 * OFFLINE DEMO MODE — local stand-ins for the AI services, used only when no API keys are
 * configured (AI_MODE=auto without keys, or AI_MODE=offline). The UI shows a banner whenever
 * this mode is on, so nobody mistakes it for the real product.
 *
 * What stays REAL in this mode: hybrid retrieval SQL (pgvector + Postgres full-text), RLS,
 * the evidence gate, citation numbering and storage, versioning, deletion.
 * What is SIMPLIFIED: embeddings are hashed keyword vectors (no semantics), "rerank" is
 * query-term coverage, and answers are quoted sentences rather than written by Claude.
 * Nothing here pretends to understand meaning: if the question's words aren't in the
 * documents, the gate says "not found".
 */
import type { Chunk } from "../ingestion/chunker";
import type { DocumentOverview } from "../ingestion/enrich";

const STOPWORDS = new Set(
  (
    "a an the and or but if of to in on at by for with from as is are was were be been being do does did " +
    "what which who whom whose when where why how this that these those it its i me my we our you your he she " +
    "they them their there here than then so not no can could should would will shall may might must " +
    "about into over under any all each some more most other such only own same very just also per " +
    "tell say says said document documents file please give show find get much many long often need needs want know have has"
  ).split(" "),
);

/** Lowercase words, numbers kept, stopwords dropped, light suffix stemming. */
export function terms(text: string): string[] {
  const out: string[] = [];
  // "401(k)" -> "401k", so it matches how people type it.
  const normalized = text.toLowerCase().replace(/([a-z0-9])\(([a-z0-9]{1,3})\)/g, "$1$2");
  for (const raw of normalized.match(/[a-z0-9$%][a-z0-9$%.,'-]*/g) ?? []) {
    const w = raw.replace(/[.,'-]+$/g, "").replace(/,/g, "");
    if (w.length < 2 || STOPWORDS.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

function stem(w: string): string {
  if (/^\d/.test(w)) return w;
  let s = w;
  for (const suf of ["ies", "ied", "ing", "ed", "es", "s"]) {
    if (s.length > suf.length + 2 && s.endsWith(suf)) {
      // "policies" / "carried" -> "policy" / "carry"
      s = suf === "ies" || suf === "ied" ? `${s.slice(0, -3)}y` : s.slice(0, -suf.length);
      break;
    }
  }
  // "leave" / "leaving" / "leaves" all become "leav".
  return s.length > 4 && s.endsWith("e") ? s.slice(0, -1) : s;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Feature-hashed bag of words + bigrams, L2-normalized: keyword similarity under cosine distance. */
export function hashEmbed(text: string, dim: number): number[] {
  const v = new Array<number>(dim).fill(0);
  const t = terms(text);
  const add = (feature: string, weight: number) => {
    const h = fnv1a(feature);
    v[h % dim]! += (h & 0x80000000 ? -1 : 1) * weight;
  };
  t.forEach((w, i) => {
    add(w, 1);
    if (i > 0) add(`${t[i - 1]} ${w}`, 0.5);
  });
  const norm = Math.hypot(...v);
  if (norm === 0) {
    v[0] = 1; // never a zero vector: cosine distance would be NaN
    return v;
  }
  return v.map((x) => x / norm);
}

/** Fraction of the question's distinct terms that appear in the passage (0-1), unweighted. */
export function coverage(query: string, passage: string): number {
  const q = [...new Set(terms(query))];
  if (q.length === 0) return 0;
  const p = new Set(terms(passage));
  const hit = q.filter((t) => p.has(t)).length;
  return hit / q.length;
}

/**
 * Coverage where each question term counts by how rare it is among the candidate passages
 * (IDF): "L4" or "Pune" identify the answer far better than "salary" or "office" do.
 * A term found in NO passage gets the weight of the rarest term: it is the most informative
 * word in the question ("stock options"), so its absence must pull the score down hard.
 */
export class WeightedCoverage {
  private readonly df = new Map<string, number>();
  private readonly n: number;

  constructor(passages: string[]) {
    this.n = Math.max(1, passages.length);
    for (const p of passages) for (const t of new Set(terms(p))) this.df.set(t, (this.df.get(t) ?? 0) + 1);
  }

  /** True if the term occurs in at least one passage. */
  occurs(term: string): boolean {
    return this.df.has(term);
  }

  weight(term: string): number {
    const df = this.df.get(term) ?? 1;
    return 1 + Math.log(this.n / df);
  }

  score(query: string, passage: string): number {
    const q = [...new Set(terms(query))];
    if (q.length === 0) return 0;
    const p = new Set(terms(passage));
    let hit = 0;
    let total = 0;
    for (const t of q) {
      const w = this.weight(t);
      total += w;
      if (p.has(t)) hit += w;
    }
    return hit / total;
  }
}

export function rerankOffline(query: string, documents: string[], topK: number): { index: number; score: number }[] {
  const wc = new WeightedCoverage(documents);
  return documents
    .map((d, index) => ({ index, score: wc.score(query, d) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

/**
 * Follow-ups ("and for directors?", "what about it in London?") borrow the previous question's
 * terms. Only questions that actually point back qualify: a short but self-contained question
 * ("What is the 401k match?") must not inherit an unrelated earlier topic.
 */
const FOLLOW_UP = /^\s*(and|also|what about|how about|same for)\b|\b(that|those|these|they|them|there)\b/i; // not "it": "what does it say about X" means the document
export function condenseOffline(previousQuestions: string[], question: string): string {
  const prev = previousQuestions[previousQuestions.length - 1];
  return prev && FOLLOW_UP.test(question) ? `${prev} ${question}` : question;
}

export function overviewOffline(title: string, chunks: Chunk[]): DocumentOverview {
  const sections: string[] = [];
  const firstSentences: string[] = [];
  for (const c of chunks) {
    const heading = c.headingPath[c.headingPath.length - 1];
    if (heading && heading !== title && !sections.includes(heading)) sections.push(heading);
    if (firstSentences.length < 3 && c.kind !== "table") {
      const s = c.content.split(/(?<=[.!?])\s/)[0]?.trim();
      if (s && s.length > 20 && !firstSentences.includes(s)) firstSentences.push(s);
    }
  }
  return {
    summary: firstSentences.map((s) => `- ${s}`).join("\n"),
    topics: sections.slice(0, 8),
    suggestedQuestions: sections.slice(0, 4).map((s) => `What does it say about ${s.replace(/^[\d.]+\s+/, "").toLowerCase()}?`),
  };
}
