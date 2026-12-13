import type { DocumentVersionDto, IngestionProgress } from "@citewise/shared";

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const STAGE_LABEL: Record<IngestionProgress["stage"], string> = {
  queued: "Waiting to start",
  parsing: "Reading pages",
  chunking: "Splitting into passages",
  embedding: "Indexing for search",
  enriching: "Writing overview",
  finalizing: "Finishing up",
};

export function progressLabel(v: DocumentVersionDto): string {
  if (v.status === "queued") return STAGE_LABEL.queued;
  const p = v.progress;
  if (!p) return "Processing";
  const label = STAGE_LABEL[p.stage];
  return p.total > 0 ? `${label} (${p.done}/${p.total})` : label;
}

export function progressFraction(v: DocumentVersionDto): number {
  const order: IngestionProgress["stage"][] = ["queued", "parsing", "chunking", "embedding", "enriching", "finalizing"];
  const p = v.progress;
  if (!p) return 0.03;
  const step = order.indexOf(p.stage);
  const within = p.total > 0 ? p.done / p.total : 0.5;
  return Math.min(0.98, (step + within) / order.length);
}

export const isWorking = (v: DocumentVersionDto | null | undefined): boolean =>
  !!v && (v.status === "queued" || v.status === "processing");
