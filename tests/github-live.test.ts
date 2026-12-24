import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveRun, normalizeWorkflowRun, type GitHubRunApi } from "../server/github-live.js";

const fixture: GitHubRunApi = {
  id: 123456,
  name: "CI",
  status: "completed",
  conclusion: "success",
  head_sha: "abc123",
  run_number: 12,
  event: "pull_request",
  head_branch: "feature/example",
  created_at: "2026-10-10T10:00:00.000Z",
  updated_at: "2026-10-10T10:02:00.000Z",
  run_started_at: "2026-10-10T10:00:10.000Z",
  run_attempt: 1,
  path: ".github/workflows/ci.yml",
  html_url: "https://github.com/kamran-nizamani/AgentIQ/actions/runs/123456",
};

describe("live GitHub Actions normalization", () => {
  it("creates a deterministic evidence-based score for a successful workflow", () => {
    const result = normalizeWorkflowRun("kamran-nizamani/AgentIQ", fixture);
    expect(result.runId).toBe("123456");
    expect(result.outcome).toBe("success");
    expect(result.tests.total).toBe(0);
    expect(result.testEvidenceAvailable).toBe(false);
    expect(result.diffEvidenceAvailable).toBe(false);
    expect(result.riskAssessment).toBe("not-assessed");
    expect(result.score).toBeGreaterThan(0);
    expect(result.evidenceKinds).toEqual(["workflow-run"]);
  });

  it("does not report a failed workflow as successful", () => {
    const result = normalizeWorkflowRun("kamran-nizamani/AgentIQ", { ...fixture, conclusion: "failure" });
    expect(result.outcome).toBe("failure");
    expect(result.score).toBeLessThan(70);
  });

  it("includes real job evidence and steps when supplied", () => {
    const result = normalizeWorkflowRun("kamran-nizamani/AgentIQ", fixture, [{
      id: 99,
      name: "test",
      status: "completed",
      conclusion: "success",
      started_at: "2026-10-10T10:00:10.000Z",
      completed_at: "2026-10-10T10:01:50.000Z",
      runner_name: "GitHub Actions",
      steps: [{ name: "Run tests", status: "completed", conclusion: "success", number: 1 }],
      html_url: "https://github.com/kamran-nizamani/AgentIQ/actions/runs/123456/job/99",
    }]);
    expect(result.evidenceKinds).toEqual(["workflow-run", "workflow-job"]);
    expect(result.evidenceCount).toBe(2);
  });
});

describe("original CI artifact lookup", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  function mockRun(run: GitHubRunApi, artifacts: object[], archive?: Uint8Array) {
    vi.stubEnv("AGENTIQ_GITHUB_REPOSITORY", "owner/repo");
    vi.stubEnv("SUPABASE_URL", "");
    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith("/actions/runs/123456")) return Response.json(run);
      if (input.endsWith("/actions/runs/123456/jobs?per_page=100")) return Response.json({ jobs: [] });
      if (input.endsWith("/actions/runs/123456/artifacts?per_page=100")) return Response.json({ artifacts });
      if (input.endsWith("/actions/artifacts/2/zip") && archive) return new Response(Buffer.from(archive));
      if (input.includes("/commits/")) return new Response(null, { status: 404 });
      throw new Error("Unexpected request: " + input);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("does not accept an artifact from a previous attempt of the same run", async () => {
    const fetchMock = mockRun({ ...fixture, event: "push", head_branch: "main", run_attempt: 2 },
      [{ id: 1, name: "agentiq-evidence-attempt-1", expired: false }]);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence?.status).toBe("unavailable");
    expect(result.testEvidenceAvailable).toBe(false);
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain("https://api.github.com/repos/owner/repo/actions/runs/123456/artifacts?per_page=100");
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/workflows/") || url.endsWith("/zip"))).toBe(false);
  });

  function zipMembers(entries: Record<string, string>): Uint8Array {
    const locals: Buffer[] = [];
    const directories: Buffer[] = [];
    let offset = 0;
    for (const [name, value] of Object.entries(entries)) {
      const filename = Buffer.from(name);
      const data = Buffer.from(value);
      const local = Buffer.alloc(30 + filename.length + data.length);
      local.writeUInt32LE(0x04034b50);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(filename.length, 26);
      filename.copy(local, 30);
      data.copy(local, 30 + filename.length);
      const directory = Buffer.alloc(46 + filename.length);
      directory.writeUInt32LE(0x02014b50);
      directory.writeUInt32LE(data.length, 20);
      directory.writeUInt32LE(data.length, 24);
      directory.writeUInt16LE(filename.length, 28);
      directory.writeUInt32LE(offset, 42);
      filename.copy(directory, 46);
      locals.push(local);
      directories.push(directory);
      offset += local.length;
    }
    const central = Buffer.concat(directories);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(locals.length, 8);
    end.writeUInt16LE(locals.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, central, end]);
  }

  it("accepts the original failed-test report from the exact current attempt", async () => {
    const run = { ...fixture, event: "push", head_branch: "main", run_attempt: 2, conclusion: "failure" };
    const common = { repository: "owner/repo", workflowRunId: run.id, runAttempt: 2, commitSha: run.head_sha };
    const provenance = { source: "github-actions", sourceId: "123456:2", collectedAt: run.updated_at, schemaVersion: "1.0" };
    const bundle = { schemaVersion: "1.0", evidence: [
      { id: "run", kind: "workflow-run", timestamp: run.updated_at, provenance, data: common },
      { id: "tests", kind: "test-suite", timestamp: run.updated_at, provenance: { ...provenance, source: "test-report" },
        data: { ...common, framework: "vitest", total: 3, passed: 2, failed: 1, skipped: 0 } }
    ] };
    const archive = zipMembers({
      "agentiq-evidence.json": JSON.stringify(bundle),
      "test-results.json": JSON.stringify({ numTotalTests: 3, numPassedTests: 2, numFailedTests: 1, numPendingTests: 0 }),
    });
    const fetchMock = mockRun(run, [
      { id: 1, name: "agentiq-evidence-attempt-1", expired: false },
      { id: 2, name: "agentiq-evidence-attempt-2", expired: false },
    ], archive);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence).toMatchObject({ status: "verified", testSummary: { total: 3, passed: 2, failed: 1 } });
    expect(result.outcome).toBe("failure");
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain("https://api.github.com/repos/owner/repo/actions/artifacts/2/zip");
  });

  it("rejects a summary that labels the raw Vitest report as another framework", async () => {
    const run = { ...fixture, event: "push", head_branch: "main", run_attempt: 2 };
    const common = { repository: "owner/repo", workflowRunId: run.id, runAttempt: 2, commitSha: run.head_sha };
    const provenance = { source: "github-actions", sourceId: "123456:2", collectedAt: run.updated_at, schemaVersion: "1.0" };
    const bundle = { schemaVersion: "1.0", evidence: [
      { id: "run", kind: "workflow-run", timestamp: run.updated_at, provenance, data: common },
      { id: "tests", kind: "test-suite", timestamp: run.updated_at, provenance: { ...provenance, source: "test-report" },
        data: { ...common, framework: "jest", total: 3, passed: 3, failed: 0, skipped: 0 } }
    ] };
    const archive = zipMembers({
      "agentiq-evidence.json": JSON.stringify(bundle),
      "test-results.json": JSON.stringify({ numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, numPendingTests: 0 }),
    });
    mockRun(run, [{ id: 2, name: "agentiq-evidence-attempt-2", expired: false }], archive);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence?.status).toBe("rejected");
    expect(result.testEvidenceAvailable).toBe(false);
  });

  it("does not consult artifact downloads for a pull request", async () => {
    const fetchMock = mockRun(fixture, []);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence?.status).toBe("unavailable");
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/artifacts"))).toBe(false);
  });
});
