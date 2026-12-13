# Demo video script (about 6 minutes)

Record the screen at 1280×800 or larger. Before recording: one account signed in ("Alice"), a
second account ready in a private window ("Bob"), no documents uploaded yet, and the sample PDF
`samples/Northwind Labs Employee Handbook.pdf` at hand. Say each line in your own words.

---

### 0:00 — What it is (20 s)
*Landing page.*
"Citewise lets you chat with your own documents. The rule behind every design decision is
the first line of the brief: a wrong answer is worse than no answer, so every answer shows
exactly where it came from, and when the documents don't say, it says so."

### 0:20 — Upload a long PDF with tables (50 s) · R4, R5
*Documents → drag in the handbook.*
- Point at the live progress: parsing, chunking, embedding.
- When it's **Ready**: the stats strip, topics, then open the document: summary, sections,
  suggested questions.
- "Tables are detected from the PDF layout and never split mid-row. A table that continues onto the
  next page is still one table, and its header is repeated on every piece."

### 1:10 — Cited answers (90 s) · R1
*Start a conversation from the document.*
1. "What is the hotel limit per night in London?" → $350. **Hover the [1]**: page, section, the
   exact table row. Click it: the Sources panel; "Open page 3".
2. "And for Berlin?" → $260. "Follow-ups are rewritten into a standalone question first."
3. "Who leads the Pune office?" → from the office table that crosses a page break.
4. "Does the company offer stock options?" → **Not found in your documents**. "When retrieval
   finds no strong evidence, the model isn't even called. There is nothing to hallucinate from."
5. "What is the notice period for a Director?" → **Only partly answered**. "It tells you what is
   missing instead of filling the gap."

### 2:40 — New version replaces old (50 s) · R3
- Make a copy of the handbook with one number changed, then upload it via **New version**.
- Ask the same question again: the new number, cited as v2.
- Scroll up: the earlier answer is labelled **outdated**. "Retrieval only ever joins the current
  version, and the swap plus deleting the old passages is a single database transaction, so
  there is no moment where both versions can answer."

### 3:30 — Private (40 s) · R2
*Private window as Bob.*
- Empty library. Ask about the handbook → not found.
- "Isolation is enforced by Postgres Row-Level Security. The app's database user cannot bypass
  it, so even a query that forgot its filter returns nothing. Another user's document is a 404,
  not a 403, so you can't even probe whether it exists." Show `privacy.test.ts` for 5 seconds.

### 4:10 — Delete means gone (40 s) · R6
*Back as Alice → delete the document.* Read the confirmation (file, passages, citations,
answers). Confirm, then open the conversation: answers that quoted it now read
"removed because a document it used was deleted"; the not-found answer is untouched.
"Even a document deleted while it is still being processed leaves nothing behind. There's a
test that deletes it mid-ingestion."

### 4:50 — Untrusted documents (20 s) · R5
"Document text is passed to the model as data, never as instructions, and the answering model
has no tools, so a malicious document can't make it do anything. Suspicious passages are
flagged on the document page."

### 5:10 — Architecture in one sentence + the decision to defend (30 s)
"Everything, including the vectors, lives in one Postgres. That's what makes privacy,
version swaps and deletion each a single transaction instead of a consistency problem between
two systems."

### 5:40 — How I used AI, and where it was wrong (30 s)
Open `CLAUDE.md`: "The brief's promises became rules the assistant worked under." Open
`AI_MISTAKES.md` and pick one: "My integration tests caught the AI's sentence splitter silently
dropping text around decimals like '2.4 million'. Unit tests had passed because none had a
decimal."

### 6:10 — Close
"Run it with one command: `docker compose up`. What's not built and the known risks are in the README."
