/**
 * Google Gemini over plain HTTPS: embeddings + text generation. Used when AI_MODE resolves to
 * "gemini" (it has a free tier, so the app can run with real AI without a paid key).
 *
 * Same rules as the other providers: models come from env, request bodies (document text,
 * questions) are never logged, and 429/5xx are retried with backoff (the free tier is rate limited).
 */
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { ModelRefusalError } from "./claude";
import { ProviderError } from "./voyage";

const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const EMBED_BATCH = 100;
const MAX_ATTEMPTS = 6;

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY ?? "" },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (attempt >= MAX_ATTEMPTS) throw new ProviderError(`gemini ${path}: network error`, true);
      await backoff(attempt);
      continue;
    }
    if (res.ok) return (await res.json()) as T;

    const retryable = res.status === 429 || res.status >= 500;
    // Never log the request body: it contains document text and questions (R2).
    logger.warn({ status: res.status, path: path.split(":")[1], attempt }, "gemini request failed");
    if (!retryable || attempt >= MAX_ATTEMPTS) {
      throw new ProviderError(`gemini ${path.split(":")[1]}: HTTP ${res.status}`, retryable, res.status);
    }
    const retryAfter = Number(res.headers.get("retry-after"));
    await backoff(attempt, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined);
  }
}

const backoff = (attempt: number, ms?: number) =>
  new Promise((r) => setTimeout(r, ms ?? Math.min(30_000, 1000 * 2 ** attempt + Math.random() * 500)));

// ------------------------------------------------------------------ embeddings

interface BatchEmbedResponse {
  embeddings: { values: number[] }[];
}

/** RETRIEVAL_DOCUMENT vs RETRIEVAL_QUERY: asymmetric embeddings, like Voyage's input types. */
export async function geminiEmbed(
  texts: string[],
  inputType: "document" | "query",
  onBatch?: (done: number, total: number) => Promise<void> | void,
): Promise<number[][]> {
  const model = `models/${env.GEMINI_EMBEDDING_MODEL}`;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH);
    const res = await post<BatchEmbedResponse>(`/${model}:batchEmbedContents`, {
      requests: batch.map((text) => ({
        model,
        content: { parts: [{ text }] },
        taskType: inputType === "document" ? "RETRIEVAL_DOCUMENT" : "RETRIEVAL_QUERY",
        outputDimensionality: env.EMBEDDING_DIM,
      })),
    });
    if (res.embeddings?.length !== batch.length) throw new ProviderError("gemini embeddings: wrong count", false);
    for (const e of res.embeddings) {
      if (e.values.length !== env.EMBEDDING_DIM) {
        throw new ProviderError(`embedding has ${e.values.length} dims, expected ${env.EMBEDDING_DIM}`, false);
      }
      // Truncated (non-3072) Gemini embeddings are not unit length; normalise for cosine search.
      const norm = Math.hypot(...e.values) || 1;
      out.push(e.values.map((v) => v / norm));
    }
    await onBatch?.(Math.min(i + EMBED_BATCH, texts.length), texts.length);
  }
  return out;
}

// ------------------------------------------------------------------ generation

interface GenerateResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

export interface GeminiResult {
  text: string;
  truncated: boolean;
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * One generateContent call. No tools are ever passed (R5): the model can only return text.
 * `schema` turns on JSON output constrained to that schema.
 */
export async function geminiGenerate(opts: {
  model: string;
  system: string;
  text: string;
  maxTokens: number;
  schema?: unknown;
  signal?: AbortSignal;
}): Promise<GeminiResult> {
  const res = await post<GenerateResponse>(
    `/models/${opts.model}:generateContent`,
    {
      systemInstruction: { parts: [{ text: opts.system }] },
      contents: [{ role: "user", parts: [{ text: opts.text }] }],
      generationConfig: {
        // Thinking tokens count against this limit on Gemini, so leave generous room.
        maxOutputTokens: opts.maxTokens,
        ...(opts.schema ? { responseMimeType: "application/json", responseSchema: opts.schema } : {}),
      },
    },
    opts.signal,
  );
  if (res.promptFeedback?.blockReason) throw new ModelRefusalError();
  const candidate = res.candidates?.[0];
  const reason = candidate?.finishReason ?? "";
  if (["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].includes(reason)) throw new ModelRefusalError();
  const text = (candidate?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  const u = res.usageMetadata ?? {};
  return {
    text,
    truncated: reason === "MAX_TOKENS",
    usage: { inputTokens: u.promptTokenCount ?? 0, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) },
  };
}
