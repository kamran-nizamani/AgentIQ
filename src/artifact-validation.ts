import type { Evidence, EvidenceBundle, EvidenceSource } from "./evidence.js";
import { EVIDENCE_SCHEMA_VERSION, validateEvidenceBundle } from "./evidence-schema.js";

export interface ExpectedArtifactProvenance {
  repository: string;
  workflowRunId: string | number;
  commitSha: string;
  runAttempt?: number;
}

export interface ArtifactValidationResult {
  valid: boolean;
  errors: string[];
  repository?: string;
  workflowRunId?: string;
  commitSha?: string;
  testSummary?: { framework: string; total: number; passed: number; failed: number; skipped: number };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function matchesRunId(value: unknown, expected: string): boolean {
  return (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))) &&
    String(value) === expected;
}

/** Validate evidence artifacts against the exact repository, CI run, and commit that requested them. */
export function validateEvidenceArtifact(value: unknown, expected: ExpectedArtifactProvenance): ArtifactValidationResult {
  const errors: string[] = [];
  if (!validateEvidenceBundle(value)) {
    return { valid: false, errors: ["Invalid evidence bundle schema or unsupported schema version."] };
  }

  const bundle = value as EvidenceBundle;
  const ids = new Set<string>();
  for (const item of bundle.evidence) {
    if (!item.id.trim() || ids.has(item.id)) errors.push("Evidence IDs must be nonblank and unique.");
    ids.add(item.id);
  }
  const verifyProvenance = (item: Evidence, source: EvidenceSource) => {
    const p = item.provenance;
    if (p.source !== source || !p.sourceId.trim() || p.schemaVersion !== EVIDENCE_SCHEMA_VERSION ||
        !Number.isFinite(Date.parse(p.collectedAt)) || !Number.isFinite(Date.parse(item.timestamp))) {
      errors.push("Invalid " + item.kind + " evidence provenance.");
    }
  };
  const workflows = bundle.evidence.filter((item) => item.kind === "workflow-run");
  const suites = bundle.evidence.filter((item) => item.kind === "test-suite");
  const workflow = workflows[0];
  const tests = suites[0];
  if (!workflow) errors.push("Missing workflow-run evidence.");
  if (!tests) errors.push("Missing parsed test-suite evidence.");
  if (workflows.length > 1) errors.push("Multiple workflow-run records make provenance ambiguous.");
  if (suites.length > 1) errors.push("Multiple test-suite records make provenance ambiguous.");

  const workflowData = record(workflow?.data);
  const testData = record(tests?.data);
  const expectedRunId = String(expected.workflowRunId);
  if (workflow) verifyProvenance(workflow, "github-actions");
  if (tests) verifyProvenance(tests, "test-report");
  if (workflow && !workflowData) errors.push("Workflow evidence data must be an object.");
  if (tests && !testData) errors.push("Test evidence data must be an object.");

  if (workflowData) {
    if (workflowData.repository !== expected.repository) errors.push("Workflow repository does not match the requested repository.");
    if (!matchesRunId(workflowData.workflowRunId ?? workflow?.provenance.sourceId, expectedRunId)) errors.push("Workflow run ID does not match the requested CI run.");
    if (expected.runAttempt !== undefined && workflowData.runAttempt !== expected.runAttempt) errors.push("Workflow run attempt does not match the requested CI attempt.");
    if (workflowData.commitSha !== expected.commitSha) errors.push("Workflow commit SHA does not match the requested commit.");
  }

  if (testData) {
    if (testData.repository !== expected.repository) errors.push("Test evidence repository does not match the requested repository.");
    if (!matchesRunId(testData.workflowRunId, expectedRunId)) errors.push("Test evidence run ID does not match the requested CI run.");
    if (expected.runAttempt !== undefined && testData.runAttempt !== expected.runAttempt) errors.push("Test evidence run attempt does not match the requested CI attempt.");
    if (testData.commitSha !== expected.commitSha) errors.push("Test evidence commit SHA does not match the requested commit.");
    const total = testData.total;
    const passed = testData.passed;
    const failed = testData.failed;
    const skipped = testData.skipped === undefined ? 0 : testData.skipped;
    if (typeof testData.framework !== "string" || !testData.framework.trim()) errors.push("Test framework is missing.");
    if (![total, passed, failed, skipped].every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
      errors.push("Test counts must be non-negative integers.");
    } else if ((passed as number) + (failed as number) + (skipped as number) !== total) {
      errors.push("Test counts are inconsistent: passed + failed + skipped must equal total.");
    }
    if (typeof total === "number" && total <= 0) errors.push("Test evidence must contain at least one test.");
  }

  return {
    valid: errors.length === 0,
    errors,
    repository: expected.repository,
    workflowRunId: expectedRunId,
    commitSha: expected.commitSha,
    ...(errors.length === 0 && testData && typeof testData.framework === "string" &&
      typeof testData.total === "number" && typeof testData.passed === "number" &&
      typeof testData.failed === "number" ? {
        testSummary: {
          framework: testData.framework,
          total: testData.total,
          passed: testData.passed,
          failed: testData.failed,
          skipped: typeof testData.skipped === "number" ? testData.skipped : 0,
        },
      } : {}),
  };
}
