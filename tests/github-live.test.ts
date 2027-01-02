import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveRun, listLiveRuns, normalizeWorkflowRun, type GitHubRunApi } from "../server/github-live.js";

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

function zipMembers(entries: Record<string, string> | Array<[string, string]>): Uint8Array {
  const locals: Buffer[] = [];
  const directories: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of (Array.isArray(entries) ? entries : Object.entries(entries))) {
    const filename = Buffer.from(name);
    const data = Buffer.from(value);
    const local = Buffer.alloc(30 + filename.length + data.length);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    filename.copy(local, 30);
    data.copy(local, 30 + filename.length);
    const directory = Buffer.alloc(46 + filename.length);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt32LE(crc32(data), 16);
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

describe("live GitHub Actions normalization", () => {
  it("creates a deterministic evidence-based score for a successful workflow", () => {
    const result = normalizeWorkflowRun("kamran-nizamani/AgentIQ", fixture);
    expect(result.runId).toBe("123456");
    expect(result.evidenceScope).toBe("workflow-summary");
    expect(result.runAttempt).toBe(1);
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

  function mockRun(run: GitHubRunApi, artifacts: object[], archive?: Uint8Array, jobs: object[] = []) {
    vi.stubEnv("AGENTIQ_GITHUB_REPOSITORY", "owner/repo");
    vi.stubEnv("SUPABASE_URL", "");
    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith("/actions/runs/123456")) return Response.json(run);
      if (input.endsWith("/actions/runs/123456/attempts/" + run.run_attempt + "/jobs?per_page=100")) return Response.json({ total_count: jobs.length, jobs });
      if (input.endsWith("/actions/jobs/99/logs")) return new Response("Tests: 1 failed, 2 passed, 3 total");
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
    ], archive, [{ id: 99, name: "test", status: "completed", conclusion: "failure", run_attempt: 1 }]);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence).toMatchObject({ status: "verified", testSummary: { total: 3, passed: 2, failed: 1 } });
    expect(result.outcome).toBe("failure");
    expect(result.testAssessment).toBe("assessed");
    expect(result.testEvidenceAvailable).toBe(true);
    expect(result.tests).toEqual({ total: 3, passed: 2, failed: 1 });
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain("https://api.github.com/repos/owner/repo/actions/artifacts/2/zip");
  });

  it("does not verify a corrupted raw report member when archive digest metadata is absent", async () => {
    const run = { ...fixture, event: "push", head_branch: "main", run_attempt: 2 };
    const common = { repository: "owner/repo", workflowRunId: run.id, runAttempt: 2, commitSha: run.head_sha };
    const provenance = { source: "github-actions", sourceId: "123456:2", collectedAt: run.updated_at, schemaVersion: "1.0" };
    const bundle = { schemaVersion: "1.0", evidence: [
      { id: "run", kind: "workflow-run", timestamp: run.updated_at, provenance, data: common },
      { id: "tests", kind: "test-suite", timestamp: run.updated_at, provenance: { ...provenance, source: "test-report" },
        data: { ...common, framework: "vitest", total: 3, passed: 3, failed: 0, skipped: 0 } }
    ] };
    const archive = Buffer.from(zipMembers({
      "agentiq-evidence.json": JSON.stringify(bundle),
      "test-results.json": JSON.stringify({ numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, note: "original" }),
    }));
    const marker = Buffer.from('"note":"original"');
    const offset = archive.indexOf(marker);
    expect(offset).toBeGreaterThan(0);
    archive[offset + Buffer.byteLength('"note":"')] = 0x78;
    mockRun(run, [{ id: 2, name: "agentiq-evidence-attempt-2", expired: false }], archive);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence?.status).not.toBe("verified");
    expect(result.artifactEvidence?.testSummary).toBeUndefined();
    expect(result.testEvidenceAvailable).toBe(false);
  });

  it("does not verify a ZIP with two conflicting raw test report members", async () => {
    const run = { ...fixture, event: "push", head_branch: "main", run_attempt: 2 };
    const common = { repository: "owner/repo", workflowRunId: run.id, runAttempt: 2, commitSha: run.head_sha };
    const provenance = { source: "github-actions", sourceId: "123456:2", collectedAt: run.updated_at, schemaVersion: "1.0" };
    const bundle = { schemaVersion: "1.0", evidence: [
      { id: "run", kind: "workflow-run", timestamp: run.updated_at, provenance, data: common },
      { id: "tests", kind: "test-suite", timestamp: run.updated_at, provenance: { ...provenance, source: "test-report" },
        data: { ...common, framework: "vitest", total: 3, passed: 3, failed: 0, skipped: 0 } }
    ] };
    const archive = zipMembers([
      ["agentiq-evidence.json", JSON.stringify(bundle)],
      ["test-results.json", JSON.stringify({ numTotalTests: 3, numPassedTests: 3, numFailedTests: 0 })],
      ["test-results.json", JSON.stringify({ numTotalTests: 3, numPassedTests: 1, numFailedTests: 2 })],
    ]);
    mockRun(run, [{ id: 2, name: "agentiq-evidence-attempt-2", expired: false }], archive);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence?.status).not.toBe("verified");
    expect(result.artifactEvidence?.testSummary).toBeUndefined();
    expect(result.testEvidenceAvailable).toBe(false);
  });

  it.each(["missing-provenance", "workflow-id-collision", "diff-id-collision"])(
    "does not mark an artifact with %s verified or hide collected evidence", async (kind) => {
      const run = {...fixture, event: "push", head_branch: "main", run_attempt: 2, head_sha: "abc1234"};
      const common = { repository: "owner/repo", workflowRunId: run.id, runAttempt: 2, commitSha: run.head_sha };
      const provenance = { source: "github-actions", sourceId: "123456:2", collectedAt: run.updated_at, schemaVersion: "1.0" };
      const id = kind === "workflow-id-collision" ? "github:workflow:owner/repo:123456" :
        kind === "diff-id-collision" ? "git-diff:github-commit:" + run.head_sha : "tests";
      const bundle = { schemaVersion: "1.0", evidence: [
        { id: "run", kind: "workflow-run", timestamp: run.updated_at, provenance, data: common },
        { id, kind: "test-suite", timestamp: run.updated_at,
          provenance: kind === "missing-provenance" ? {} : { ...provenance, source: "test-report" },
          data: { ...common, framework: "vitest", total: 3, passed: 3, failed: 0, skipped: 0 } }
      ] };
      const archive = zipMembers({
        "agentiq-evidence.json": JSON.stringify(bundle),
        "test-results.json": JSON.stringify({ numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, numPendingTests: 0 }),
      });
      const fetchMock = mockRun(run, [{ id: 2, name: "agentiq-evidence-attempt-2", expired: false }], archive);
      const original = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (input: string) => input.endsWith("/commits/" + run.head_sha) ?
        Response.json({ sha: run.head_sha, files: [{filename:"src/index.ts",status:"modified",additions:1,deletions:0,changes:1}], stats:{additions:1,deletions:0} }) :
        original(input));
      const result = await getLiveRun("123456");
      expect(result.artifactEvidence?.status).toBe("rejected");
      expect(result.artifactEvidence?.testSummary).toBeUndefined();
      expect(result.testEvidenceAvailable).toBe(false);
      expect(result.tests.total).toBe(0);
      expect(result.changes.filesChanged).toBe(1);
      expect(result.diffEvidenceAvailable).toBe(true);
    }
  );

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

  it.each(["provenance", "raw-counts"])("does not expose rejected %s claims as an accepted test summary", async (kind) => {
    const run = { ...fixture, event: "push", head_branch: "main", run_attempt: 2 };
    const common = { repository: "owner/repo", workflowRunId: run.id, runAttempt: 2, commitSha: run.head_sha };
    const provenance = { source: "github-actions", sourceId: "123456:2", collectedAt: run.updated_at, schemaVersion: "1.0" };
    const bundle = { schemaVersion: "1.0", evidence: [
      { id: "run", kind: "workflow-run", timestamp: run.updated_at, provenance, data: common },
      { id: "tests", kind: "test-suite", timestamp: run.updated_at, provenance: { ...provenance, source: "test-report" },
        data: { ...common, runAttempt: kind === "provenance" ? 1 : 2, framework: "vitest", total: 999, passed: 999, failed: 0, skipped: 0 } }
    ] };
    const archive = zipMembers({
      "agentiq-evidence.json": JSON.stringify(bundle),
      "test-results.json": JSON.stringify({ numTotalTests: 3, numPassedTests: 2, numFailedTests: 1, numPendingTests: 0 }),
    });
    const jobs = kind === "raw-counts" ? [{ id: 99, name: "test", status: "completed", conclusion: "failure", run_id: run.id, run_attempt: run.run_attempt, head_sha: run.head_sha }] : [];
    mockRun(run, [{ id: 2, name: "agentiq-evidence-attempt-2", expired: false }], archive, jobs);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence?.status).toBe("rejected");
    expect(result.artifactEvidence?.errors.length).toBeGreaterThan(0);
    expect(result.artifactEvidence?.testSummary).toBeUndefined();
    expect(result.testEvidenceAvailable).toBe(kind === "raw-counts");
    expect(result.tests).toEqual(kind === "raw-counts"
      ? { total: 3, passed: 2, failed: 1 }
      : { total: 0, passed: 0, failed: 0 });
  });

  it("does not consult artifact downloads for a pull request", async () => {
    const fetchMock = mockRun(fixture, []);
    const result = await getLiveRun("123456");
    expect(result.artifactEvidence?.status).toBe("unavailable");
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/artifacts"))).toBe(false);
  });
});

describe("attempt-pinned job and fallback log evidence", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const originalJob = {
    id: 10, run_id: 123456, run_attempt: 1, head_sha: fixture.head_sha,
    name: "test", status: "completed", conclusion: "failure",
  };
  const rerunJob = { ...originalJob, id: 20, run_attempt: 2, conclusion: "success" };

  function mockAttempt(run: GitHubRunApi, pinnedJobs: object[] | null) {
    vi.stubEnv("AGENTIQ_GITHUB_REPOSITORY", "owner/repo");
    vi.stubEnv("SUPABASE_URL", "");
    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith("/actions/runs/123456")) return Response.json(run);
      // Models a rerun starting after the initial workflow metadata read.
      if (input.endsWith("/actions/runs/123456/jobs?per_page=100")) {
        return Response.json({ jobs: [rerunJob] });
      }
      if (input.endsWith("/actions/runs/123456/attempts/1/jobs?per_page=100")) {
        return pinnedJobs === null ? new Response(null, { status: 404 }) : Response.json({ total_count: pinnedJobs.length, jobs: pinnedJobs });
      }
      if (input.endsWith("/actions/jobs/10/logs")) return new Response("Tests: 1 failed, 2 passed, 3 total");
      if (input.endsWith("/actions/jobs/20/logs")) return new Response("Tests: 99 passed, 99 total");
      if (input.includes("/commits/")) return new Response(null, { status: 404 });
      throw new Error("Unexpected request: " + input);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("uses only the observed attempt's jobs and logs despite a later rerun", async () => {
    const fetchMock = mockAttempt({ ...fixture, conclusion: "failure" }, [originalJob]);
    const result = await getLiveRun("123456");
    expect(result.outcome).toBe("failure");
    expect(result.jobs.map(job => job.id)).toEqual([10]);
    expect(result.tests).toEqual({ total: 3, passed: 2, failed: 1 });
    expect(result.evidence.evidence.find(item => item.kind === "test-suite")?.data).toMatchObject({
      repository: "owner/repo", workflowRunId: 123456, runAttempt: 1, commitSha: fixture.head_sha,
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain("https://api.github.com/repos/owner/repo/actions/runs/123456/attempts/1/jobs?per_page=100");
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/actions/jobs/20/logs"))).toBe(false);
  });

  it("does not substitute jobs from a different attempt even if returned by the pinned endpoint", async () => {
    const fetchMock = mockAttempt({ ...fixture, conclusion: "failure" }, [originalJob, rerunJob]);
    const result = await getLiveRun("123456");
    expect(result.jobs.map(job => job.id)).toEqual([10]);
    expect(result.tests.total).toBe(3);
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/actions/jobs/20/logs"))).toBe(false);
    expect(result.recommendations.some(text => /excluded.*job/i.test(text))).toBe(true);
  });

  it.each([undefined, 0, 1.5])("does not use unbound job logs when the run attempt is %s", async (run_attempt) => {
    const fetchMock = mockAttempt({ ...fixture, run_attempt }, []);
    const result = await getLiveRun("123456");
    expect(result.jobs).toEqual([]);
    expect(result.testEvidenceAvailable).toBe(false);
    expect(result.recommendations.some(text => /job.*attempt/i.test(text))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => /\/jobs(?:\?|\/)/.test(url))).toBe(false);
  });

  it("keeps workflow metadata but no unpinned fallback if the attempt job lookup fails", async () => {
    const fetchMock = mockAttempt(fixture, null);
    const result = await getLiveRun("123456");
    expect(result.outcome).toBe("success");
    expect(result.jobs).toEqual([]);
    expect(result.testEvidenceAvailable).toBe(false);
    expect(result.recommendations.some(text => /job.*unavailable/i.test(text))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/actions/runs/123456/jobs?per_page=100"))).toBe(false);
  });
});

describe("bounded commit file-list evidence", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const sha = "a".repeat(40);
  const raw = { ...fixture, head_sha: sha };
  const file = { filename: ".env.production", status: "modified", additions: 1, deletions: 0, changes: 1 };
  function mockCommit(commit: object) {
    vi.stubEnv("AGENTIQ_GITHUB_REPOSITORY", "owner/repo");
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/actions/runs/123456")) return Response.json(raw);
      if (url.endsWith("/actions/runs/123456/attempts/1/jobs?per_page=100")) return Response.json({ total_count: 1, jobs: [{ id: 99, name: "test", status: "completed", conclusion: "success" }] });
      if (url.endsWith("/actions/jobs/99/logs")) return new Response("Tests: 3 passed, 3 total");
      if (url.endsWith("/commits/" + sha)) return Response.json(commit);
      throw new Error("Unexpected request: " + url);
    }));
  }
  it("does not score safety for a capped file list while retaining observed sensitive paths", async () => {
    mockCommit({ sha, files: [file, ...Array.from({length: 299}, (_, i) => ({ ...file, filename: `src/file-${i}.ts` }))] });
    const result = await getLiveRun("123456");
    expect(result.tests.total).toBe(3);
    expect(result.scoreStatus).toBe("provisional");
    expect(result.diffEvidenceAvailable).toBe(false);
    expect(result.riskAssessment).toBe("partial");
    expect(result.evidenceCoverage.missing).toContain("Complete code diff");
    expect(result.evaluation.riskSignals.some(signal => signal.category === "sensitive-file")).toBe(true);
  });
  it("re-evaluates a historical falsely verified partial diff when GitHub is unavailable", async () => {
    mockCommit({ sha, files: [file, ...Array.from({length: 299}, (_, i) => ({ ...file, filename: `src/file-${i}.ts` }))] });
    const detail = await getLiveRun("123456");
    const archived = { ...detail, scoreStatus: "verified", diffEvidenceAvailable: true, riskAssessment: "assessed", evidenceCoverage: { ...detail.evidenceCoverage, safety: true, provisional: false, missing: [] } };
    vi.stubEnv("SUPABASE_URL", "https://archive.example");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-only");
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("api.github.com")) return new Response(null, { status: 503 });
      if (url.startsWith("https://archive.example/rest/v1/agentiq_run_details?select=detail")) return Response.json([{ detail: archived }]);
      throw new Error("Unexpected request: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);
    const restored = await getLiveRun("123456");
    expect(restored.scoreStatus).toBe("provisional");
    expect(restored.riskAssessment).toBe("partial");
    expect(restored.diffEvidenceAvailable).toBe(false);
    expect(restored.evaluation.evidenceCoverage.safety).toBe(false);
    expect(restored.riskCount).toBe(detail.riskCount);
    expect(fetchMock).toHaveBeenCalledTimes(2); // no archive writes
  });
  it("keeps a complete matching file list scoreable", async () => {
    mockCommit({ sha, files: [file] });
    const result = await getLiveRun("123456");
    expect(result.diffEvidenceAvailable).toBe(true);
    expect(result.riskAssessment).toBe("assessed");
    expect(result.scoreStatus).toBe("verified");
  });
  it.each([{ sha }, { sha: "b".repeat(40), files: [file] }, { sha, files: [file, file] }])("rejects malformed or mismatched commit responses", async (commit) => {
    mockCommit(commit);
    const result = await getLiveRun("123456");
    expect(result.diffEvidenceAvailable).toBe(false);
    expect(result.riskAssessment).toBe("not-assessed");
    expect(result.evidence.evidence.some(item => item.kind === "diff")).toBe(false);
  });
});

describe("distinct workflow summary and evidence-detail scopes", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it("labels the metadata-only list without fetching per-run evidence and independently evaluates the detail", async () => {
    const sha = "a".repeat(40);
    const raw = { ...fixture, head_sha: sha, run_attempt: 2, conclusion: "failure" };
    vi.stubEnv("AGENTIQ_GITHUB_REPOSITORY", "owner/repo");
    vi.stubEnv("SUPABASE_URL", "");
    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith("/actions/runs?per_page=100&page=1")) return Response.json({ total_count: 1, workflow_runs: [raw] });
      if (input.endsWith("/actions/runs/123456")) return Response.json(raw);
      if (input.endsWith("/attempts/2/jobs?per_page=100")) return Response.json({ total_count: 1, jobs: [{ id: 99, name: "test", status: "completed", conclusion: "failure" }] });
      if (input.endsWith("/actions/jobs/99/logs")) return new Response("Tests: 1 failed, 2 passed, 3 total");
      if (input.endsWith("/commits/" + sha)) return Response.json({ sha, files: [{ filename: ".env.production", status: "modified", additions: 1, deletions: 0, changes: 1 }] });
      throw new Error("Unexpected request: " + input);
    });
    vi.stubGlobal("fetch", fetchMock);
    const { data: [summary] } = await listLiveRuns({ limit: 100, offset: 0 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(summary).toMatchObject({ evidenceScope: "workflow-summary", runAttempt: 2, commitSha: sha, scoreStatus: "provisional", testEvidenceAvailable: false, diffEvidenceAvailable: false });
    const detail = await getLiveRun("123456");
    expect(detail).toMatchObject({ evidenceScope: "run-detail", runAttempt: 2, commitSha: sha, scoreStatus: "verified", testEvidenceAvailable: true, diffEvidenceAvailable: true });
    expect(detail.score).not.toBe(summary.score);
    expect(summary.evidenceScope).toBe("workflow-summary");
    expect(summary.testEvidenceAvailable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
  it.each([undefined, 0, 1.5])("does not invent a missing or invalid attempt (%s)", (run_attempt) => {
    expect(normalizeWorkflowRun("owner/repo", { ...fixture, run_attempt }).runAttempt).toBeNull();
  });
});

describe("bounded fallback job-log coverage", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const sha = "a".repeat(40);
  const raw = { ...fixture, head_sha: sha, conclusion: "failure" };
  const job = (id: number, extra: object = {}) => ({ id, name: "test", status: "completed", conclusion: "success", ...extra });
  function mockLogs(jobs: object[], logs: Record<number, string | Uint8Array | undefined>, total_count: number | null = jobs.length) {
    vi.stubEnv("AGENTIQ_GITHUB_REPOSITORY", "owner/repo");
    vi.stubEnv("SUPABASE_URL", "");
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/actions/runs/123456")) return Response.json(raw);
      if (url.endsWith("/attempts/1/jobs?per_page=100")) return Response.json({ total_count, jobs });
      const match = url.match(/\/actions\/jobs\/(\d+)\/logs$/);
      if (match) {
        const log = logs[Number(match[1])];
        return log === undefined ? new Response(null, { status: 404 }) : new Response(typeof log === "string" ? log : Buffer.from(log));
      }
      if (url.endsWith("/commits/" + sha)) return Response.json({ sha, files: [{ filename: "src/file.ts", status: "modified", additions: 1, deletions: 0, changes: 1 }] });
      throw new Error("Unexpected request: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  it("does not score a passing candidate when another failed job's log is unavailable", async () => {
    mockLogs([job(1), job(2, { conclusion: "failure" })], { 1: "Tests: 3 passed, 3 total" });
    const detail = await getLiveRun("123456");
    expect(detail.tests).toEqual({ total: 3, passed: 3, failed: 0 });
    expect(detail.testEvidenceAvailable).toBe(false);
    expect(detail.testAssessment).toBe("partial");
    expect(detail.scoreStatus).toBe("provisional");
    expect(detail.diffEvidenceAvailable).toBe(true);
    expect(detail.evaluation.scoreExplanation.find(d => d.key === "tests")).toMatchObject({ available: false, appliedWeight: 0, contribution: 0, score: null });
  });
  it.each([
    { label: "unparseable", jobs: [job(1), job(2)], logs: { 2: "No summary" }, count: 2 },
    { label: "cap", jobs: Array.from({ length: 9 }, (_, i) => job(i + 1)), logs: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i + 1, "Tests: 1 passed, 1 total"])), count: 9 },
    { label: "incomplete list", jobs: [job(1)], logs: {}, count: 101 },
    { label: "missing total", jobs: [job(1)], logs: {}, count: null },
    { label: "mismatched identity", jobs: [job(1), job(2, { run_attempt: 9 })], logs: {}, count: 2 },
    { label: "duplicate IDs", jobs: [job(1), job(1)], logs: {}, count: 2 },
    { label: "unfinished candidate", jobs: [job(1), job(2, { status: "in_progress" })], logs: {}, count: 2 },
  ])("retains observed tests but excludes known $label fallback coverage", async ({ jobs, logs, count }) => {
    const fetchMock = mockLogs(jobs, { ...logs, 1: "Tests: 1 failed, 2 passed, 3 total" }, count);
    const detail = await getLiveRun("123456");
    expect(detail.testAssessment).toBe("partial");
    expect(detail.evidenceCoverage.tests).toBe(false);
    expect(detail.evaluation.riskSignals.some(signal => signal.category === "test-regression")).toBe(true);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/logs")).length).toBeLessThanOrEqual(8);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/jobs/1/logs"))).toHaveLength(1);
  });
  it("excludes jobs whose explicit totals leave unclassified test outcomes", async () => {
    mockLogs([job(1), job(2)], { 1: "Tests: 3 passed, 3 total", 2: "Tests: 2 passed, 4 total" });
    const detail = await getLiveRun("123456");
    expect(detail.tests).toEqual({ total: 3, passed: 3, failed: 0 });
    expect(detail.testAssessment).toBe("partial");
    expect(detail.testEvidenceAvailable).toBe(false);
    expect(detail.scoreStatus).toBe("provisional");
  });

  it("does not score a corrupt stored job log as verified test evidence", async () => {
    const archive = Buffer.from(zipMembers({ "0_test.txt": "Tests: 1 failed, 2 passed, 3 total" }));
    const offset = 30 + Buffer.byteLength("0_test.txt");
    // Preserve byte length and change a coherent failing summary into a passing one.
    Buffer.from("Tests: 0 failed, 3 passed, 3 total").copy(archive, offset);
    mockLogs([job(1), job(2)], { 1: "Tests: 3 passed, 3 total", 2: archive });
    const detail = await getLiveRun("123456");
    expect(detail.tests).toEqual({ total: 3, passed: 3, failed: 0 });
    expect(detail.testAssessment).toBe("partial");
    expect(detail.testEvidenceAvailable).toBe(false);
    expect(detail.scoreStatus).toBe("provisional");
  });
  it("does not score the first log when the rest of the ZIP exceeds the extraction budget", async () => {
    const archive = zipMembers([
      ["passing.txt", "Tests: 3 passed, 3 total"],
      ["later.txt", "x".repeat(1_999_990)],
    ]);
    mockLogs([job(1)], { 1: archive });
    const detail = await getLiveRun("123456");
    expect(detail.tests.total).toBe(0);
    expect(detail.testEvidenceAvailable).toBe(false);
  });
  it("rejects a duplicate log name and incomplete central directory rather than counting a prefix", async () => {
    const duplicate = zipMembers([
      ["test.txt", "Tests: 3 passed, 3 total"],
      ["test.txt", "Tests: 1 failed, 2 passed, 3 total"],
    ]);
    const incomplete = Buffer.from(zipMembers({ "test.txt": "Tests: 3 passed, 3 total" }));
    incomplete.writeUInt16LE(2, incomplete.length - 22 + 8);
    incomplete.writeUInt16LE(2, incomplete.length - 22 + 10);
    for (const archive of [duplicate, incomplete]) {
      mockLogs([job(1)], { 1: archive });
      const detail = await getLiveRun("123456");
      expect(detail.tests.total).toBe(0);
      expect(detail.testEvidenceAvailable).toBe(false);
    }
  });
  it("does not treat a truncated plain-text job log as complete", async () => {
    mockLogs([job(1)], { 1: "x".repeat(2_000_000) + "\nTests: 3 passed, 3 total" });
    const detail = await getLiveRun("123456");
    expect(detail.tests.total).toBe(0);
    expect(detail.testEvidenceAvailable).toBe(false);
  });
  it("retains complete stored ZIP log evidence", async () => {
    mockLogs([job(1)], { 1: zipMembers({ "0_test.txt": "Tests: 3 passed, 3 total" }) });
    const detail = await getLiveRun("123456");
    expect(detail.tests).toEqual({ total: 3, passed: 3, failed: 0 });
    expect(detail.testEvidenceAvailable).toBe(true);
  });
  it("keeps a complete observed candidate set scoreable", async () => {
    mockLogs([job(1), job(2), job(3, { name: "deploy" })], { 1: "Tests: 3 passed, 3 total", 2: "Tests: 1 failed, 2 passed, 3 total" });
    const detail = await getLiveRun("123456");
    expect(detail.tests).toEqual({ total: 6, passed: 5, failed: 1 });
    expect(detail.testAssessment).toBe("assessed");
    expect(detail.testEvidenceAvailable).toBe(true);
    expect(detail.scoreStatus).toBe("verified");
  });
  it("preserves the partial marker and observed tests when restoring an archived detail", async () => {
    mockLogs([job(1), job(2)], { 1: "Tests: 1 failed, 2 passed, 3 total" });
    const detail = await getLiveRun("123456");
    const archived = { ...detail, scoreStatus: "verified", testEvidenceAvailable: true, testAssessment: "assessed" };
    vi.stubEnv("SUPABASE_URL", "https://archive.example");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-only");
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("api.github.com")) return new Response(null, { status: 503 });
      if (url.startsWith("https://archive.example/rest/v1/agentiq_run_details?select=detail")) return Response.json([{ detail: archived }]);
      throw new Error("Unexpected request: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);
    const restored = await getLiveRun("123456");
    expect(restored).toMatchObject({ scoreStatus: "provisional", testEvidenceAvailable: false, testAssessment: "partial", diffEvidenceAvailable: true });
    expect(restored.tests).toEqual(detail.tests);
    expect(restored.evaluation.evidenceCoverage.tests).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("does not call zero parsed logs partial observed evidence", async () => {
    mockLogs([job(1)], {});
    const detail = await getLiveRun("123456");
    expect(detail.testAssessment).toBe("not-assessed");
    expect(detail.tests.total).toBe(0);
    expect(detail.testEvidenceAvailable).toBe(false);
  });
});
