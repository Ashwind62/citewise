"use client";

import type { DocumentDto } from "@citewise/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { DeleteDocumentButton } from "@/components/delete-document";
import { DocumentStatus } from "@/components/document-status";
import { useToast } from "@/components/toast";
import { Alert, Button, FileTypeIcon, Icons, timeAgo } from "@/components/ui";
import { UploadZone } from "@/components/upload";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { useDocuments } from "@/lib/use-documents";

export default function DocumentsPage() {
  const { documents, error, upsert, remove, refresh } = useDocuments();
  const router = useRouter();
  const toast = useToast();
  const [starting, setStarting] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  async function askAbout(documentId: string) {
    setStarting(documentId);
    try {
      const { conversation } = await api.createConversation([documentId]);
      router.push(`/chat?c=${conversation.id}`);
    } catch {
      toast("error", "Couldn't start a conversation", "Please try again.");
    } finally {
      setStarting(null);
    }
  }

  const stats = useMemo(() => {
    const docs = documents ?? [];
    return {
      total: docs.length,
      ready: docs.filter((d) => d.currentVersion).length,
      processing: docs.filter((d) => d.pendingVersion && d.pendingVersion.status !== "failed").length,
      pages: docs.reduce((n, d) => n + (d.currentVersion?.pageCount ?? 0), 0),
    };
  }, [documents]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!documents || !q) return documents;
    return documents.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.topics.some((t) => t.toLowerCase().includes(q)) ||
        (d.currentVersion ?? d.pendingVersion)?.filename.toLowerCase().includes(q),
    );
  }, [documents, query]);

  return (
    <main className="mx-auto h-full max-w-5xl overflow-y-auto px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Your documents</h1>
          <p className="mt-1 text-sm text-slate-500">Private to your account. Answers only ever come from these files.</p>
        </div>
        {stats.ready > 0 && (
          <Link href="/chat">
            <Button>
              <Icons.chat /> Ask across all documents
            </Button>
          </Link>
        )}
      </div>

      {documents && documents.length > 0 && (
        <dl className="mb-6 grid animate-fade-in grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Documents" value={stats.total} />
          <Stat label="Ready to ask" value={stats.ready} tone="emerald" />
          <Stat label="Processing" value={stats.processing} tone={stats.processing ? "brand" : undefined} pulse={stats.processing > 0} />
          <Stat label="Pages indexed" value={stats.pages} />
        </dl>
      )}

      <UploadZone
        onUploaded={(doc) => {
          upsert(doc);
          toast("success", "Upload received", `“${doc.title}” is being processed. You can keep working.`);
        }}
      />

      <section className="mt-8">
        {documents && documents.length > 3 && (
          <div className="relative mb-3">
            <Icons.search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by title, file name or topic…"
              className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
          </div>
        )}

        {error && <Alert>{error}</Alert>}
        {documents === null && !error && <ListSkeleton />}
        {documents?.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 bg-white py-12 text-center">
            <Icons.file className="h-8 w-8 text-slate-300" />
            <p className="text-sm font-medium text-slate-700">No documents yet</p>
            <p className="max-w-sm text-xs text-slate-500">
              Upload a PDF, Word file, Markdown or text file above. Try the sample handbook in the repo&apos;s <code>samples/</code> folder.
            </p>
          </div>
        )}
        {visible && visible.length === 0 && documents && documents.length > 0 && (
          <p className="py-8 text-center text-sm text-slate-500">No documents match “{query}”.</p>
        )}

        {visible && visible.length > 0 && (
          <ul className="flex flex-col gap-3">
            {visible.map((doc, i) => (
              <DocumentRow
                key={doc.id}
                doc={doc}
                index={i}
                starting={starting === doc.id}
                onAsk={() => void askAbout(doc.id)}
                onRetry={async () => {
                  await api.retryVersion(doc.id, doc.pendingVersion!.id).catch(() => undefined);
                  await refresh();
                  toast("info", "Retrying", `Processing “${doc.title}” again.`);
                }}
                onDeleted={() => {
                  remove(doc.id);
                  toast("success", "Document deleted", "The file, its passages and every answer quoting it are gone.");
                }}
              />
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function Stat({ label, value, tone, pulse }: { label: string; value: number; tone?: "emerald" | "brand" | undefined; pulse?: boolean }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
        {pulse && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-500" />}
        {label}
      </dt>
      <dd
        className={
          tone === "emerald"
            ? "mt-1 text-2xl font-semibold text-emerald-700"
            : tone === "brand"
              ? "mt-1 text-2xl font-semibold text-brand-700"
              : "mt-1 text-2xl font-semibold text-slate-900"
        }
      >
        {value.toLocaleString()}
      </dd>
    </div>
  );
}

function DocumentRow({
  doc,
  index,
  starting,
  onAsk,
  onRetry,
  onDeleted,
}: {
  doc: DocumentDto;
  index: number;
  starting: boolean;
  onAsk: () => void;
  onRetry: () => Promise<void>;
  onDeleted: () => void;
}) {
  const v = doc.currentVersion ?? doc.pendingVersion;
  const failed = doc.pendingVersion?.status === "failed" ? doc.pendingVersion : null;
  return (
    <li
      style={{ animationDelay: `${Math.min(index, 8) * 40}ms` }}
      className="group flex animate-fade-in-up flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-4 transition-all hover:border-slate-300 hover:shadow-md md:flex-row md:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
      <FileTypeIcon mimeType={v?.mimeType} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <Link href={`/documents/${doc.id}`} className="truncate font-medium text-slate-900 hover:text-brand-700">
            {doc.title}
          </Link>
          {doc.injectionFlags.length > 0 && (
            <span title="Contains text that looks like instructions to an AI. It is treated as plain data." className="shrink-0 text-amber-600">
              <Icons.warning className="h-3.5 w-3.5" />
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-slate-500">
          {v && (
            <>
              {formatBytes(v.sizeBytes)}
              {v.pageCount ? ` · ${v.pageCount} pages` : ""} ·{" "}
            </>
          )}
          updated {timeAgo(doc.updatedAt)}
        </p>
        {doc.topics.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {doc.topics.slice(0, 4).map((t) => (
              <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                {t.replace(/^\d+\.\s*/, "")}
              </span>
            ))}
            {doc.topics.length > 4 && <span className="px-1 py-0.5 text-[11px] text-slate-400">+{doc.topics.length - 4} more</span>}
          </div>
        )}
        {failed?.errorMessage && (
          <p className="mt-1.5 text-xs text-red-600">
            {failed.errorMessage}
            {failed.errorCode === "PROVIDER_UNAVAILABLE" && (
              <button className="ml-2 font-medium text-brand-700 hover:underline" onClick={() => void onRetry()}>
                Try again
              </button>
            )}
          </p>
        )}
      </div>
      </div>
      <div className="w-full md:w-48">
        <DocumentStatus doc={doc} />
      </div>
      <div className="flex items-center gap-1">
        <Button
          variant="secondary"
          size="sm"
          disabled={!doc.currentVersion}
          loading={starting}
          onClick={onAsk}
          title={doc.currentVersion ? "Ask questions about this document" : "Available once processing finishes"}
        >
          <Icons.chat className="h-3.5 w-3.5" /> Ask
        </Button>
        <DeleteDocumentButton documentId={doc.id} title={doc.title} onDeleted={onDeleted} />
      </div>
    </li>
  );
}

function ListSkeleton() {
  return (
    <ul className="flex flex-col gap-3" aria-label="Loading documents">
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-4">
          <div className="skeleton h-10 w-10" />
          <div className="flex-1 space-y-2">
            <div className="skeleton h-4 w-1/3" />
            <div className="skeleton h-3 w-1/4" />
          </div>
          <div className="skeleton h-8 w-20" />
        </li>
      ))}
    </ul>
  );
}
