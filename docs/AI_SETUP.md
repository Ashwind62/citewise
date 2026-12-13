# How AI was used to build Citewise

The whole project was built pair-programming with **Claude Code** (desktop app, Claude Opus 5.5)
acting as the implementer, with me directing, reviewing and deciding. This document is the setup
that made that safe; [`AI_MISTAKES.md`](AI_MISTAKES.md) is the honest record of where it still went wrong.

## 1. The rules file: [`CLAUDE.md`](../CLAUDE.md)

Written before any code, loaded into every session. It turns the brief's six user quotes into
**engineering invariants** that are hard to violate silently, for example:

- "Never generate an answer without retrieved evidence above `RETRIEVAL_MIN_SCORE`."
- "All user-owned data access goes through `withUser(...)`. Never query user tables with the pool."
- "Every user-owned table has `user_id` and an RLS policy, added in the same migration."
- "Not-owned resources return 404, never 403."
- "Never log document text, questions, answers, prompts, passwords, cookies."
- "Version swap + old-chunk purge happen in ONE transaction."
- "Ingestion jobs must re-check the document still exists inside their final transaction."

Why invariants instead of style advice: an AI is good at following a concrete, checkable rule
and bad at inferring an unstated one. Each invariant also names *where* it is enforced, so a
review can check it.

## 2. Plan first, then build in phases

1. The assistant read the brief and wrote [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md): a requirement
   traceability table (every brief quote → mechanism → test), architecture, data model, and an
   explicit out-of-scope list. I reviewed and approved it before any code.
2. Build phases, each ending green: foundation (auth, RLS, migrations) → ingestion
   (parsers, chunker, worker) → RAG (retrieval, gate, citations, streaming) → frontend → tests
   and docs.
3. Small surface per step: the assistant edited a few files at a time, and ran the typecheck and
   tests after each change.

## 3. How the output was checked (not trusted)

| Check | What it caught |
|---|---|
| `tsc --noEmit` against the *installed* library versions | Remembered-but-removed APIs (mistake #1) |
| Real-file tests, not only synthetic ones (a real PDF generated with pdf-lib, the sample handbook) | A Windows-only path bug (#3), table captions separated from tables |
| Running the real thing (real Postgres as the RLS-bound role, real browser) | Missing DB privilege (#5), IPv6 rate-limit keys (#4), a page crash typecheck can't see (#9), logout on restart (#8) |
| Integration tests written from the brief's promises | A sentence splitter that silently dropped text around decimals (#12) |
| A fixed question set re-run after every retrieval change, reading each answer's status | Mislabelled answered / partial states (#10, #11) |
| My own use of the app | Misleading error and progress messages (#6) |

Rule of thumb adopted along the way: **typecheck proves the types, only running it proves the
behaviour.** Every UI change was opened in the browser; every data-path change had to pass the
cross-tenant tests.

## 4. Guardrails on the assistant itself

- **Secrets never enter the conversation.** API keys go into `.env` (gitignored) by hand; the
  assistant reads only whether a variable is set, never its value. Test credentials are generated
  per test run.
- **The AI never ships content it can't verify.** Answers in the product use native citations
  rather than model-written markers for the same reason the build used tests rather than the
  assistant's say-so.
- **Least privilege in the build too:** the app's database role can't bypass RLS even if AI-written
  code forgets a filter. The tests assert that directly.
- **Destructive operations needed approval** (database resets, deleting files), and the integration
  suite uses its own throwaway database.

## 5. Where AI was *not* used

- Product decisions: what to build, what to leave out, and the trade-offs in the README were decided by me
  with the assistant presenting options.
- Accepting a change: nothing was kept without passing the checks above.
