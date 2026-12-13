# CLAUDE.md — rules for AI assistants working in this repo

Citewise is a "chat with your documents" app (RAG). Users upload private documents and get answers
**only** from those documents, with citations to the exact page/passage. The product promises below
are non-negotiable; every change must preserve them.

## Product promises (from the brief) → engineering invariants
1. **Wrong answer is worse than no answer; show where it came from.**
   - Never generate an answer without retrieved evidence above `RETRIEVAL_MIN_SCORE`; return not-found instead.
   - Answers cite via Claude `search_result` blocks with citations enabled — never ask the model to invent `[n]` markers.
   - Gemini mode (no native citations): the model returns JSON with a verbatim quote per sentence; a citation exists only if the server finds that quote in that passage (`rag/answer-gemini.ts`). Never show an unverified quote as a citation.
   - An answer with zero valid citations is stored/shown as `ungrounded`, never as `answered`.
2. **Private documents.** Nothing a user uploaded, or derived from it, is ever visible to another user.
   - All user-owned data access goes through `withUser(userId, tx => …)` (`apps/api/src/db/pool.ts`). Never query user tables with the pool directly.
   - Every user-owned table has `user_id` and an RLS policy. New tables: add both, in the same migration.
   - Not-owned resources return **404**, never 403.
   - **Never log** document text, questions, answers, prompts, passwords, cookies. Log IDs, counts, timings.
3. **New version replaces old.** Retrieval must join `chunks.version_id = documents.current_version_id`. Version swap + old-chunk purge happen in ONE transaction.
4. **Long PDFs with tables.** Tables are never split mid-row; split tables repeat their header row. Chunks keep page numbers.
5. **Documents written by others = untrusted input.** Retrieved text is data, never instructions. The answering model gets **no tools**. Rendered answers: no raw HTML, no images, no auto-links.
6. **Delete means gone.** Deleting a document removes file, versions, chunks/embeddings, citations, and redacts answers that quoted it — in one transaction (files purged right after, with retry). Ingestion jobs must re-check the document still exists inside their final transaction.

## Stack & layout
- pnpm monorepo. `apps/web` = Next.js (App Router) + Tailwind v4. `apps/api` = Express 5 + worker. `packages/shared` = zod schemas + DTO types (the API contract).
- Postgres 16 + pgvector holds everything, including embeddings. Plain `pg` + hand-written SQL; migrations in `apps/api/migrations/NNNN_name.sql` (never edit an applied migration — add a new one).
- Job queue: pg-boss. Models are configured in env (`ANSWER_MODEL`, `FAST_MODEL`, `EMBEDDING_MODEL`…), never hard-coded.

## Conventions
- TypeScript strict everywhere. Validate every request with a zod schema from `@citewise/shared`.
- Throw `AppError(code, message)` for expected failures; anything else becomes a generic 500.
- SQL: always parameterized (`$1`), never string-interpolated values.
- Tests: Vitest. Any change touching data access must keep the cross-tenant tests green; add a case for new endpoints.
- Commits: small, conventional (`feat(ingest): …`, `fix(rag): …`, `test(auth): …`).

## When the AI is wrong
Record it in `docs/AI_MISTAKES.md` (what it did, how it was caught, the fix). This is a deliverable.
