"use client";

import { SUPPORTED_EXTENSIONS, type DocumentDto } from "@citewise/shared";
import { useCallback, useRef, useState } from "react";
import { ApiError, uploadFile } from "@/lib/api";
import { Alert, Button, Icons, Modal, cx } from "./ui";

interface Duplicate {
  file: File;
  existing: { id: string; title: string };
}

/**
 * Drop zone + file picker. Handles the "a document with this name already exists" case by asking,
 * because guessing wrong either keeps answering from an outdated version or overwrites something
 * the user meant to keep.
 */
export function UploadZone({ onUploaded }: { onUploaded: (doc: DocumentDto) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<{ name: string; fraction: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null);

  const send = useCallback(
    async (file: File, opts: { documentId?: string; confirmNew?: boolean } = {}) => {
      setError(null);
      setProgress({ name: file.name, fraction: 0 });
      try {
        const { document } = await uploadFile(file, opts, (fraction) => setProgress({ name: file.name, fraction }));
        onUploaded(document);
      } catch (err) {
        const body = err instanceof ApiError ? (err.body as { possibleDuplicateOf?: Duplicate["existing"] } | undefined) : undefined;
        if (err instanceof ApiError && err.status === 409 && body?.possibleDuplicateOf) {
          setDuplicate({ file, existing: body.possibleDuplicateOf });
        } else {
          setError(err instanceof ApiError ? err.message : "Upload failed.");
        }
      } finally {
        setProgress(null);
      }
    },
    [onUploaded],
  );

  const pick = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
      setError(`Unsupported file type. Upload ${SUPPORTED_EXTENSIONS.join(", ")}.`);
      return;
    }
    void send(file);
  };

  return (
    <>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          pick(e.dataTransfer.files);
        }}
        className={cx(
          "flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors",
          dragging ? "border-brand-500 bg-brand-50" : "border-slate-300 bg-white",
        )}
      >
        {progress ? (
          <div className="w-full max-w-sm">
            <p className="mb-2 truncate text-sm font-medium text-slate-700">Uploading {progress.name}</p>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div className="h-full bg-brand-500 transition-[width]" style={{ width: `${Math.round(progress.fraction * 100)}%` }} />
            </div>
          </div>
        ) : (
          <>
            <Icons.upload className="h-8 w-8 text-slate-400" />
            <div>
              <p className="text-sm font-medium text-slate-800">Drop a file here, or</p>
              <Button variant="secondary" size="sm" className="mt-2" onClick={() => inputRef.current?.click()}>
                Choose a file
              </Button>
            </div>
            <p className="text-xs text-slate-500">PDF, Word (.docx), text or markdown. Long PDFs with tables are fine.</p>
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={SUPPORTED_EXTENSIONS.join(",")}
          className="hidden"
          onChange={(e) => {
            pick(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {error && <Alert className="mt-3">{error}</Alert>}

      <Modal
        open={!!duplicate}
        title="A document with this name already exists"
        onClose={() => setDuplicate(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDuplicate(null)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                const d = duplicate!;
                setDuplicate(null);
                void send(d.file, { confirmNew: true });
              }}
            >
              Keep both
            </Button>
            <Button
              onClick={() => {
                const d = duplicate!;
                setDuplicate(null);
                void send(d.file, { documentId: d.existing.id });
              }}
            >
              Replace with new version
            </Button>
          </>
        }
      >
        <p>
          You already have <strong>{duplicate?.existing.title}</strong>. Is <strong>{duplicate?.file.name}</strong> a newer version of it?
        </p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-slate-600">
          <li>
            <strong>Replace with new version:</strong> answers will come only from the new file. The old version's content is removed once the
            new one is ready.
          </li>
          <li>
            <strong>Keep both:</strong> they become two separate documents.
          </li>
        </ul>
      </Modal>
    </>
  );
}

/** Hidden input + button for uploading a new version of a specific document. */
export function NewVersionButton({ documentId, onUploaded }: { documentId: string; onUploaded: (doc: DocumentDto) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button variant="secondary" size="sm" loading={busy} onClick={() => inputRef.current?.click()}>
        <Icons.upload /> New version
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept={SUPPORTED_EXTENSIONS.join(",")}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          setError(null);
          try {
            onUploaded((await uploadFile(file, { documentId }, () => undefined)).document);
          } catch (err) {
            setError(err instanceof ApiError ? err.message : "Upload failed.");
          } finally {
            setBusy(false);
          }
        }}
      />
      {error && <span className="text-xs text-red-600">{error}</span>}
    </>
  );
}
