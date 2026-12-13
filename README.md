# Citewise — chat with your documents, with sources

Upload your own contracts, policies, manuals and reports, then ask questions in plain language.
Every answer comes **only** from your documents and points to the exact page and passage it came
from. When your documents don't contain the answer, Citewise says so instead of guessing.

- **Stack:** TypeScript everywhere · Next.js (App Router) + Tailwind v4 · Express 5 · PostgreSQL 16 + pgvector · pg-boss job queue · Claude (answers, with native citations) · Voyage (embeddings + rerank) · or Google Gemini (free tier, server-verified citations)
- **Demo video (3 min 20 s):** [docs/demo/citewise-demo.webm](https://github.com/Ashwind62/citewise/raw/main/docs/demo/citewise-demo.webm). Covers all six requirements with live Gemini answers. It opens in Chrome, Edge or Firefox; [download it](https://github.com/Ashwind62/citewise/raw/main/docs/demo/citewise-demo.webm) if it doesn't play inline.
- **Sample document:** [`samples/Northwind Labs Employee Handbook.pdf`](samples/Northwind%20Labs%20Employee%20Handbook.pdf), a 4-page fictional handbook with 5 tables (one runs across a page break). Good questions to try are listed [below](#try-it).

---

## Run it

### One command (Docker)

```bash
cp .env.example .env        # then add your keys (optional, see "AI modes")
docker compose up --build
```

Open http://localhost:3000, create an account, upload a document.

Compose starts Postgres (with pgvector), runs the migrations once, then starts the API, the
ingestion worker and the web app. Uploaded files and the database live in Docker volumes.

### Without Docker (local development)

Needs Node ≥ 20.11, pnpm 9, and a PostgreSQL 16 server with the `pgvector` extension.

```bash
pnpm install
cp .env.example .env                  # point DATABASE_URL / MIGRATION_DATABASE_URL at your server
# one-time database setup (as the postgres superuser): see docker/postgres-init/01-app-role.sh
pnpm db:migrate
pnpm --filter @citewise/api dev        # API on :4000
pnpm --filter @citewise/api dev:worker # ingestion worker
pnpm --filter @citewise/web dev        # web on :3000
```

### AI modes

| `AI_MODE` | What runs |
|---|---|
| `auto` (default) | `live` when both `ANTHROPIC_API_KEY` and `VOYAGE_API_KEY` are set; else `gemini` when `GEMINI_API_KEY` is set; else `offline` |
| `live` | Claude writes cited answers; Voyage embeds and reranks. Refuses to start without both keys |
| `gemini` | Google Gemini (has a **free tier**, no card): Gemini embeddings for search and Gemini-written answers. Gemini has no native citations, so every sentence must come with a verbatim quote, and the server **checks each quote against the passage** before showing a citation. Unverifiable sentences are dropped; an answer with none verified is *ungrounded*. See the privacy note under Risks |
| `offline` | No external calls. Keyword-hash embeddings, coverage rerank, and **extractive** answers that quote the matching sentences / table rows. The UI shows a banner saying so |

Offline mode exists so the app can be reviewed and demoed with no keys. It is **not** a
substitute for the live models. But privacy, versioning, deletion, citations and the
not-found / partial states all run through the same code paths, so they can be checked
without spending a cent.

Models are configured in `.env` (`ANSWER_MODEL`, `FAST_MODEL`, `EMBEDDING_MODEL`, `RERANK_MODEL`, `GEMINI_*_MODEL`), never hard-coded.

Switching mode changes how passages are embedded: re-upload documents after switching (old vectors
were made by a different model).

### Tests

```bash
pnpm test                                     # unit tests (no database needed)
pnpm --filter @citewise/api test:integration  # needs the Postgres server from .env
pnpm typecheck
pnpm eval                                     # answer quality, against a RUNNING app (see below)
```

The integration suite creates its own `citewise_test` database (it never touches your data),
runs the real migrations, connects as the same least-privilege role as the app, and drives
the real Express app over HTTP. See [Tests](#tests-what-they-prove).

### Try it

Upload the sample handbook and ask:

| Question | What you should see |
|---|---|
| What is the hotel limit per night in London? | $350, from the Tier 1 row of the travel table, page 3 |
| *(then)* And for Berlin? | $260. The follow-up is understood from the conversation |
| Who leads the Pune office? | A row from the 16-row office table that crosses a page break |
| How many weeks of parental leave does a primary caregiver get? | 20 weeks, from the leave table |
| What is the notice period for a Director? | In offline mode: **partially answered** (the table lists levels, not titles) |
| Does the company offer stock options? | **Not found in your documents**, with no invented answer |

Then upload the same file again as a new version, delete it, or sign in as a second user, and
watch the guarantees below hold.

---

## How it works

```
 Browser ── Next.js (UI + same-origin proxy /api/*) ── Express API ──┐
                                                                     │  one Postgres:
                    Worker (pg-boss jobs) ── parse → chunk → embed ──┤  users, sessions, documents,
                                                                     │  versions, chunks + vectors,
           Claude (answers, citations)   Voyage (embed, rerank)      │  conversations, citations,
                                                                     │  job queue
                                                                     └─ Row-Level Security on every user table
```

**Ingestion** (background job, one per uploaded version)
1. **Validate**: size limit, file type by magic bytes (not by extension), page limit, per-user quota.
2. **Parse, layout-aware:** for PDFs, pdf.js text items are grouped into lines and columns by
   position. That detects tables, headings (by font size) and running headers/footers. Each table
   continues across page breaks as one table. DOCX goes through mammoth to HTML to blocks;
   Markdown and TXT are parsed directly. Pages with no text layer can be transcribed by a vision
   model (live mode).
3. **Chunk, structure-aware:** a new chunk starts at every heading, and each chunk carries its
   heading path. Prose is split on sentences with overlap. **Tables are never split mid-row**;
   a table too big for one chunk is split into row groups that **repeat the header row**, and
   its caption ("Table 4. Daily travel limits") travels with it. Every chunk keeps its pages.
4. **Embed** each chunk (with its title + heading path), **enrich** (summary, topics, suggested
   questions), and **scan** for text that looks like instructions to an AI.
5. **Swap in one transaction:** re-check the document still exists, insert the chunks, point
   `documents.current_version_id` at the new version, delete the old version's chunks, mark it
   superseded.

**Answering** (streamed over SSE)
1. Condense a follow-up ("and for Berlin?") into a standalone question, using only the user's
   previous *questions*, never the answers.
2. **Hybrid retrieval in one SQL query:** pgvector similarity plus Postgres full-text search,
   fused with reciprocal-rank fusion. It is restricted to the user (RLS), to the conversation's
   documents, and to `chunks.version_id = documents.current_version_id`.
3. **Rerank**, then the **evidence gate:** if the best passage scores below `RETRIEVAL_MIN_SCORE`,
   the answer is *not found* and **no model is called at all**.
4. Claude receives the passages as `search_result` blocks with **citations enabled**. Citations
   come from the API, pointing at exact sentences or table rows. The model is never asked to
   invent `[n]` markers. The system prompt makes it say when the documents only partly answer,
   or disagree.
5. **Post-check:** an answer with zero valid citations is stored as `ungrounded` and shown with a
   warning, never as answered. Citations are stored with document, version, page and quoted text.

---

## How each requirement is met

| The brief says | What guarantees it | Proven by |
|---|---|---|
| **A wrong answer is worse than no answer. Show where it came from.** | Evidence gate before any model call; native Claude citations, not prompted markers; answer states *answered / partial / conflict / not found / ungrounded*; zero citations means *ungrounded*, never *answered*. Hover any citation to read the exact passage; open the page. | `answer.test.ts`, `offline.test.ts`, the questions above |
| **My documents are private.** | Postgres **Row-Level Security** on every user table (`FORCE`d, so the table owner is bound too). The app connects as `app_user`: not superuser, not owner, `NOBYPASSRLS`. All user-data access goes through `withUser()`, which sets the user id with `SET LOCAL` per transaction. A query that forgets it gets **zero rows**, not everyone's. Not-owned resources return **404**, never 403. Files are served only through the API after the ownership check. Logs carry ids, counts and timings, never content. | `integration/privacy.test.ts`: every endpoint against another user's document and conversation, plus RLS checked directly in the database |
| **A new version replaces the old one.** | Retrieval only ever joins the *current* version; the swap and the purge of old chunks are one transaction, so there is no moment where both answer. Old answers stay in history but are labelled *outdated*. Identical re-uploads are refused; a same-named upload asks "new version or separate document?" instead of guessing. | `integration/versions.test.ts` |
| **Long PDFs full of tables.** | Layout-aware table detection; tables never split mid-row; header repeated on every piece; caption kept with its table; page numbers on every chunk and citation; running headers/footers removed. | `pdf-layout.test.ts`, `pdf-real.test.ts`, `sample-pdf.test.ts` (the sample handbook, including the table that crosses a page) |
| **Documents written by other people (untrusted). "I don't know what's in them."** | Retrieved text is passed as *data* (`search_result` blocks), never as instructions. The answering model has **no tools**, so injected text can't make it do anything. Suspicious passages are flagged on the document page. Answers render without raw HTML, images or auto-links. Each document gets a summary, topics and suggested questions. | `answer.test.ts`, injection scan in `enrich.ts` |
| **Delete means gone.** | One transaction deletes the document, versions, chunks/embeddings and citations, and **redacts the text of answers that quoted it**. Files are deleted right after, with a retrying job if the disk fails. Ingestion re-checks inside its final transaction, so a document deleted *while it is being processed* leaves nothing behind. Deleting the account removes everything. | `integration/delete.test.ts`, including the delete-during-ingestion race |

### Answer quality: `pnpm eval`

[`evals/handbook.json`](evals/handbook.json) holds 23 questions about the sample handbook: 19 with a known
answer and page, 4 the handbook cannot answer. `pnpm eval` drives a running app over HTTP exactly as
a user would. It signs up a throwaway account, uploads the document, asks everything, scores it, writes
a report to `evals/results/`, and deletes the account. It works against local, Docker, offline
or live mode (`EVAL_BASE_URL` to point it elsewhere).

It measures: answer state correct, expected fact present, citation on the expected page, every answer
cited, and, most important for "a wrong answer is worse than no answer", **wrong answers to
questions the documents can't answer** (the run fails if there are any).

| Mode | Passed | Fact correct when answered | Citation on right page | Abstained when absent | Wrong answers to absent questions |
|---|---|---|---|---|---|
| offline (no keys) | 23/23 | 18/18 | 19/19 | 4/4 | 0 |
| gemini (free tier, `gemini-flash-lite-latest`) | 23/23 | 19/19 | 19/19 | 4/4 | 0 |
| live (Claude + Voyage) | *run `pnpm eval` with those keys set* | | | | |

Honest caveat: the offline thresholds were tuned using this same question set, so the offline score
is optimistic. A held-out question set is the next step. The gemini run uses real AI answers with server-verified citations: median 1.3 s per answer.

### Tests: what they prove

- **Unit (47):** chunker (tables never split, headers repeated, captions, overlap, and a property
  test that sentence splitting never drops text), PDF layout parsing on synthetic and real PDFs,
  citation collection and answer states, offline scoring.
- **Integration (26):** the real app over HTTP against a real database as the RLS-bound role:
  cross-tenant isolation on every endpoint and at the database level; version swap; delete,
  including a document deleted mid-ingestion; account deletion.

---

## Decisions and trade-offs

- **One Postgres for everything, vectors included (pgvector).** Isolation (one RLS model covers
  rows *and* embeddings), the version swap and deletion each become a single ACID transaction.
  With a separate vector database each of those becomes a two-system consistency problem, and
  privacy depends on remembering a metadata filter on every call. Cost: pgvector is slower than
  a dedicated ANN service at hundreds of millions of vectors. Per-user corpora here are
  thousands of chunks.
- **Native citations instead of prompted `[n]` markers.** With prompted markers the model can cite a
  passage that doesn't say what it claims. With `search_result` citations the API returns the
  exact cited text, which we store and show.
- **An evidence gate before generation.** The cheapest way to never hallucinate an answer is to not
  ask the model when retrieval found nothing good.
- **Hybrid retrieval (vector + full-text), then rerank.** Embeddings miss exact terms like policy
  numbers, "L4" or "401(k)"; keyword search misses paraphrases. Fusing them is cheap in one query.
- **A single retrieve-then-answer workflow, not an agent.** It is more predictable, cheaper, and the
  answering model has no tools for injected text to abuse.
- **Background ingestion in Postgres (pg-boss).** Retries with backoff and a stalled-job reaper,
  with no extra infrastructure.
- **Ask, don't guess, on duplicate names.** Guessing "new version" can destroy a document the user
  meant to keep; guessing "separate document" serves stale answers (R3).
- **Offline mode.** Reviewers can run everything without keys, and tests never need network access.

## What's not built (and why)

| Not built | Why |
|---|---|
| Sharing documents between users / teams | Conflicts with "my documents are private"; needs a permissions model of its own |
| Password reset, email verification, OAuth | Needs an email provider; first follow-up |
| XLSX, PPTX, images as inputs | Each needs its own parser; PDF/DOCX/TXT/MD cover contracts, policies, manuals and reports |
| Browsing old versions | The brief says the old version must not answer; keeping it browsable adds risk for little value. Only metadata is kept |
| OCR for scanned PDFs in offline mode | Scanned pages use a vision model, which needs live mode |
| A larger, held-out eval set | `pnpm eval` exists with 23 cases on one document. A real quality bar needs more documents (contracts, scanned pages, conflicting versions) and questions written by someone who didn't tune the system |
| Deployment | Runs locally with one command; no hosted URL |

## Risks and known limitations

- **Providers see content in transit.** In live mode, passages and questions are sent to Anthropic
  and Voyage to be answered and embedded (API terms: not used for training). Offline mode sends
  nothing.
- **Gemini free tier is for demos with sample documents only.** On Google's unpaid tier, prompts and
  responses may be used to improve Google's products and may be read by human reviewers. That
  conflicts with "private documents", so do not upload real private files in `gemini` mode on a free
  key. A paid Gemini key or `live` mode removes this.
- **Gemini mode reranks by keyword coverage.** Gemini has no reranking endpoint, so the evidence gate
  uses the same keyword-coverage scorer as offline mode (embeddings still find passages by
  meaning). Questions phrased with none of the document's words may be refused as not found.
- **Scanned pages need `live` mode.** Page transcription uses Claude vision; other modes skip it.
- **"Gone" has a tail.** Postgres keeps deleted rows on disk until VACUUM, and any database backups
  keep data for their retention period.
- **Prompt injection is contained, not solved.** The model has no tools and documents are data, but a
  malicious document can still try to slant the *wording* of an answer about itself. Citations
  let the reader check the source.
- **Table detection is heuristic.** It works on typeset tables (aligned columns) and can miss tables
  drawn as images or with irregular layout; those pages fall back to vision transcription in live
  mode.
- **Offline answers are keyword-based.** They quote rather than reason, so a question phrased very
  differently from the document may get *partial* or *not found*. The live models handle
  paraphrase.
- **Rate limits are in-memory**, so they are correct for one API instance. Scaling out needs a
  shared store.
- **Untested here:** `docker compose up` itself could not be run on the development machine (no
  virtualisation support). What *was* verified: the exact production artifacts the containers run
  (`node dist/server.js`, `node dist/worker.js`, and the standalone `apps/web/server.js` from
  `next build`) served pages, proxied the API and ingested the sample PDF end to end against Postgres
  16 + pgvector. Live mode has not yet been run against real API keys.

---

## Repository layout

```
apps/api        Express API + ingestion worker
  migrations/     SQL migrations (never edited once applied)
  src/auth        sessions (hashed tokens), argon2id passwords, account deletion
  src/documents   upload, versions, delete
  src/ingestion   parsers (pdf layout, docx, md, txt), chunker, enrichment, pipeline
  src/rag         retrieval, condense, prompt, answer (live + offline)
  src/providers   Claude, Voyage, offline stand-ins
  scripts/        sample PDF generator
  test/unit       fast tests, no database
  test/integration  real app + real database
apps/web        Next.js UI
packages/shared zod schemas + DTO types (the API contract)
samples/        sample documents
docs/           AI_SETUP.md, AI_MISTAKES.md, DEMO_SCRIPT.md
```

## Built with AI

How the AI assistant was set up and steered is in [`docs/AI_SETUP.md`](docs/AI_SETUP.md); the rules it worked under
are in [`CLAUDE.md`](CLAUDE.md). Every place it was wrong, how that was caught and what changed is logged in
[`docs/AI_MISTAKES.md`](docs/AI_MISTAKES.md).
