"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Alert, Button, Icons, Modal } from "./ui";

/** Delete with an explicit, honest confirmation of what "delete" removes (R6). */
export function DeleteDocumentButton({
  documentId,
  title,
  onDeleted,
  size = "sm",
}: {
  documentId: string;
  title: string;
  onDeleted: () => void;
  size?: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await api.deleteDocument(documentId);
      setOpen(false);
      onDeleted();
    } catch (err) {
      // Already gone (404) is the outcome the user wanted.
      if (err instanceof ApiError && err.status === 404) {
        setOpen(false);
        onDeleted();
      } else {
        setError(err instanceof ApiError ? err.message : "Delete failed. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="ghost" size={size} onClick={() => setOpen(true)} aria-label={`Delete ${title}`} title="Delete">
        <Icons.trash />
      </Button>
      <Modal
        open={open}
        title={`Delete "${title}"?`}
        onClose={() => !busy && setOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={confirm} loading={busy}>
              Delete permanently
            </Button>
          </>
        }
      >
        <p>This permanently removes:</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-600">
          <li>the file and every version of it</li>
          <li>its search index and AI overview</li>
          <li>past answers that quoted it (they will show as removed)</li>
        </ul>
        <p className="mt-3">This can't be undone.</p>
        {error && <Alert className="mt-3">{error}</Alert>}
      </Modal>
    </>
  );
}
