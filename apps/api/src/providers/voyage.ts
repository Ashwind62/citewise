/**
 * Voyage AI: embeddings + reranking, over plain HTTPS (no SDK — two small endpoints).
 * Behind small interfaces so another provider can be swapped in via config.
 */
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { geminiEmbed } from "./gemini";
import { hashEmbed, rerankOffline } from "./offline";

const BASE_URL = "https://api.voyageai.com/v1";
const EMBED_BATCH = 64;
const MAX_ATTEMPTS = 5;

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${env.VOYAGE_API_KEY}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw new ProviderError(`voyage ${path}: network error`, true);
      await backoff(attempt);
      continue;
    }
    if (res.ok) return (await res.json()) as T;

    const retryable = res.status === 429 || res.status >= 500;
    // Never log the request body: it contains document text (R2).
    logger.warn({ status: res.status, path, attempt }, "voyage request failed");
    if (!retryable || attempt >= MAX_ATTEMPTS) {
      throw new ProviderError(`voyage ${path}: HTTP ${res.status}`, retryable, res.status);
    }
    const retryAfter = Number(res.headers.get("retry-after"));
    await backoff(attempt, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined);
  }
}

const backoff = (attempt: number, ms?: number) =>
  new Promise((r) => setTimeout(r, ms ?? Math.min(30_000, 500 * 2 ** attempt + Math.random() * 250)));

// ------------------------------------------------------------------ embeddings

interface EmbeddingResponse {
  data: { embedding: number[]; index: number }[];
  usage: { total_tokens: number };
}

/**
 * `document` vs `query` input types matter: Voyage embeds questions and passages asymmetrically,
 * which measurably improves retrieval over embedding both the same way.
 */
export async function embed(
  texts: string[],
  inputType: "document" | "query",
  onBatch?: (done: number, total: number) => Promise<void> | void,
): Promise<number[][]> {
  if (env.offlineDemo) {
    const vectors = texts.map((t) => hashEmbed(t, env.EMBEDDING_DIM));
    await onBatch?.(texts.length, texts.length);
    return vectors;
  }
  if (env.aiProvider === "gemini") return geminiEmbed(texts, inputType, onBatch);
  const out: number[][] = new Array(texts.length);
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH);
    const res = await post<EmbeddingResponse>("/embeddings", {
      input: batch,
      model: env.EMBEDDING_MODEL,
      input_type: inputType,
      output_dimension: env.EMBEDDING_DIM,
      truncation: true,
    });
    for (const d of res.data) {
      if (d.embedding.length !== env.EMBEDDING_DIM) {
        throw new ProviderError(`embedding has ${d.embedding.length} dims, expected ${env.EMBEDDING_DIM}`, false);
      }
      out[i + d.index] = d.embedding;
    }
    await onBatch?.(Math.min(i + EMBED_BATCH, texts.length), texts.length);
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const [v] = await embed([text], "query");
  return v!;
}

// ------------------------------------------------------------------ rerank

interface RerankResponse {
  data: { index: number; relevance_score: number }[];
}

/**
 * Cross-encoder reranking: reads query and passage TOGETHER, so its 0-1 relevance score is far
 * better calibrated than vector distance. That calibration is what makes the "not enough
 * evidence → don't answer" gate (R1) trustworthy.
 */
export async function rerank(
  query: string,
  documents: string[],
  topK: number,
): Promise<{ index: number; score: number }[]> {
  if (documents.length === 0) return [];
  // Gemini has no reranking endpoint. Its mode keeps Gemini embeddings for recall (they find
  // passages by meaning) and gates with the keyword-coverage scorer, whose thresholds are
  // measured by `pnpm eval`, rather than guessing a calibration for raw vector similarity.
  if (env.offlineDemo || env.aiProvider === "gemini") return rerankOffline(query, documents, topK);
  const res = await post<RerankResponse>("/rerank", {
    query,
    documents,
    model: env.RERANK_MODEL,
    top_k: Math.min(topK, documents.length),
    truncation: true,
  });
  return res.data.map((d) => ({ index: d.index, score: d.relevance_score })).sort((a, b) => b.score - a.score);
}
