export type RunEvidenceScope = "workflow-summary" | "run-detail";

export interface RunScopeFields {
  evidenceScope?: RunEvidenceScope;
  runAttempt?: number | null;
}

export function evidenceScopeValue(scope: unknown): RunEvidenceScope | "unknown" {
  return scope === "workflow-summary" || scope === "run-detail" ? scope : "unknown";
}

export function evidenceScopeLabel(scope: unknown): string {
  switch (evidenceScopeValue(scope)) {
    case "workflow-summary": return "Workflow summary";
    case "run-detail": return "Evidence detail";
    default: return "Scope not recorded";
  }
}

export function recordedRunAttempt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}
