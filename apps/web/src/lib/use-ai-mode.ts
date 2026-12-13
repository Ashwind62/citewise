"use client";

import { useEffect, useState } from "react";

/** "offline" when the server has no AI keys (keyword search, quoted answers); null until known. */
export function useAiMode(): "live" | "offline" | null {
  const [mode, setMode] = useState<"live" | "offline" | null>(null);
  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((h: { aiMode?: string }) => setMode(h.aiMode === "offline" ? "offline" : "live"))
      .catch(() => undefined);
  }, []);
  return mode;
}
