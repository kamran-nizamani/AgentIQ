import { evidenceScopeValue, recordedRunAttempt, type RunScopeFields } from "./run-evidence-scope";

interface RunExportRow extends RunScopeFields {
  runId: string;
  repository: string;
  workflow: string;
  branch: string;
  commitSha: string;
  score: number;
  grade: string;
  outcome: string;
  durationMs: number;
  storedAt: string;
  scoreStatus: string;
  testEvidenceAvailable: boolean;
  diffEvidenceAvailable: boolean;
}

// All cells are quoted; conservatively escape formula-like string prefixes.
// Spreadsheet re-import/re-save behavior differs, so import as text.
function escapeCell(value: unknown): string {
  let text = String(value ?? "");
  if (typeof value === "string" && (/^[\s\p{Cc}]*[=+\-@＝＋－＠]/u.test(text) || /^\s*[\t\r\n]/u.test(text))) {
    text = "'" + text;
  }
  return '"' + text.replace(/"/g, '""') + '"';
}

const columns = ["runId", "repository", "workflow", "branch", "commitSha", "runAttempt", "score", "grade", "outcome", "durationMs", "storedAt", "evidenceScope", "scoreStatus", "testEvidenceAvailable", "diffEvidenceAvailable"] as const;

export function exportRunCsv(rows: readonly RunExportRow[]): string {
  return "\uFEFF" + [columns.join(","), ...rows.map(row => {
    const record = { ...row, evidenceScope: evidenceScopeValue(row.evidenceScope), runAttempt: recordedRunAttempt(row.runAttempt) };
    return columns.map(key => escapeCell(record[key])).join(",");
  })].join("\r\n");
}
