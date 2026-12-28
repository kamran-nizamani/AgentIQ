import { describe, expect, it } from "vitest";
import { validateEvidenceArtifact } from "../src/artifact-validation.js";

const expected = { repository: "owner/repo", workflowRunId: 12345, commitSha: "abc123def456" };

function artifact(overrides: { repository?: string; workflowRunId?: number; commitSha?: string; runAttempt?: number; passed?: number; failed?: number } = {}) {
  const repository = overrides.repository ?? expected.repository;
  const workflowRunId = overrides.workflowRunId ?? expected.workflowRunId;
  const commitSha = overrides.commitSha ?? expected.commitSha;
  const provenance = (sourceId: string) => ({
    source: "github-actions",
    sourceId,
    collectedAt: "2026-10-11T19:00:00.000Z",
    schemaVersion: "1.0",
  });
  return {
    schemaVersion: "1.0",
    evidence: [
      {
        id: "github-actions:run:" + workflowRunId,
        kind: "workflow-run",
        timestamp: "2026-10-11T19:00:00.000Z",
        provenance: provenance(String(workflowRunId)),
        data: { repository, workflowRunId, runAttempt: overrides.runAttempt, commitSha, workflowName: "CI" },
      },
      {
        id: "test-suite:vitest:" + workflowRunId,
        kind: "test-suite",
        timestamp: "2026-10-11T19:00:00.000Z",
        provenance: { ...provenance("vitest:" + workflowRunId), source: "test-report" },
        data: {
          repository,
          workflowRunId,
          runAttempt: overrides.runAttempt,
          commitSha,
          framework: "vitest",
          total: 10,
          passed: overrides.passed ?? 10,
          failed: overrides.failed ?? 0,
          skipped: 0,
        },
      },
    ],
  };
}

describe("evidence artifact provenance validation", () => {
  it("accepts a complete artifact tied to the expected repository, run, and commit", () => {
    const result = validateEvidenceArtifact(artifact(), expected);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.testSummary).toEqual({ framework: "vitest", total: 10, passed: 10, failed: 0, skipped: 0 });
  });

  it("requires both evidence records to match the exact attempt when specified", () => {
    const attempt = { ...expected, runAttempt: 2 };
    expect(validateEvidenceArtifact(artifact({ runAttempt: 2 }), attempt).valid).toBe(true);
    expect(validateEvidenceArtifact(artifact({ runAttempt: 1 }), attempt).valid).toBe(false);
    expect(validateEvidenceArtifact(artifact(), attempt).valid).toBe(false);
    const mixed = artifact({ runAttempt: 2 });
    mixed.evidence[1].data.runAttempt = 1;
    expect(validateEvidenceArtifact(mixed, attempt).errors).toContain("Test evidence run attempt does not match the requested CI attempt.");
  });

  it("rejects repository, run, and commit mismatches", () => {
    const result = validateEvidenceArtifact(artifact({
      repository: "someone/else",
      workflowRunId: 999,
      commitSha: "wrongsha",
    }), expected);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("Workflow repository does not match the requested repository.");
    expect(result.errors).toContain("Workflow run ID does not match the requested CI run.");
    expect(result.errors).toContain("Workflow commit SHA does not match the requested commit.");
  });

  it("rejects missing test evidence and inconsistent counts", () => {
    const noTests = artifact();
    noTests.evidence = noTests.evidence.filter((item) => item.kind !== "test-suite");
    expect(validateEvidenceArtifact(noTests, expected).errors).toContain("Missing parsed test-suite evidence.");

    const inconsistent = validateEvidenceArtifact(artifact({ passed: 9, failed: 0 }), expected);
    expect(inconsistent.valid).toBe(false);
    expect(inconsistent.errors).toContain("Test counts are inconsistent: passed + failed + skipped must equal total.");
  });

  it("rejects array payloads instead of skipping provenance validation", () => {
    for (const index of [0, 1]) {
      const bundle = artifact();
      const input = {...bundle, evidence: bundle.evidence.map((item, i) => i === index ? {...item, data: []} : item)};
      expect(validateEvidenceArtifact(input, expected).valid).toBe(false);
    }
  });

  it("rejects ambiguous duplicate workflow and test-suite records", () => {
    for (const index of [0, 1]) {
      const bundle = artifact();
      const conflict = {...bundle.evidence[index], id: "conflicting", data: {...bundle.evidence[index].data, repository: "other/repo"}};
      const input = {...bundle, evidence: [...bundle.evidence, conflict]};
      expect(validateEvidenceArtifact(input, expected).valid).toBe(false);
    }
  });

  it("rejects non-scalar run IDs even if string coercion would match", () => {
    const bundle = artifact();
    for (const index of [0, 1]) {
      const input = {...bundle, evidence: bundle.evidence.map((item, i) => i === index
        ? {...item, data: {...item.data, workflowRunId: [expected.workflowRunId]}}
        : item)};
      expect(validateEvidenceArtifact(input, expected).valid).toBe(false);
    }
  });

  it("rejects counts outside the safe integer range", () => {
    const bundle = artifact({passed: Number.MAX_SAFE_INTEGER + 1});
    bundle.evidence[1].data.total = Number.MAX_SAFE_INTEGER + 1;
    expect(validateEvidenceArtifact(bundle, expected).valid).toBe(false);
  });

  it.each([
    {}, [],
    { source: "toString", sourceId: "123", collectedAt: "2026-10-11T19:00:00Z", schemaVersion: "1.0" },
    { source: "github", sourceId: "123", collectedAt: "2026-10-11T19:00:00Z", schemaVersion: "1.0" },
    { source: "github-actions", sourceId: "", collectedAt: "2026-10-11T19:00:00Z", schemaVersion: "1.0" },
    { source: "github-actions", sourceId: 123, collectedAt: "2026-10-11T19:00:00Z", schemaVersion: "1.0" },
    { source: "github-actions", sourceId: "123", collectedAt: "bad date", schemaVersion: "1.0" },
    { source: "github-actions", sourceId: "123", collectedAt: "2026-10-11T19:00:00Z", schemaVersion: "2.0" },
  ])("rejects malformed workflow provenance %j", (provenance) => {
    const bundle = artifact();
    const input = { ...bundle, evidence: bundle.evidence.map((item, i) => i === 0 ? {...item, provenance} : item) };
    expect(validateEvidenceArtifact(input, expected).valid).toBe(false);
  });

  it("rejects duplicate evidence identities across different kinds", () => {
    const bundle = artifact();
    bundle.evidence[1].id = bundle.evidence[0].id;
    expect(validateEvidenceArtifact(bundle, expected).valid).toBe(false);
  });

  it("rejects a supplied null skipped counter but permits an omitted one", () => {
    const bundle = artifact();
    const data = bundle.evidence[1].data;
    expect(validateEvidenceArtifact({...bundle, evidence: [bundle.evidence[0], {...bundle.evidence[1], data: {...data, skipped: null}}]}, expected).valid).toBe(false);
    const {skipped: _skipped, ...rest} = data;
    expect(validateEvidenceArtifact({...bundle, evidence: [bundle.evidence[0], {...bundle.evidence[1], data: rest}]}, expected).valid).toBe(true);
  });

  it("rejects unsupported or malformed bundle schemas", () => {
    expect(validateEvidenceArtifact({ schemaVersion: "2.0", evidence: [] }, expected)).toMatchObject({
      valid: false,
      errors: ["Invalid evidence bundle schema or unsupported schema version."],
    });
  });
});
