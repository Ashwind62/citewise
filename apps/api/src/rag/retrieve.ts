/**
 * Retrieval: question -> the few passages most likely to contain the answer, or nothing.
 *
 *  1. Hybrid candidate search in ONE SQL statement, inside the user's RLS transaction:
 *       - semantic: pgvector cosine distance on the question embedding
 *       - keyword:  Postgres full-text (catches "Section 7.3", invoice numbers, names, codes
 *                   that embeddings blur together)
 *     fused with Reciprocal Rank Fusion. Only chunks of each document's CURRENT, READY version
 *     are reachable (R3), and RLS limits everything to the caller (R2).
 *  2. Cross-encoder rerank of the candidates (calibrated 0-1 relevance).
 *  3. Evidence gate: if even the best passage is weakly relevant, return nothing — the caller
 *     answers "not found" without asking the model to improvise (R1).
 */
import { env } from "../config/env";
import { toVectorLiteral, type UserTx } from "../db/pool";
import { embedQuery, rerank } from "../providers/voyage";

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  kind: "text" | "table" | "transcribed";
  headingPath: string[];
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  embedText: string;
  fusedScore: number;
  relevance: number;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  /** Best rerank score among candidates (0 when there were none). */
  topRelevance: number;
  candidateCount: number;
  gated: boolean;
}

const CANDIDATES_PER_METHOD = 40;
const RRF_K = 60;
const RERANK_POOL = 30;
const MAX_CONTEXT_CHUNKS = 8;
const MAX_CONTEXT_TOKENS = 7000;

interface CandidateRow {
  chunk_id: string;
  document_id: string;
  version_id: string;
  version_number: number;
  title: string;
  kind: RetrievedChunk["kind"];
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
  content: string;
  embed_text: string;
  token_count: number;
  score: number;
}

/**
 * @param scope null = all of the user's documents; [] = none (e.g. every scoped doc was deleted).
 */
export async function findCandidates(
  tx: UserTx,
  queryVector: number[],
  queryText: string,
  scope: string[] | null,
): Promise<CandidateRow[]> {
  // pgvector >= 0.8: keep scanning the HNSW graph until enough rows pass the filters, instead of
  // returning too few results when most of the index belongs to other users' documents.
  await tx.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
  const { rows } = await tx.query<CandidateRow>(
    `WITH scope AS (
        SELECT d.id AS document_id, d.title, v.id AS version_id, v.version_number
          FROM documents d
          JOIN document_versions v ON v.id = d.current_version_id AND v.status = 'ready'
         WHERE $3::uuid[] IS NULL OR d.id = ANY($3::uuid[])
     ),
     q AS (
        -- OR the question's terms: a natural-language question rarely contains ALL its words in one passage.
        SELECT to_tsquery('english', replace(plainto_tsquery('english', $2)::text, ' & ', ' | ')) AS tsq
     ),
     vec AS (
        SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> $1::vector) AS rnk
          FROM chunks c JOIN scope s ON s.version_id = c.version_id
         ORDER BY c.embedding <=> $1::vector
         LIMIT ${CANDIDATES_PER_METHOD}
     ),
     kw AS (
        SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC) AS rnk
          FROM chunks c JOIN scope s ON s.version_id = c.version_id, q
         WHERE c.tsv @@ q.tsq
         ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC
         LIMIT ${CANDIDATES_PER_METHOD}
     ),
     fused AS (
        SELECT id, sum(1.0 / (${RRF_K} + rnk)) AS score
          FROM (SELECT id, rnk FROM vec UNION ALL SELECT id, rnk FROM kw) u
         GROUP BY id
     )
     SELECT c.id AS chunk_id, c.document_id, c.version_id, s.version_number, s.title, c.kind, c.heading_path,
            c.page_start, c.page_end, c.content, c.embed_text, c.token_count, f.score::float8 AS score
       FROM fused f
       JOIN chunks c ON c.id = f.id
       JOIN scope s ON s.version_id = c.version_id
      ORDER BY f.score DESC
      LIMIT ${RERANK_POOL}`,
    [toVectorLiteral(queryVector), queryText, scope],
  );
  return rows;
}

/** Picks the final context: reranked, above the floor, within a token budget, no duplicates. */
export function selectContext(
  rows: CandidateRow[],
  ranked: { index: number; score: number }[],
  minScore: number,
): RetrievedChunk[] {
  const out: RetrievedChunk[] = [];
  const seen = new Set<string>();
  let tokens = 0;
  // Keep passages that are clearly relevant, plus moderately relevant ones that sit close to the
  // best match (they often carry the rest of a multi-part answer).
  const floor = Math.max(minScore * 0.5, (ranked[0]?.score ?? 0) * 0.35);
  for (const { index, score } of ranked) {
    const r = rows[index];
    if (!r || score < floor) continue;
    const fingerprint = r.content.slice(0, 200);
    if (seen.has(fingerprint)) continue; // overlapping chunks: keep the higher ranked one
    if (out.length >= MAX_CONTEXT_CHUNKS || tokens + r.token_count > MAX_CONTEXT_TOKENS) break;
    seen.add(fingerprint);
    tokens += r.token_count;
    out.push({
      chunkId: r.chunk_id,
      documentId: r.document_id,
      versionId: r.version_id,
      versionNumber: r.version_number,
      documentTitle: r.title,
      kind: r.kind,
      headingPath: r.heading_path,
      pageStart: r.page_start,
      pageEnd: r.page_end,
      content: r.content,
      embedText: r.embed_text,
      fusedScore: r.score,
      relevance: score,
    });
  }
  return out;
}

export async function retrieve(
  tx: UserTx,
  query: string,
  scope: string[] | null,
): Promise<RetrievalResult> {
  if (scope && scope.length === 0) return { chunks: [], topRelevance: 0, candidateCount: 0, gated: true };

  const vector = await embedQuery(query);
  const rows = await findCandidates(tx, vector, query, scope);
  if (rows.length === 0) return { chunks: [], topRelevance: 0, candidateCount: 0, gated: true };

  // Rerank on embed_text: the passage WITH its document/section context.
  const ranked = await rerank(query, rows.map((r) => r.embed_text), RERANK_POOL);
  const topRelevance = ranked[0]?.score ?? 0;
  if (topRelevance < env.RETRIEVAL_MIN_SCORE) {
    return { chunks: [], topRelevance, candidateCount: rows.length, gated: true };
  }
  return {
    chunks: selectContext(rows, ranked, env.RETRIEVAL_MIN_SCORE),
    topRelevance,
    candidateCount: rows.length,
    gated: false,
  };
}
