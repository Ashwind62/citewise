"use client";

import type { DocumentDto, DocumentVersionDto } from "@citewise/shared";
import { isWorking, progressFraction, progressLabel } from "@/lib/format";
import { Badge, Icons } from "./ui";

export function ProgressBar({ version }: { version: DocumentVersionDto }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div
          className="h-full rounded-full bg-brand-500 transition-[width] duration-700"
          style={{ width: `${Math.round(progressFraction(version) * 100)}%` }}
        />
      </div>
      <span className="text-xs text-slate-500">{progressLabel(version)}</span>
    </div>
  );
}

/** One-line status for a document, from the user's point of view: "can I ask about this yet?" */
export function DocumentStatus({ doc }: { doc: DocumentDto }) {
  const current = doc.currentVersion;
  const pending = doc.pendingVersion;

  if (!current) {
    if (pending && isWorking(pending)) return <ProgressBar version={pending} />;
    if (pending?.status === "failed") return <Badge tone="red">Failed</Badge>;
    return <Badge>Not ready</Badge>;
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone="green">
        <Icons.check className="h-3 w-3" /> Ready
      </Badge>
      {current.versionNumber > 1 && <Badge tone="blue">v{current.versionNumber}</Badge>}
      {pending && isWorking(pending) && <Badge tone="amber">v{pending.versionNumber} processing</Badge>}
      {pending?.status === "failed" && <Badge tone="red">v{pending.versionNumber} failed</Badge>}
      {current.transcribedPages.length > 0 && (
        <Badge tone="slate" title={`Pages ${current.transcribedPages.join(", ")} were scanned images, transcribed by AI`}>
          {current.transcribedPages.length} transcribed {current.transcribedPages.length === 1 ? "page" : "pages"}
        </Badge>
      )}
      {doc.injectionFlags.length > 0 && (
        <Badge tone="amber" title="This document contains text that looks like instructions aimed at an AI. It is treated as plain content.">
          <Icons.warning className="h-3 w-3" /> Suspicious text
        </Badge>
      )}
    </div>
  );
}
