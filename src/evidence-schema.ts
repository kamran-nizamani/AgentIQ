import type { Evidence, EvidenceBundle, EvidenceKind, EvidenceSource } from "./evidence.js";
export const EVIDENCE_SCHEMA_VERSION = "1.0";

const kinds: ReadonlySet<string> = new Set<EvidenceKind>([
  "repository", "workflow-run", "workflow-job", "job", "step", "test-suite", "test-case",
  "diff", "pull-request", "commit", "review", "comment", "coverage",
]);
const sources: ReadonlySet<string> = new Set<EvidenceSource>([
  "github", "github-actions", "test-report", "git-diff", "pull-request", "generic",
]);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function isEvidence(value: unknown): value is Evidence {
  if (!record(value)) return false;
  const p = value.provenance;
  return typeof value.id === "string" &&
    typeof value.kind === "string" && kinds.has(value.kind) &&
    typeof value.timestamp === "string" &&
    record(p) && typeof p.source === "string" && sources.has(p.source) &&
    typeof p.sourceId === "string" && typeof p.collectedAt === "string" &&
    typeof p.schemaVersion === "string" && record(value.data);
}

export function validateEvidenceBundle(value: unknown): value is EvidenceBundle {
  return record(value) && value.schemaVersion === EVIDENCE_SCHEMA_VERSION &&
    Array.isArray(value.evidence) && value.evidence.every(isEvidence);
}
