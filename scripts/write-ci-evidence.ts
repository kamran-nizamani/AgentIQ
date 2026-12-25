import { readFileSync, writeFileSync } from "node:fs";
import { parseTestReport } from "../src/test-report-parser.js";

const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: workflowRunId, GITHUB_RUN_ATTEMPT: attempt,
  GITHUB_SHA: commitSha, GITHUB_WORKFLOW: workflowName } = process.env;
const runAttempt = Number(attempt);
if (!repository || !workflowRunId || !commitSha || !workflowName ||
    !Number.isSafeInteger(runAttempt) || runAttempt < 1) {
  throw new Error("Missing GitHub Actions run provenance.");
}

const report = parseTestReport(readFileSync("test-results.json", "utf8"), "vitest-json");
const { total, passed, failed, skipped } = report;
if (total <= 0 || passed + failed + skipped !== total) {
  throw new Error("Incomplete test report: counts must reconcile.");
}

const timestamp = new Date().toISOString();
const identity = workflowRunId + ":" + runAttempt;
const common = { repository, workflowRunId, runAttempt, commitSha };
const bundle = {
  schemaVersion: "1.0",
  evidence: [
    {
      id: "github-actions:run:" + identity,
      kind: "workflow-run",
      timestamp,
      provenance: { source: "github-actions", sourceId: identity, collectedAt: timestamp, schemaVersion: "1.0" },
      data: { ...common, workflowName }
    },
    {
      id: "test-suite:vitest:" + identity,
      kind: "test-suite",
      timestamp,
      provenance: { source: "test-report", sourceId: "vitest:" + identity + ":" + commitSha, collectedAt: timestamp, schemaVersion: "1.0" },
      data: { ...common, framework: "vitest", total, passed, failed, skipped }
    }
  ]
};
writeFileSync("agentiq-evidence.json", JSON.stringify(bundle, null, 2) + "\n");
