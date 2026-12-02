import { describe, expect, it, vi, afterEach } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { evaluateAgentRun } from "../src/scoring.js";
import { evaluateEvidence } from "../src/evaluation.js";
import { createEvidenceBundle, ingestGitDiffEvidence, ingestGitHubActionsRun, ingestTestEvidence } from "../src/ingestion.js";
import { evidenceBundleToAgentRun } from "../src/normalize.js";
import { parseTestReport } from "../src/test-report-parser.js";
import { parseTestLogSummary } from "../src/test-log.js";
import intelligence from "../api/intelligence.js";
import runById from "../api/runs/[id].js";
import type { AgentRun } from "../src/types.js";

const run = (over: Partial<AgentRun> = {}): AgentRun => ({
  id: "r", taskOutcome: "success", tests: { total: 10, passed: 10, failed: 0 },
  changes: { filesChanged: 1, linesAdded: 1, linesDeleted: 0 }, execution: { durationMs: 1000 },
  humanIntervention: { required: false, interventions: 0 }, rollback: false, ...over,
});
const wf = () => ingestGitHubActionsRun({ runId: 1, workflowName: "CI", status: "completed", conclusion: "success", startedAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-01T00:05:00Z", repository: "o/r", commitSha: "abc1234" });
const tests = (id = "t1") => ingestTestEvidence({ framework: "vitest", total: 10, passed: 10, failed: 0, sourceId: id });
const diff = () => ingestGitDiffEvidence({ baseCommit: "a", headCommit: "b", filesChanged: 1, linesAdded: 1, linesDeleted: 0, sourceId: "d" });

describe("scoring robustness (audit regressions)", () => {
  it("never returns NaN scores: rejects non-finite or invalid inputs", () => {
    expect(() => evaluateAgentRun(run({ tests: { total: 10, passed: NaN, failed: 0 } }))).toThrow(/finite/);
    expect(() => evaluateAgentRun(run({ execution: { durationMs: NaN } }))).toThrow(/finite/);
    expect(() => evaluateAgentRun(run({ execution: { durationMs: 1, estimatedCostUsd: NaN } }))).toThrow(/finite/);
    expect(() => evaluateAgentRun(run({ taskOutcome: "bogus" as never }))).toThrow(/taskOutcome/);
    expect(() => evaluateAgentRun(null as never)).toThrow();
  });
  it("keeps scores within 0-100 and is deterministic", () => {
    const e = evaluateAgentRun(run({ execution: { durationMs: 1e12, estimatedCostUsd: 1e6 } }));
    expect(e.score).toBeGreaterThanOrEqual(0);
    expect(e.score).toBeLessThanOrEqual(100);
    expect(JSON.stringify(evaluateAgentRun(run()))).toBe(JSON.stringify(evaluateAgentRun(run())));
  });
  it("rejects policies with negative or NaN weights that could push the score out of range", () => {
    const b = createEvidenceBundle([...wf(), tests(), diff()]);
    const p = { id: "x", outcomeWeight: -1, testsWeight: 0.5, efficiencyWeight: 1.5, autonomyWeight: 0, safetyWeight: 0 };
    expect(() => evaluateEvidence(b, run(), p)).toThrow(/non-negative/);
    expect(() => evaluateEvidence(b, run(), { ...p, outcomeWeight: NaN, efficiencyWeight: 0.3, testsWeight: 0.3, autonomyWeight: 0.2, safetyWeight: 0.2 })).toThrow(/finite/);
  });
  it("counts duplicate evidence IDs once", () => {
    const b = createEvidenceBundle([...wf(), tests(), tests(), diff()]);
    expect(evidenceBundleToAgentRun(b).tests.total).toBe(10);
  });
  it("tolerates unparsable workflow timestamps without producing NaN duration", () => {
    const events = ingestGitHubActionsRun({ runId: 2, workflowName: "CI", status: "completed", conclusion: "success", startedAt: "garbage", completedAt: "also-garbage", repository: "o/r", commitSha: "abc1234" });
    expect(evidenceBundleToAgentRun(createEvidenceBundle(events)).execution.durationMs).toBe(0);
  });
});

describe("test report parsing (audit regressions)", () => {
  it("does not count <failure> text inside CDATA or comments as a failure", () => {
    const xml = '<testsuite><testcase name="a"><system-out><![CDATA[log <failure> text]]></system-out></testcase><testcase name="b"><!-- <failure/> --></testcase></testsuite>';
    expect(parseTestReport(xml)).toMatchObject({ total: 2, passed: 2, failed: 0 });
  });
  it("still counts real failures, skips, and self-closing cases", () => {
    const xml = '<testsuite><testcase name="a"/><testcase name="b"><failure message="x"/></testcase><testcase name="c"><skipped/></testcase></testsuite>';
    expect(parseTestReport(xml)).toMatchObject({ total: 3, passed: 1, failed: 1, skipped: 1 });
  });
  it("parses malformed/unclosed XML in linear time", () => {
    const start = Date.now();
    try { parseTestReport("<testsuite>" + "<testcase ".repeat(300_000)); } catch { /* rejection is acceptable */ }
    try { parseTestReport("<testsuite>" + '<testcase name="a">'.repeat(200_000)); } catch { /* rejection is acceptable */ }
    expect(Date.now() - start).toBeLessThan(3000);
  });
  it("parses GitHub Actions timestamped and ANSI-coloured test logs", () => {
    expect(parseTestLogSummary("2026-12-03T00:21:11.1234567Z       Tests  1 failed | 164 passed (165)")).toMatchObject({ framework: "vitest", total: 165, passed: 164, failed: 1 });
    expect(parseTestLogSummary("2026-12-03T00:21:11.1234567Z \u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m164 passed\u001b[39m\u001b[22m\u001b[90m (164)\u001b[39m")).toMatchObject({ total: 164, passed: 164 });
    expect(parseTestLogSummary("2026-12-03T00:21:11Z Tests:       1 failed, 4 passed, 5 total")).toMatchObject({ framework: "jest", total: 5 });
  });
});

type Captured = { statusCode: number; headers: Record<string, string>; body: string; setHeader(n: string, v: string | number): void; end(b?: string): void };
const capture = (): Captured => ({ statusCode: 200, headers: {}, body: "", setHeader(n, v) { this.headers[n] = String(v); }, end(b = "") { this.body = b; } });
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });

describe("API behaviour (audit regressions; GitHub is mocked)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("scores a readable-but-empty repository's project hygiene as 0, not 'unknown'", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/repos/o/empty") return J({ id: 1, name: "empty", full_name: "o/empty", html_url: "u", description: null, private: false, archived: false, default_branch: "main", language: null, stargazers_count: 0, forks_count: 0, open_issues_count: 0, pushed_at: new Date().toISOString(), license: null, created_at: "2020-01-01T00:00:00Z", updated_at: "2020-01-01T00:00:00Z" });
      if (path === "/repos/o/empty/contents") return J([]);
      return J({ message: "Not Found" }, 404);
    }));
    const res = capture();
    await intelligence({ method: "GET", url: "/api/intelligence?repo=o/empty" } as unknown as IncomingMessage, res as unknown as ServerResponse);
    const docs = JSON.parse(res.body).data[0].data.health.components.find((c: { key: string }) => c.key === "docs");
    expect(docs.score).toBe(0);
  });
  it("returns 400 (not 502) for a malformed percent-encoded run id", async () => {
    const res = capture();
    await runById({ method: "GET", url: "/api/runs/%E0%A4%A" } as unknown as IncomingMessage, res as unknown as ServerResponse);
    expect(res.statusCode).toBe(400);
  });
});

describe("API hardening (audit regressions; GitHub is mocked)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const call = async (handler: (q: IncomingMessage, s: ServerResponse) => unknown, method: string, url: string, body?: unknown) => {
    const { Readable } = await import("node:stream");
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url, headers: {} });
    const res = capture();
    await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
    return res;
  };
  it("retries anonymously when the server GitHub token is rejected with 401", async () => {
    vi.stubEnv("GITHUB_TOKEN", "bad-token");
    const fetchMock = vi.fn(async (_i: RequestInfo | URL, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      return auth ? J({ message: "Bad credentials" }, 401) : J({ message: "Not Found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await call(intelligence, "GET", "/api/intelligence?repo=o/r");
    expect(JSON.parse(res.body).data[0].error.code).toBe("NOT_FOUND"); // reached GitHub anonymously, not INSPECTION_FAILED
  });
  it("returns 429 with Retry-After when every repository is rate limited", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => J({ message: "rate" }, 429)));
    const res = await call(intelligence, "GET", "/api/intelligence?repo=o/r");
    expect(res.statusCode).toBe(429);
    expect(res.headers["Retry-After"]).toBe("60");
  });
  it("rejects non-decimal query integers and does not leak internal error text", async () => {
    const { default: runs } = await import("../api/runs.js");
    for (const q of ["limit=0x10", "limit=1e1", "limit=1.0"]) expect((await call(runs, "GET", "/api/runs?" + q)).statusCode).toBe(400);
    vi.stubGlobal("fetch", vi.fn(async () => J({ total_count: 1, workflow_runs: [null] })));
    const res = await call(runs, "GET", "/api/runs?limit=5");
    expect(res.body).not.toMatch(/Cannot read properties/);
  });
  it("benchmarks: malformed records give a generic 400 without JS error text", async () => {
    const { default: benchmarks } = await import("../api/benchmarks.js");
    const res = await call(benchmarks, "POST", "/api/benchmarks", { runs: [{ evaluation: {} }] });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toMatch(/reading '/);
  });
});
