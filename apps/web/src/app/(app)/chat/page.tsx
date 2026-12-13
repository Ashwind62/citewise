"use client";

import { MAX_QUESTION_LENGTH, type AnswerStatus, type CitationDto, type ConversationDto, type DocumentDto, type MessageDto } from "@citewise/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CitationPanel } from "@/components/citation-panel";
import { AssistantMessage, UserBubble } from "@/components/message";
import { useToast } from "@/components/toast";
import { Alert, Button, Icons, Spinner, cx, timeAgo } from "@/components/ui";
import { api, ApiError, askQuestion } from "@/lib/api";

export default function ChatPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center text-slate-400">
          <Spinner />
        </div>
      }
    >
      <Chat />
    </Suspense>
  );
}

interface Pending {
  question: string;
  content: string;
  status: AnswerStatus | null;
  citations: CitationDto[];
}

function Chat() {
  const router = useRouter();
  const toast = useToast();
  const params = useSearchParams();
  const urlId = params.get("c");

  const [conversations, setConversations] = useState<ConversationDto[]>([]);
  const [documents, setDocuments] = useState<DocumentDto[]>([]);
  const [conversation, setConversation] = useState<ConversationDto | null>(null);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [scope, setScope] = useState<string[]>([]); // for a NEW conversation; [] = all documents
  const [panel, setPanel] = useState<{ messageId: string; index: number } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const stoppedByUser = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Sidebar data.
  const loadSidebar = useCallback(async () => {
    const [c, d] = await Promise.all([api.listConversations(), api.listDocuments()]).catch(() => [null, null] as const);
    if (c) setConversations(c.conversations);
    if (d) setDocuments(d.documents);
  }, []);
  useEffect(() => {
    void loadSidebar();
  }, [loadSidebar]);

  // Load the selected conversation (unless we just created it ourselves mid-stream).
  useEffect(() => {
    setPanel(null);
    setError(null);
    setNotFound(false);
    if (!urlId) {
      setConversation(null);
      setMessages([]);
      return;
    }
    if (conversation?.id === urlId) return;
    abortRef.current?.abort(); // switching away from a conversation that is still answering
    let cancelled = false;
    setLoading(true);
    api
      .getConversation(urlId)
      .then((r) => {
        if (cancelled) return;
        setConversation(r.conversation);
        setMessages(r.messages);
      })
      .catch((err) => {
        if (!cancelled) setNotFound(err instanceof ApiError && err.status === 404);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlId]);

  // A suggested question handed over from a document page: ask it once, then drop it from the URL
  // so a reload doesn't ask it again.
  const initialQ = params.get("q");
  const askedInitial = useRef(false);
  useEffect(() => {
    if (!initialQ || askedInitial.current || loading || !conversation || conversation.id !== urlId) return;
    askedInitial.current = true;
    router.replace(`/chat?c=${conversation.id}`, { scroll: false });
    void send(initialQ);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQ, loading, conversation, urlId]);

  // Abort an in-flight answer when leaving the page.
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending?.content]);

  const readyDocs = useMemo(() => documents.filter((d) => d.currentVersion), [documents]);
  const docTitle = useCallback((id: string) => documents.find((d) => d.id === id)?.title ?? "Deleted document", [documents]);

  async function send(question: string) {
    const q = question.trim();
    if (!q || pending) return;
    setError(null);
    setInput("");
    setPending({ question: q, content: "", status: null, citations: [] });

    const abort = new AbortController();
    abortRef.current = abort;
    stoppedByUser.current = false;
    let conv = conversation;
    try {
      if (!conv) {
        conv = (await api.createConversation(scope.length ? scope : undefined)).conversation;
        setConversation(conv);
        router.replace(`/chat?c=${conv.id}`, { scroll: false });
      }
      let finished: MessageDto | null = null;
      await askQuestion(
        conv.id,
        q,
        (ev) => {
          if (ev.type === "status") setPending((p) => p && { ...p, status: ev.status });
          else if (ev.type === "delta") setPending((p) => p && { ...p, content: p.content + ev.text });
          else if (ev.type === "citations") setPending((p) => p && { ...p, citations: ev.citations });
          else if (ev.type === "done") finished = ev.message;
          else if (ev.type === "error") throw new ApiError(500, ev.code, ev.message);
        },
        abort.signal,
      );
      if (!finished) throw new ApiError(500, "INTERNAL", "The answer stream ended unexpectedly. Please try again.");
      const answer: MessageDto = finished;
      const userMsg: MessageDto = { id: `local-${answer.id}`, role: "user", content: q, status: null, citations: [], createdAt: answer.createdAt };
      setMessages((m) => [...m, userMsg, answer]);
      if (answer.citations.length) setPanel({ messageId: answer.id, index: answer.citations[0]!.index });
      void loadSidebar();
    } catch (err) {
      if (abort.signal.aborted) {
        if (stoppedByUser.current) {
          setInput(q); // stopped: the unanswered question goes back into the box
          toast("info", "Answer stopped", "Your question is back in the box if you want to rephrase it.");
        }
        return;
      }
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
      setInput(q); // let them retry without retyping
    } finally {
      setPending(null);
      abortRef.current = null;
    }
  }

  async function removeConversation(id: string) {
    await api.deleteConversation(id).catch(() => undefined);
    setConversations((c) => c.filter((x) => x.id !== id));
    if (conversation?.id === id) {
      setConversation(null);
      router.replace("/chat");
    }
  }

  const panelMessage = panel ? messages.find((m) => m.id === panel.messageId) : undefined;
  const suggestions = useMemo(() => {
    const pool = (scope.length ? readyDocs.filter((d) => scope.includes(d.id)) : readyDocs).flatMap((d) => d.suggestedQuestions);
    return pool.slice(0, 4);
  }, [readyDocs, scope]);
  const followUps = useMemo(() => {
    const asked = new Set(messages.filter((m) => m.role === "user").map((m) => m.content.toLowerCase()));
    const ids = conversation?.documentIds;
    const docs = ids ? readyDocs.filter((d) => ids.includes(d.id)) : readyDocs;
    return docs
      .flatMap((d) => d.suggestedQuestions)
      .filter((q) => !asked.has(q.toLowerCase()))
      .slice(0, 3);
  }, [messages, conversation, readyDocs]);

  return (
    <div className="flex h-full">
      {/* ---- conversation list */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="p-3">
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => {
              abortRef.current?.abort();
              setConversation(null);
              setMessages([]);
              setScope([]);
              router.push("/chat");
            }}
          >
            <Icons.plus /> New conversation
          </Button>
        </div>
        <ul className="flex-1 overflow-y-auto px-2 pb-3">
          {conversations.length === 0 && <li className="px-3 py-6 text-center text-xs text-slate-400">No conversations yet</li>}
          {conversations.map((c, i) => (
            <li key={c.id} className="group relative">
              {groupLabel(c.updatedAt) !== (i > 0 ? groupLabel(conversations[i - 1]!.updatedAt) : null) && (
                <p className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{groupLabel(c.updatedAt)}</p>
              )}
              <Link
                href={`/chat?c=${c.id}`}
                className={cx(
                  "block truncate rounded-md py-2 pl-3 pr-8 text-sm",
                  c.id === urlId ? "bg-slate-100 font-medium text-slate-900" : "text-slate-600 hover:bg-slate-50",
                )}
              >
                <span className="block truncate">{c.title}</span>
                <span className="block text-[11px] font-normal text-slate-400">{timeAgo(c.updatedAt)}</span>
              </Link>
              <button
                onClick={() => void removeConversation(c.id)}
                className="absolute bottom-2 right-1 hidden rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700 group-hover:block"
                aria-label="Delete conversation"
              >
                <Icons.trash className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </aside>

      {/* ---- messages */}
      <section className="flex min-w-0 flex-1 flex-col">
        <ScopeBar
          conversation={conversation}
          readyDocs={readyDocs}
          scope={scope}
          setScope={setScope}
          docTitle={docTitle}
        />

        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
            {loading && (
              <div className="flex justify-center py-12 text-slate-400">
                <Spinner />
              </div>
            )}
            {notFound && <Alert tone="neutral">This conversation doesn't exist or was deleted.</Alert>}

            {!loading && !notFound && messages.length === 0 && !pending && (
              <EmptyState hasDocs={readyDocs.length > 0} suggestions={suggestions} onAsk={(q) => void send(q)} />
            )}

            {messages.map((m) =>
              m.role === "user" ? (
                <UserBubble key={m.id} text={m.content} />
              ) : (
                <AssistantMessage
                  key={m.id}
                  content={m.content}
                  status={m.status}
                  citations={m.citations}
                  activeCitation={panel?.messageId === m.id ? panel.index : null}
                  onCite={(n) => setPanel({ messageId: m.id, index: n })}
                />
              ),
            )}

            {pending && (
              <>
                <UserBubble text={pending.question} />
                <AssistantMessage
                  content={pending.content}
                  status={pending.status}
                  citations={pending.citations}
                  streaming
                  activeCitation={null}
                  onCite={() => undefined}
                  onStop={() => {
                    stoppedByUser.current = true;
                    abortRef.current?.abort();
                  }}
                />
              </>
            )}
            {!pending && messages.length > 0 && followUps.length > 0 && (
              <div className="ml-10 flex animate-fade-in flex-col gap-1.5">
                <p className="text-xs font-medium text-slate-400">You could also ask</p>
                <div className="flex flex-wrap gap-2">
                  {followUps.map((q) => (
                    <button
                      key={q}
                      onClick={() => void send(q)}
                      className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-left text-xs text-slate-700 transition-all hover:-translate-y-px hover:border-brand-500 hover:text-brand-700 hover:shadow-sm"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {error && <Alert>{error}</Alert>}
            <div ref={bottomRef} />
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
          className="border-t border-slate-200 bg-white p-3"
        >
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              rows={1}
              maxLength={MAX_QUESTION_LENGTH}
              placeholder={readyDocs.length ? "Ask a question about your documents…" : "Upload a document first"}
              disabled={!!pending || notFound}
              className="max-h-40 min-h-11 flex-1 resize-none rounded-xl border border-slate-300 px-4 py-2.5 text-[15px] outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:bg-slate-50"
            />
            <Button type="submit" className="h-11" disabled={!input.trim() || notFound} loading={!!pending} aria-label="Send">
              {!pending && <Icons.send />}
            </Button>
          </div>
          <p className="mx-auto mt-1.5 max-w-3xl text-center text-xs text-slate-400">
            Answers come only from your documents · hover a number to preview its source · Enter to send, Shift+Enter for a new line
          </p>
        </form>
      </section>

      {/* ---- sources */}
      {panelMessage && panelMessage.citations.length > 0 && (
        <div className="fixed inset-0 z-20 bg-slate-900/30 lg:static lg:z-auto lg:w-96 lg:shrink-0 lg:bg-transparent">
          <div className="ml-auto h-full w-full max-w-md lg:max-w-none">
            <CitationPanel
              citations={panelMessage.citations}
              active={panel!.index}
              onSelect={(n) => setPanel({ messageId: panelMessage.id, index: n })}
              onClose={() => setPanel(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function ScopeBar({
  conversation,
  readyDocs,
  scope,
  setScope,
  docTitle,
}: {
  conversation: ConversationDto | null;
  readyDocs: DocumentDto[];
  scope: string[];
  setScope: (s: string[]) => void;
  docTitle: (id: string) => string;
}) {
  const [open, setOpen] = useState(false);

  if (conversation) {
    const ids = conversation.documentIds;
    return (
      <div className="border-b border-slate-200 bg-white px-4 py-2 text-xs text-slate-500">
        Searching:{" "}
        {ids === null ? (
          <span className="font-medium text-slate-700">all your documents</span>
        ) : ids.length === 0 ? (
          <span className="font-medium text-amber-700">no documents (the selected ones were deleted)</span>
        ) : (
          <span className="font-medium text-slate-700">{ids.map(docTitle).join(", ")}</span>
        )}
      </div>
    );
  }

  return (
    <div className="relative border-b border-slate-200 bg-white px-4 py-2 text-xs text-slate-500">
      Search in:{" "}
      <button onClick={() => setOpen((o) => !o)} className="font-medium text-brand-700 hover:underline">
        {scope.length === 0 ? "all documents" : `${scope.length} selected document${scope.length > 1 ? "s" : ""}`} ▾
      </button>
      {open && (
        <div className="absolute left-4 top-full z-10 mt-1 w-80 rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
          <label className="flex items-center gap-2 rounded px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
            <input type="radio" checked={scope.length === 0} onChange={() => setScope([])} />
            All documents
          </label>
          <div className="my-1 border-t border-slate-100" />
          <div className="max-h-64 overflow-y-auto">
            {readyDocs.map((d) => (
              <label key={d.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={scope.includes(d.id)}
                  onChange={(e) => setScope(e.target.checked ? [...scope, d.id] : scope.filter((x) => x !== d.id))}
                />
                <span className="truncate">{d.title}</span>
              </label>
            ))}
          </div>
          <div className="mt-1 flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyState({ hasDocs, suggestions, onAsk }: { hasDocs: boolean; suggestions: string[]; onAsk: (q: string) => void }) {
  if (!hasDocs) {
    return (
      <div className="py-16 text-center">
        <p className="text-slate-600">You don't have any ready documents yet.</p>
        <Link href="/documents" className="mt-2 inline-block text-sm font-medium text-brand-700 hover:underline">
          Upload a document →
        </Link>
      </div>
    );
  }
  return (
    <div className="py-12 text-center">
      <h2 className="text-lg font-semibold text-slate-900">Ask anything about your documents</h2>
      <p className="mt-1 text-sm text-slate-500">If the answer isn't in them, you'll be told so — not given a guess.</p>
      {suggestions.length > 0 && (
        <div className="mx-auto mt-6 grid max-w-xl gap-2 sm:grid-cols-2">
          {suggestions.map((q) => (
            <button
              key={q}
              onClick={() => onAsk(q)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm text-slate-700 hover:border-brand-500 hover:text-brand-700"
            >
              {q}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function groupLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return "Earlier";
}
