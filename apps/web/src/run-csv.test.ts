import { describe, expect, it } from "vitest";
import { exportRunCsv } from "./run-csv";

const row = {
  runId: "123456", repository: "owner/repo", workflow: 'CI, "test"', branch: "feature/example",
  commitSha: "a".repeat(40), runAttempt: 2, score: 40, grade: "F", outcome: "failure",
  durationMs: 120000, storedAt: "2026-12-27T10:02:00Z", evidenceScope: "workflow-summary" as const,
  scoreStatus: "provisional", testEvidenceAvailable: false, diffEvidenceAvailable: false,
};

describe("run snapshot CSV", () => {
  it("exports the actual scope, attempt, revision, score and coverage alongside escaped metadata", () => {
    const csv = exportRunCsv([row]);
    expect(csv).toBe('\uFEFFrunId,repository,workflow,branch,commitSha,runAttempt,score,grade,outcome,durationMs,storedAt,evidenceScope,scoreStatus,testEvidenceAvailable,diffEvidenceAvailable\r\n' +
      '"123456","owner/repo","CI, ""test""","feature/example","' + row.commitSha + '","2","40","F","failure","120000","2026-12-27T10:02:00Z","workflow-summary","provisional","false","false"');
  });
  it("does not fill in metadata for old snapshots or mutate records", () => {
    const old = { ...row, runAttempt: undefined, evidenceScope: undefined };
    const before = { ...old };
    expect(exportRunCsv([old])).toContain('","",\"40\"');
    expect(exportRunCsv([old])).toContain('"unknown","provisional","false","false"');
    expect(old).toEqual(before);
  });
  it.each(["=1+1", " @SUM(1)", "\ttext", "＋3", "\u0001-5"])("defensively quotes formula-like GitHub metadata (%s)", branch => {
    expect(exportRunCsv([{ ...row, branch }])).toContain('"' + "'" + branch + '"');
  });
});
