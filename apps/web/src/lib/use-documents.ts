"use client";

import type { DocumentDto } from "@citewise/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { isWorking } from "./format";

const POLL_MS = 2000;
const IDLE_POLL_MS = 30_000;

/** The document list, refreshed every 2s while anything is processing (30s otherwise). */
export function useDocuments() {
  const [documents, setDocuments] = useState<DocumentDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopped = useRef(false);

  const load = useCallback(async () => {
    try {
      const { documents } = await api.listDocuments();
      setDocuments(documents);
      setError(null);
      return documents;
    } catch {
      setError("Could not load your documents.");
      return null;
    }
  }, []);

  /** Fetch now, then keep polling at a pace that depends on whether anything is busy. */
  const poll = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    const docs = await load();
    if (stopped.current) return;
    const busy = docs?.some((d) => isWorking(d.pendingVersion) || isWorking(d.currentVersion));
    timer.current = setTimeout(() => void poll(), busy ? POLL_MS : IDLE_POLL_MS);
  }, [load]);

  useEffect(() => {
    stopped.current = false;
    void poll();
    return () => {
      stopped.current = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [poll]);

  /** Insert/replace one document locally (after an upload) and restart fast polling. */
  const upsert = useCallback(
    (doc: DocumentDto) => {
      setDocuments((prev) => [doc, ...(prev ?? []).filter((d) => d.id !== doc.id)]);
      void poll();
    },
    [poll],
  );

  const remove = useCallback((id: string) => setDocuments((prev) => prev?.filter((d) => d.id !== id) ?? prev), []);

  return { documents, error, refresh: poll, upsert, remove };
}
