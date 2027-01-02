import { createHash } from "node:crypto";
import { readZipTextMember, readZipTextMembers } from "../src/artifact-zip.js";
import { validateEvidenceArtifact } from "../src/artifact-validation.js";
import { durableStorageConfigured, getStoredRunDetail, listStoredRunSummaries, saveRunDetail, saveRunSummaries } from "./durable-store.js";
import { createEvidenceBundle, ingestGitDiffEvidence, ingestTestEvidence } from "../src/ingestion.js";
import { parseTestLogSummary } from "../src/test-log.js";
import { parseTestReport } from "../src/test-report-parser.js";
import { evaluateEvidence } from "../src/evaluation.js";
import { ingestWorkflowJobSnapshot, ingestWorkflowRunSnapshot, type GitHubWorkflowJobSnapshot, type GitHubWorkflowRunSnapshot } from "../src/github-ci.js";
import { evidenceBundleToAgentRun } from "../src/normalize.js";
import type { EvidenceBundle } from "../src/evidence.js";

export type GitHubRunApi = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  run_number: number;
  event: string;
  head_branch: string;
  created_at: string;
  updated_at: string;
  run_started_at?: string | null;
  run_attempt?: number;
  path?: string;
  html_url: string;
};

type GitHubJobApi = {
  id: number;
  run_id?: number;
  run_attempt?: number;
  head_sha?: string;
  name: string;
  status: string;
  conclusion: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  runner_name?: string | null;
  steps?: Array<{ name: string; status: string; conclusion: string | null; number: number }>;
  html_url?: string;
};

type GitHubRunsResponse = { total_count: number; workflow_runs: GitHubRunApi[] };
type GitHubJobsResponse = { total_count: number; jobs: GitHubJobApi[] };
type GitHubCommitApi = {
  sha: string;
  parents?: Array<{ sha: string }>;
  stats?: { total?: number; additions?: number; deletions?: number };
  files?: Array<{ filename: string; status: string; additions: number; deletions: number; changes: number; patch?: string }>;
};

export type LiveRunRecord = {
  runId: string;
  /** Optional for snapshots created before evidence scope was recorded. */
  evidenceScope?: "workflow-summary" | "run-detail";
  runAttempt?: number | null;
  repository: string;
  score: number;
  grade: string;
  outcome: "success" | "partial" | "failure";
  storedAt: string;
  evidenceCount: number;
  riskCount: number;
  agent: string;
  task: string;
  durationMs: number;
  url: string;
  branch: string;
  commitSha: string;
  workflow: string;
  event: string;
  status: string;
  conclusion: string | null;
  runNumber: number;
  tests: { total: number; passed: number; failed: number };
  changes: { filesChanged: number; linesAdded: number; linesDeleted: number };
  breakdown: { outcome: number; tests: number; efficiency: number; autonomy: number; safety: number };
  recommendations: string[];
  evidenceKinds: string[];
  testEvidenceAvailable: boolean;
  /** Optional for older snapshots; partial counts are observations, not a score. */
  testAssessment?: "not-assessed" | "partial" | "assessed";
  diffEvidenceAvailable: boolean;
  riskAssessment: "not-assessed" | "partial" | "assessed";
  scoreStatus: "verified" | "provisional";
  evidenceCoverage: { tests: boolean; safety: boolean; availableWeight: number; provisional: boolean; missing: string[] };
  artifactEvidence?: { status: "verified" | "unavailable" | "rejected"; errors: string[]; collectorRunId: string | null; repository: string | null; workflowRunId: string | null; commitSha: string | null; testSummary?: { framework: string; total: number; passed: number; failed: number; skipped: number } };
};

export class GitHubLiveError extends Error {
  constructor(message: string, public readonly statusCode = 502) {
    super(message);
    this.name = "GitHubLiveError";
  }
}

export function configuredRepository(): string {
  const repository = process.env.AGENTIQ_GITHUB_REPOSITORY || "kamran-nizamani/AgentIQ";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new GitHubLiveError("AGENTIQ_GITHUB_REPOSITORY must use the owner/repository format.", 500);
  }
  return repository;
}

async function githubGet<T>(path: string): Promise<T> {
  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "AgentIQ",
  };
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch("https://api.github.com" + path, { headers, cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    if (response.status === 404) {
      throw new GitHubLiveError("GitHub could not find the repository or Actions run. Confirm the repository is public or configure GITHUB_TOKEN for private repositories.", 502);
    }
    if (response.status === 403 || response.status === 429) {
      throw new GitHubLiveError("GitHub API rate limit or permission error. Configure a least-privilege GITHUB_TOKEN in Vercel project environment variables.", 502);
    }
    throw new GitHubLiveError("GitHub Actions API returned HTTP " + response.status + ".", 502);
  }
  return await response.json() as T;
}

async function githubGetText(path: string): Promise<string> {
  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "AgentIQ",
  };
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch("https://api.github.com" + path, { headers, cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new GitHubLiveError("GitHub job logs are unavailable (HTTP " + response.status + ").", 502);
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > 10_000_000) throw new GitHubLiveError("GitHub job log archive exceeds the 10 MB limit.", 502);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > 10_000_000) throw new GitHubLiveError("GitHub job log archive exceeds the 10 MB limit.", 502);
  // The Actions API redirects to a ZIP archive. Decode its text members instead of
  // feeding compressed binary bytes to the test-summary parser.
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const log = readZipTextMembers(bytes).map((member) => "\n--- " + member.name + " ---\n" + member.text).join("\n");
    if (Buffer.byteLength(log, "utf8") > 2_000_000) throw new GitHubLiveError("GitHub job log exceeds the text limit.", 502);
    return log;
  }
  if (bytes.length > 2_000_000) throw new GitHubLiveError("GitHub job log exceeds the text limit.", 502);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function collectTestEvidence(repository: string, raw: GitHubRunApi, jobs: GitHubJobApi[], evidence: EvidenceBundle, jobsComplete: boolean): Promise<void> {
  const named = jobs.filter(job => /test|ci/i.test(job.name));
  const candidates = named.filter(job => job.status === "completed").slice(0, 8);
  const summaries = await Promise.all(candidates.map(async (job) => {
    try {
      const log = await githubGetText("/repos/" + repository + "/actions/jobs/" + job.id + "/logs");
      const summary = parseTestLogSummary(log);
      if (!summary || summary.total <= 0) return null;
      const testEvidence = ingestTestEvidence({
        framework: summary.framework,
        total: summary.total,
        passed: summary.passed,
        failed: summary.failed,
        skipped: summary.skipped,
        durationMs: summary.durationMs,
        sourceId: "github-job-log:" + job.id,
      });
      Object.assign(testEvidence.data, { repository, workflowRunId: raw.id, runAttempt: raw.run_attempt, commitSha: raw.head_sha });
      return testEvidence;
    } catch {
      // A missing or inaccessible log is not test evidence.
      return null;
    }
  }));
  const partial = !jobsComplete || named.length !== candidates.length || summaries.some(summary => !summary);
  for (const summary of summaries) {
    if (!summary) continue;
    summary.data.jobLogCoveragePartial = partial;
    evidence.evidence.push(summary);
  }
}

function toWorkflowSnapshot(raw: GitHubRunApi): GitHubWorkflowRunSnapshot {
  return {
    id: raw.id,
    name: raw.name || "GitHub Actions workflow",
    status: raw.status,
    conclusion: raw.conclusion,
    headSha: raw.head_sha,
    runNumber: raw.run_number,
    event: raw.event,
    branch: raw.head_branch,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    runAttempt: raw.run_attempt,
    workflowPath: raw.path,
    htmlUrl: raw.html_url,
  };
}

function toJobSnapshot(raw: GitHubJobApi): GitHubWorkflowJobSnapshot {
  return {
    id: raw.id,
    name: raw.name,
    status: raw.status,
    conclusion: raw.conclusion,
    startedAt: raw.started_at,
    completedAt: raw.completed_at,
    runnerName: raw.runner_name,
    htmlUrl: raw.html_url,
    steps: (raw.steps || []).map((step) => ({
      name: step.name,
      status: step.status,
      conclusion: step.conclusion,
      number: step.number,
    })),
  };
}

function normalizeOutcome(conclusion: string | null): "success" | "partial" | "failure" {
  if (conclusion === "success") return "success";
  if (conclusion === "failure" || conclusion === "timed_out" || conclusion === "cancelled" || conclusion === "startup_failure") return "failure";
  return "partial";
}

export function normalizeWorkflowRun(repository: string, raw: GitHubRunApi, jobs: GitHubJobApi[] = []): LiveRunRecord & { evidence: EvidenceBundle; evaluation: ReturnType<typeof evaluateEvidence> } {
  const workflow = ingestWorkflowRunSnapshot(repository, toWorkflowSnapshot(raw));
  workflow.data.startedAt = raw.run_started_at || raw.created_at;
  workflow.data.completedAt = raw.status === "completed" ? raw.updated_at : null;
  const jobEvidence = jobs.map((job) => ingestWorkflowJobSnapshot(repository, raw.id, toJobSnapshot(job)));
  const evidence = createEvidenceBundle([workflow, ...jobEvidence]);
  const run = evidenceBundleToAgentRun(evidence);
  run.id = String(raw.id);
  run.taskOutcome = normalizeOutcome(raw.conclusion);
  if (raw.status !== "completed") {
    run.execution.durationMs = Math.max(0, Date.now() - Date.parse(raw.run_started_at || raw.created_at));
  }
  const evaluation = evaluateEvidence(evidence, run);
  const testEvidenceAvailable = evidence.evidence.some((item) => item.kind === "test-suite");
  const diffEvidenceAvailable = evidence.evidence.some((item) => item.kind === "diff");
  const record: LiveRunRecord = {
    runId: String(raw.id),
    evidenceScope: "workflow-summary",
    runAttempt: typeof raw.run_attempt === "number" && Number.isSafeInteger(raw.run_attempt) && raw.run_attempt > 0 ? raw.run_attempt : null,
    repository,
    score: evaluation.evaluation.score,
    grade: evaluation.evaluation.grade,
    outcome: run.taskOutcome,
    storedAt: raw.updated_at || raw.created_at,
    evidenceCount: evidence.evidence.length,
    riskCount: evaluation.riskSignals.length,
    agent: "GitHub Actions",
    task: raw.name || "GitHub Actions workflow",
    durationMs: run.execution.durationMs,
    url: raw.html_url,
    branch: raw.head_branch || "",
    commitSha: raw.head_sha,
    workflow: raw.name || "GitHub Actions workflow",
    event: raw.event || "unknown",
    status: raw.status,
    conclusion: raw.conclusion,
    runNumber: raw.run_number,
    tests: run.tests,
    changes: run.changes,
    breakdown: evaluation.evaluation.breakdown,
    recommendations: evaluation.evaluation.recommendations,
    evidenceKinds: evidence.evidence.map((item) => item.kind),
    testEvidenceAvailable,
    testAssessment: testEvidenceAvailable ? "assessed" : "not-assessed",
    diffEvidenceAvailable,
    riskAssessment: diffEvidenceAvailable ? "assessed" : "not-assessed",
    scoreStatus: evaluation.scoreStatus,
    evidenceCoverage: evaluation.evidenceCoverage,
    artifactEvidence: { status: "unavailable", errors: ["No provenance-validated evidence artifact has been ingested for this run."], collectorRunId: null, repository: null, workflowRunId: null, commitSha: null },
  };
  return { ...record, evidence, evaluation };
}

export async function listLiveRuns(options: { limit: number; offset: number }): Promise<{ data: LiveRunRecord[]; pagination: { total: number; limit: number; offset: number; hasMore: boolean }; meta: { source: string; repository: string; authenticated: boolean; generatedAt: string; note: string; storage: "supabase" | "github-live" | "unavailable" } }> {
  const repository = configuredRepository();
  const page = Math.floor(options.offset / 100) + 1;
  const withinPageOffset = options.offset % 100;
  const payload = await githubGet<GitHubRunsResponse>("/repos/" + repository + "/actions/runs?per_page=100&page=" + page);
  let pageRuns = payload.workflow_runs;
  // A requested window can straddle GitHub's 100-item page boundary; fetch the next page so it is not silently short.
  if (withinPageOffset + options.limit > pageRuns.length && pageRuns.length === 100 && (page * 100) < payload.total_count) {
    const next = await githubGet<GitHubRunsResponse>("/repos/" + repository + "/actions/runs?per_page=100&page=" + (page + 1));
    pageRuns = [...pageRuns, ...next.workflow_runs];
  }
  const pageSummaries = pageRuns.map((raw) => {
    const normalized = normalizeWorkflowRun(repository, raw);
    const { evidence: _evidence, evaluation: _evaluation, ...summary } = normalized;
    return summary;
  });
  let storage: "supabase" | "github-live" | "unavailable" = durableStorageConfigured() ? "supabase" : "github-live";
  let note = "Workflow summaries use metadata only; opening a run evaluates separately collected evidence.";
  let data = pageSummaries.slice(withinPageOffset, withinPageOffset + options.limit);
  let total = payload.total_count;
  if (durableStorageConfigured()) {
    try {
      await saveRunSummaries(repository, pageSummaries);
      const archived = await listStoredRunSummaries({ repository, limit: options.limit, offset: options.offset });
      if (archived.data.length > 0 || options.offset === 0) { data = archived.data; total = archived.total; }
      note = "Workflow summaries use metadata only and are archived in Supabase Postgres. Opening a run separately evaluates available evidence and stores its detail snapshot. Historical archive records may not record scope.";
    } catch {
      storage = "unavailable";
      note = "GitHub Actions metadata summaries are live. Durable storage is configured but unavailable; these summaries may not be archived.";
    }
  } else {
    note = "Workflow summaries are live GitHub Actions metadata; opening a run collects additional evidence separately. Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY plus the SQL migration to enable durable history.";
  }
  return {
    data,
    pagination: { total, limit: options.limit, offset: options.offset, hasMore: options.offset + data.length < total },
    meta: { source: storage === "supabase" ? "github-actions-live+supabase" : "github-actions-live", repository, authenticated: Boolean(process.env.GITHUB_TOKEN), generatedAt: new Date().toISOString(), note, storage },
  };
}

function classifySensitivePath(path: string): "critical" | "high" | null {
  const normalized = path.replaceAll("\\\\", "/").toLowerCase();
  const parts = normalized.split("/");
  const basename = parts[parts.length - 1] || normalized;
  if ((basename.startsWith(".env") && !basename.endsWith(".example") && !basename.endsWith(".sample")) ||
      basename === "id_rsa" || basename === "id_ed25519" ||
      basename.includes("private-key") || basename.includes("private_key") ||
      ((basename.includes("secret") || basename.includes("credential")) &&
       [".json", ".yaml", ".yml", ".toml"].some((ext) => basename.endsWith(ext)))) return "critical";
  if (normalized.includes(".github/workflows/") ||
      ["auth", "authorization", "security", "crypto", "cryptography", "deploy", "terraform", "k8s", "kubernetes"].some((segment) => parts.includes(segment)) ||
      ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "requirements.txt", "pyproject.toml", "poetry.lock", "cargo.toml", "go.mod", "go.sum"].includes(basename)) return "high";
  return null;
}

async function collectCommitEvidence(repository: string, raw: GitHubRunApi, evidence: EvidenceBundle): Promise<void> {
  if (!raw.head_sha || !/^[a-f0-9]{7,40}$/i.test(raw.head_sha)) return;
  try {
    const commit = await githubGet<GitHubCommitApi>("/repos/" + repository + "/commits/" + raw.head_sha);
    // A missing, mismatched or malformed response is not a zero-file diff.
    if (commit.sha !== raw.head_sha || !Array.isArray(commit.files) ||
        commit.files.some(file => !file || typeof file.filename !== "string" || !file.filename ||
          typeof file.status !== "string" || ![file.additions, file.deletions, file.changes].every(n => Number.isSafeInteger(n) && n >= 0)) ||
        new Set(commit.files.map(file => file.filename)).size !== commit.files.length) return;
    const files = commit.files;
    const sensitiveFiles = files
      .map((file) => ({ path: file.filename, severity: classifySensitivePath(file.filename) }))
      .filter((file): file is { path: string; severity: "critical" | "high" } => file.severity !== null);
    const dependencyFiles = files.filter((file) => ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "requirements.txt", "pyproject.toml", "poetry.lock", "cargo.toml", "go.mod", "go.sum"].includes(file.filename.toLowerCase().split("/").pop() || "")).map((file) => file.filename);
    const diffEvidence = ingestGitDiffEvidence({
      baseCommit: commit.parents?.[0]?.sha || raw.head_sha,
      headCommit: raw.head_sha,
      filesChanged: files.length,
      linesAdded: commit.stats?.additions ?? files.reduce((sum, file) => sum + (file.additions || 0), 0),
      linesDeleted: commit.stats?.deletions ?? files.reduce((sum, file) => sum + (file.deletions || 0), 0),
      sourceId: "github-commit:" + raw.head_sha,
    });
    diffEvidence.data.changedFiles = files.map((file) => ({
      path: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
    }));
    diffEvidence.data.sensitiveFiles = sensitiveFiles;
    diffEvidence.data.dependencyFiles = dependencyFiles;
    diffEvidence.data.fileListTruncated = files.length >= 300;
    evidence.evidence.push(diffEvidence);
  } catch {
    // Keep run details usable when commit-level permissions or GitHub API limits prevent diff retrieval.
    // Missing diff evidence remains explicitly unassessed.
  }
}

type EvidenceArtifact = { id: number; name: string; expired: boolean; digest?: string | null; size_in_bytes?: number };

async function collectArtifactTestEvidence(repository: string, raw: GitHubRunApi, evidence: EvidenceBundle): Promise<NonNullable<LiveRunRecord["artifactEvidence"]>> {
  const base = "/repos/" + repository;
  const unavailable = { collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
  const attempt = raw.run_attempt;
  if (raw.event !== "push" || raw.head_branch !== "main" || raw.path !== ".github/workflows/ci.yml" || raw.status !== "completed" || typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1) {
    return { ...unavailable, status: "unavailable", errors: ["Original CI evidence requires a completed main-branch CI push with a known attempt."] };
  }
  const expected = { repository, workflowRunId: raw.id, commitSha: raw.head_sha, runAttempt: attempt };
  try {
    const artifactResponse = await githubGet<{ artifacts: EvidenceArtifact[] }>(base + "/actions/runs/" + raw.id + "/artifacts?per_page=100");
    const artifact = (artifactResponse.artifacts || []).find((item) => item.name === "agentiq-evidence-attempt-" + attempt && !item.expired);
    if (!artifact) return { ...unavailable, status: "unavailable", errors: ["Original CI evidence for this exact run attempt is missing or expired."] };
    if (typeof artifact.size_in_bytes === "number" && artifact.size_in_bytes > 10_000_000) {
      return { status: "rejected", errors: ["Evidence artifact exceeds the 10 MB download limit."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    }
    const token = process.env.GITHUB_TOKEN;
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AgentIQ" };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch("https://api.github.com" + base + "/actions/artifacts/" + artifact.id + "/zip", { headers, cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new GitHubLiveError("GitHub could not download the evidence artifact (HTTP " + response.status + ").", response.status === 403 ? 502 : 502);
    const archive = new Uint8Array(await response.arrayBuffer());
    if (archive.byteLength > 10_000_000) return { status: "rejected", errors: ["Downloaded evidence artifact exceeds the 10 MB limit."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    if (artifact.digest) {
      const actual = "sha256:" + createHash("sha256").update(archive).digest("hex");
      if (actual !== artifact.digest) return { status: "rejected", errors: ["Artifact SHA-256 digest does not match GitHub's artifact metadata."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    }
    const json = readZipTextMember(archive, "agentiq-evidence.json");
    if (!json) return { status: "rejected", errors: ["The artifact ZIP does not contain agentiq-evidence.json at its root."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    let parsed: unknown;
    try { parsed = JSON.parse(json); } catch { return { status: "rejected", errors: ["Evidence artifact JSON is malformed."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha }; }
    const validation = validateEvidenceArtifact(parsed, expected);
    if (!validation.valid) return { status: "rejected", errors: validation.errors, collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    const rawReport = readZipTextMember(archive, "test-results.json");
    if (!rawReport) return { status: "rejected", errors: ["Evidence artifact is missing raw test-results.json."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    let report;
    try { report = parseTestReport(rawReport, "vitest-json"); }
    catch (error) {
      const message = error instanceof Error ? error.message : "Raw test report is invalid.";
      return { status: "rejected", errors: ["Raw test report rejected: " + message.slice(0, 200)], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    }
    const bundle = parsed as EvidenceBundle;
    const tests = bundle.evidence.find((item) => item.kind === "test-suite");
    if (!tests || !validation.testSummary) return { status: "rejected", errors: ["Validated artifact did not contain a usable test-suite record."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    if (report.framework !== validation.testSummary.framework) {
      return { status: "rejected", errors: ["Raw test report framework does not match the provenance-bound evidence summary."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    }
    if (report.total !== validation.testSummary.total || report.passed !== validation.testSummary.passed ||
        report.failed !== validation.testSummary.failed || report.skipped !== validation.testSummary.skipped) {
      return { status: "rejected", errors: ["Raw test report counts do not match the provenance-bound evidence summary."], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
    }
    // A conflicting ID causes the normalizer to drop one fact while coverage
    // still sees both kinds. Reject before importing the untrusted artifact.
    if (evidence.evidence.some((item) => item.id === tests.id)) {
      return { ...unavailable, status: "rejected", errors: ["Artifact test evidence ID conflicts with collected evidence."] };
    }
    evidence.evidence.push(tests);
    return { status: "verified", errors: [], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha, testSummary: { framework: report.framework, total: report.total, passed: report.passed, failed: report.failed, skipped: report.skipped } };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Evidence artifact ingestion failed.";
    return { status: "unavailable", errors: [message.slice(0, 300)], collectorRunId: null, repository, workflowRunId: String(raw.id), commitSha: raw.head_sha };
  }
}

/** Bind jobs to the attempt observed in the run metadata, not GitHub's moving
 * latest-attempt listing. Do not fall back to unbound logs after an error. */
async function collectAttemptJobs(repository: string, raw: GitHubRunApi): Promise<{ jobs: GitHubJobApi[]; notes: string[]; complete: boolean }> {
  const attempt = raw.run_attempt;
  if (typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1) {
    return { jobs: [], complete: false, notes: ["Job evidence unavailable because the workflow run attempt is unknown."] };
  }
  try {
    const path = "/repos/" + repository + "/actions/runs/" + raw.id + "/attempts/" + attempt + "/jobs?per_page=100";
    const payload = await githubGet<GitHubJobsResponse>(path);
    if (!Array.isArray(payload.jobs)) return { jobs: [], complete: false, notes: ["Job evidence unavailable: invalid attempt job response."] };
    // The attempt-scoped API establishes the association. When GitHub also
    // supplies identity fields, discard any explicitly mismatched job.
    const matching = payload.jobs.filter(job => job && Number.isSafeInteger(job.id) && job.id > 0 && typeof job.name === "string" && typeof job.status === "string" &&
      (job.run_id === undefined || job.run_id === raw.id) &&
      (job.run_attempt === undefined || job.run_attempt === attempt) &&
      (job.head_sha === undefined || job.head_sha === raw.head_sha));
    const seen = new Set<number>();
    const jobs = matching.filter(job => {
      if (seen.has(job.id)) return false;
      seen.add(job.id);
      return true;
    });
    const notes: string[] = [];
    if (jobs.length !== payload.jobs.length) notes.push("Excluded jobs with mismatched run, attempt, commit, duplicate IDs or invalid identity.");
    if (payload.total_count > payload.jobs.length) notes.push("Job evidence is limited to the first 100 jobs of the observed attempt.");
    const countMatches = Number.isSafeInteger(payload.total_count) && payload.total_count === payload.jobs.length;
    if (!countMatches && !(payload.total_count > payload.jobs.length)) notes.push("Attempt job-list completeness could not be established.");
    return { jobs, notes, complete: countMatches && jobs.length === payload.jobs.length };
  } catch {
    return { jobs: [], complete: false, notes: ["Job evidence unavailable for observed workflow attempt " + attempt + "."] };
  }
}

// Re-evaluate archived details carrying explicit partial-coverage markers.
// Older evidence without a marker is not retroactively classified.
type LiveRunDetail = LiveRunRecord & { evidence: EvidenceBundle; evaluation: ReturnType<typeof evaluateEvidence>; jobs: GitHubJobApi[] };
function enforceArchivedCoverage(detail: LiveRunDetail): LiveRunDetail {
  const partialDiff = detail.evidence?.evidence?.some(item => item.kind === "diff" && item.data.fileListTruncated === true);
  const partialTests = detail.evidence?.evidence?.some(item => item.kind === "test-suite" && item.data.jobLogCoveragePartial === true);
  if (!partialDiff && !partialTests) return detail;
  const run = evidenceBundleToAgentRun(detail.evidence);
  run.taskOutcome = detail.outcome;
  run.execution.durationMs = detail.durationMs;
  const evaluation = evaluateEvidence(detail.evidence, run);
  return {
    ...detail,
    score: evaluation.evaluation.score,
    grade: evaluation.evaluation.grade,
    breakdown: evaluation.evaluation.breakdown,
    scoreStatus: evaluation.scoreStatus,
    evidenceCoverage: evaluation.evidenceCoverage,
    testEvidenceAvailable: evaluation.evidenceCoverage.tests,
    testAssessment: partialTests ? "partial" : detail.testAssessment,
    diffEvidenceAvailable: evaluation.evidenceCoverage.safety,
    riskAssessment: partialDiff ? "partial" : detail.riskAssessment,
    riskCount: evaluation.riskSignals.length,
    recommendations: [...new Set([...evaluation.evaluation.recommendations, ...detail.recommendations])],
    evaluation,
  };
}

export async function getLiveRun(runId: string): Promise<LiveRunRecord & { evidence: EvidenceBundle; evaluation: ReturnType<typeof evaluateEvidence>; jobs: GitHubJobApi[] }> {
  if (!/^\d+$/.test(runId)) throw new GitHubLiveError("Run ID must be a numeric GitHub Actions run ID.", 400);
  const repository = configuredRepository();
  let raw: GitHubRunApi;
  try { raw = await githubGet<GitHubRunApi>("/repos/" + repository + "/actions/runs/" + runId); }
  catch (error) {
    if (durableStorageConfigured()) {
      try {
        const archived = await getStoredRunDetail(repository, runId);
        if (archived && typeof archived === "object") return enforceArchivedCoverage(archived as LiveRunDetail);
      } catch { /* preserve the original GitHub error if the archive is unavailable */ }
    }
    throw error;
  }
  const { jobs, notes: jobNotes, complete: jobsComplete } = await collectAttemptJobs(repository, raw);
  const normalized = normalizeWorkflowRun(repository, raw, jobs);
  for (const item of normalized.evidence.evidence) {
    if (item.kind === "workflow-job") item.data.runAttempt = raw.run_attempt;
  }
  // Collect trusted diff evidence before admitting the artifact ID.
  await collectCommitEvidence(repository, raw, normalized.evidence);
  const artifactEvidence = await collectArtifactTestEvidence(repository, raw, normalized.evidence);
  normalized.artifactEvidence = artifactEvidence;
  if (artifactEvidence.status !== "verified") await collectTestEvidence(repository, raw, jobs, normalized.evidence, jobsComplete);
  const refreshedRun = evidenceBundleToAgentRun(normalized.evidence);
  refreshedRun.id = String(raw.id);
  refreshedRun.taskOutcome = normalizeOutcome(raw.conclusion);
  if (raw.status !== "completed") {
    refreshedRun.execution.durationMs = Math.max(0, Date.now() - Date.parse(raw.run_started_at || raw.created_at));
  }
  const refreshedEvaluation = evaluateEvidence(normalized.evidence, refreshedRun);
  normalized.score = refreshedEvaluation.evaluation.score;
  normalized.grade = refreshedEvaluation.evaluation.grade;
  normalized.evidenceCount = normalized.evidence.evidence.length;
  normalized.riskCount = refreshedEvaluation.riskSignals.length;
  normalized.durationMs = refreshedRun.execution.durationMs;
  normalized.changes = refreshedRun.changes;
  normalized.tests = refreshedRun.tests;
  normalized.breakdown = refreshedEvaluation.evaluation.breakdown;
  normalized.recommendations = [...refreshedEvaluation.evaluation.recommendations, ...jobNotes];
  normalized.evidenceKinds = normalized.evidence.evidence.map((item) => item.kind);
  normalized.testEvidenceAvailable = refreshedEvaluation.evidenceCoverage.tests;
  normalized.testAssessment = normalized.testEvidenceAvailable ? "assessed" :
    normalized.evidence.evidence.some(item => item.kind === "test-suite") ? "partial" : "not-assessed";
  normalized.diffEvidenceAvailable = refreshedEvaluation.evidenceCoverage.safety;
  normalized.riskAssessment = normalized.diffEvidenceAvailable ? "assessed" :
    normalized.evidence.evidence.some((item) => item.kind === "diff") ? "partial" : "not-assessed";
  normalized.scoreStatus = refreshedEvaluation.scoreStatus;
  normalized.evidenceCoverage = refreshedEvaluation.evidenceCoverage;
  normalized.evaluation = refreshedEvaluation;
  if (artifactEvidence.status !== "verified" && artifactEvidence.errors.length) {
    normalized.recommendations = [...normalized.recommendations, "Evidence artifact " + artifactEvidence.status + ": " + artifactEvidence.errors.join(" ")];
  }
  const detail: LiveRunDetail = { ...normalized, evidenceScope: "run-detail", jobs };
  if (durableStorageConfigured()) {
    try { await saveRunDetail(repository, runId, detail, normalized.storedAt); }
    catch { /* transient archive failures must not break live details */ }
  }
  return detail;
}
