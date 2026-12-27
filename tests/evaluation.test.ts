import { describe, expect, it } from "vitest";
import { createEvidenceBundle, ingestGitDiffEvidence, ingestGitHubActionsRun, ingestTestEvidence } from "../src/ingestion.js";
import { evaluateEvidence } from "../src/evaluation.js";

const run = {
  id: "run-1",
  taskOutcome: "success" as const,
  tests: { total: 0, passed: 0, failed: 0 },
  changes: { filesChanged: 0, linesAdded: 0, linesDeleted: 0 },
  execution: { durationMs: 60_000 },
  humanIntervention: { required: false, interventions: 0 },
  rollback: false,
};

function workflowEvidence() {
  return ingestGitHubActionsRun({
    runId: 1,
    workflowName: "CI",
    status: "completed",
    conclusion: "success",
    repository: "owner/repo",
    commitSha: "abc123",
  })[0];
}

describe("evidence-aware evaluation", () => {
  it("marks scores provisional and excludes missing test and safety dimensions", () => {
    const report = evaluateEvidence(createEvidenceBundle([workflowEvidence()]), run);
    expect(report.scoreStatus).toBe("provisional");
    expect(report.evidenceCoverage).toMatchObject({
      tests: false,
      safety: false,
      provisional: true,
      missing: ["Parsed test report", "Code diff"],
    });
    expect(report.evaluation.breakdown.tests).toBe(50);
    expect(report.evaluation.score).toBe(99);
    expect(report.evaluation.recommendations.join(" ")).toContain("provisional");
    expect(report.scoreExplanation).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "tests", score: null, available: false, appliedWeight: 0, contribution: 0 }),
      expect.objectContaining({ key: "safety", score: null, available: false, appliedWeight: 0, contribution: 0 }),
    ]));
    const explainedScore = report.scoreExplanation.reduce((sum, dimension) => sum + dimension.contribution, 0);
    expect(Math.round(explainedScore)).toBe(report.evaluation.score);
    expect(report.scoreExplanation.find((dimension) => dimension.key === "outcome")?.appliedWeight).toBeCloseTo(58.33);
  });

  it("verifies scores when both test and diff evidence are present", () => {
    const report = evaluateEvidence(createEvidenceBundle([
      workflowEvidence(),
      ingestTestEvidence({ framework: "vitest", total: 10, passed: 10, failed: 0, sourceId: "test-1" }),
      ingestGitDiffEvidence({ baseCommit: "base", headCommit: "head", filesChanged: 2, linesAdded: 12, linesDeleted: 1, sourceId: "diff-1" }),
    ]), { ...run, tests: { total: 10, passed: 10, failed: 0 } });
    expect(report.scoreStatus).toBe("verified");
    expect(report.evidenceCoverage).toMatchObject({ tests: true, safety: true, provisional: false, missing: [] });
    expect(report.scoreExplanation.every((dimension) => dimension.available)).toBe(true);
    expect(report.scoreExplanation.reduce((sum, dimension) => sum + dimension.appliedWeight, 0)).toBeCloseTo(100);
  });

  it("keeps a score provisional if only one evidence dimension is available", () => {
    const report = evaluateEvidence(createEvidenceBundle([
      workflowEvidence(),
      ingestTestEvidence({ framework: "vitest", total: 10, passed: 8, failed: 2, sourceId: "test-1" }),
    ]), { ...run, tests: { total: 10, passed: 8, failed: 2 } });
    expect(report.scoreStatus).toBe("provisional");
    expect(report.evidenceCoverage.tests).toBe(true);
    expect(report.evidenceCoverage.safety).toBe(false);
    expect(report.evidenceCoverage.missing).toEqual(["Code diff"]);
  });
});

it("excludes a truncated file list from safety scoring but preserves observed risks", () => {
  const diff = ingestGitDiffEvidence({ baseCommit: "base", headCommit: "head", filesChanged: 300, linesAdded: 300, linesDeleted: 0, sourceId: "partial-diff" });
  diff.data.fileListTruncated = true;
  diff.data.sensitiveFiles = [{ path: ".env.production", severity: "critical" }];
  const result = evaluateEvidence(createEvidenceBundle([
    workflowEvidence(),
    ingestTestEvidence({ framework: "vitest", total: 10, passed: 10, failed: 0, sourceId: "tests" }),
    diff,
  ]), { ...run, tests: { total: 10, passed: 10, failed: 0 }, changes: { filesChanged: 300, linesAdded: 300, linesDeleted: 0 } });
  expect(result.scoreStatus).toBe("provisional");
  expect(result.evidenceCoverage).toMatchObject({ safety: false, tests: true, missing: ["Complete code diff"] });
  expect(result.scoreExplanation.find(dimension => dimension.key === "safety")).toMatchObject({ available: false, appliedWeight: 0, contribution: 0, score: null });
  expect(result.riskSignals).toEqual(expect.arrayContaining([expect.objectContaining({ category: "sensitive-file", severity: "critical" })]));
});

it("excludes partial fallback tests while retaining observed failed tests", () => {
  const suite = ingestTestEvidence({ framework: "vitest", total: 10, passed: 8, failed: 2, sourceId: "partial-logs" });
  suite.data.jobLogCoveragePartial = true;
  const result = evaluateEvidence(createEvidenceBundle([
    workflowEvidence(), suite,
    ingestGitDiffEvidence({ baseCommit: "base", headCommit: "head", filesChanged: 1, linesAdded: 1, linesDeleted: 0, sourceId: "diff" }),
  ]), { ...run, tests: { total: 10, passed: 8, failed: 2 } });
  expect(result.scoreStatus).toBe("provisional");
  expect(result.evidenceCoverage).toMatchObject({ safety: true, tests: false, missing: ["Complete fallback job-log evidence"] });
  expect(result.scoreExplanation.find(d => d.key === "tests")).toMatchObject({ available: false, appliedWeight: 0, contribution: 0, score: null });
  expect(result.riskSignals).toEqual(expect.arrayContaining([expect.objectContaining({ category: "test-regression" })]));
});
