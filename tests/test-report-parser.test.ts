import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseTestReport } from "../src/test-report-parser.js";

describe("parseTestReport", () => {
  it("parses JUnit XML testcase outcomes and durations", () => {
    const xml = `<?xml version="1.0"?>
      <testsuites><testsuite name="unit" tests="3">
        <testcase name="ok" time="0.01"/>
        <testcase name="broken" time="0.20"><failure message="expected true"/></testcase>
        <testcase name="later"><skipped/></testcase>
      </testsuite></testsuites>`;
    expect(parseTestReport(xml)).toMatchObject({
      format: "junit-xml", framework: "junit", total: 3, passed: 1,
      failed: 1, skipped: 1, durationMs: 210, warnings: [],
    });
  });

  it("falls back to suite counters when XML contains no testcase elements", () => {
    expect(parseTestReport('<testsuites><testsuite tests="8" failures="2" errors="1" skipped="1" time="2.5"/></testsuites>'))
      .toMatchObject({ total: 8, passed: 4, failed: 3, skipped: 1, durationMs: 2500 });
  });

  it.each([
    '<testsuite tests="1" failures="invalid"/>',
    '<testsuite tests="1" errors="-1"/>',
    '<testsuite tests="1" skipped="0.5"/>',
    '<testsuite tests="1" passed=""/>',
    '<testsuite tests="1" failures="1" failures="0"/>',
    '<testsuite passed="0"/>',
    '<testsuites><testsuite tests="1" failures="2"/><testsuite tests="3"/></testsuites>',
    '<testsuites><testsuite tests="1" passed="2"/><testsuite tests="2"/></testsuites>',
    '<testsuite tests="1" failures="0x0"/>',
    '<testsuite tests="1" failures=1/>',
  ])("rejects invalid or contradictory individual JUnit suite counters: %s", (xml) => {
    expect(() => parseTestReport(xml)).toThrow(/JUnit|inconsistent|duplicate|invalid or negative/i);
  });

  it("infers missing passed counts per suite, not across the entire document", () => {
    expect(parseTestReport('<testsuites><testsuite tests="3" passed="1" failures="1" skipped="1"/><testsuite tests="4" errors="1"/></testsuites>'))
      .toMatchObject({ total: 7, passed: 4, failed: 2, skipped: 1, warnings: [] });
  });

  it("does not mistake a greater-than sign in a quoted suite name for the tag end", () => {
    expect(parseTestReport('<testsuite name="a > b" tests="2" failures="1" />'))
      .toMatchObject({ total: 2, passed: 1, failed: 1, skipped: 0, warnings: [] });
  });

  it("keeps explicitly unclassified suite outcomes visible", () => {
    expect(parseTestReport('<testsuites><testsuite tests="3" passed="1"/><testsuite tests="1"/></testsuites>'))
      .toMatchObject({ total: 4, passed: 2, failed: 0, skipped: 0, warnings: ["Some tests have an unclassified status."] });
  });

  it("parses Jest JSON counts and duration", () => {
    expect(parseTestReport(JSON.stringify({
      numTotalTests: 12, numPassedTests: 10, numFailedTests: 1, numPendingTests: 1,
      startTime: 1000, endTime: 2500,
    }), "jest-json")).toMatchObject({
      format: "jest-json", framework: "jest", total: 12, passed: 10,
      failed: 1, skipped: 1, durationMs: 1500,
    });
  });

  it("parses Vitest JSON using the shared Jest-compatible schema", () => {
    expect(parseTestReport('{"numTotalTests":4,"numPassedTests":4,"numFailedTests":0}', "vitest-json"))
      .toMatchObject({ framework: "vitest", total: 4, passed: 4, failed: 0, skipped: 0, durationMs: null });
  });

  it("parses pytest-json-report counts and seconds", () => {
    expect(parseTestReport(JSON.stringify({
      summary: { total: 7, passed: 4, failed: 1, error: 1, skipped: 1, xfailed: 0 },
      duration: 1.234,
    }), "pytest-json")).toMatchObject({
      format: "pytest-json", framework: "pytest", total: 7, passed: 4,
      failed: 2, skipped: 1, durationMs: 1234,
    });
  });

  it("reports unclassified tests without inventing outcomes", () => {
    expect(parseTestReport('{"numTotalTests":5,"numPassedTests":3,"numFailedTests":1}', "jest-json").warnings)
      .toContain("Some tests have an unclassified status.");
  });

  it("rejects malformed JSON and unsupported XML", () => {
    expect(() => parseTestReport("{", "jest-json")).toThrow("not valid JSON");
    expect(() => parseTestReport("<root/>", "junit-xml")).toThrow("does not look like JUnit XML");
  });

  it("rejects inconsistent test counts", () => {
    expect(() => parseTestReport('{"numTotalTests":2,"numPassedTests":2,"numFailedTests":1}', "jest-json"))
      .toThrow("counts are inconsistent");
  });

  it("rejects invalid pytest summary", () => {
    expect(() => parseTestReport('{"summary":{"total":4,"passed":-1}}', "pytest-json"))
      .toThrow("requires valid total and passed counts");
  });

  it("counts pending and todo tests without dropping either category", () => {
    expect(parseTestReport(JSON.stringify({
      numTotalTests: 5, numPassedTests: 2, numFailedTests: 0,
      numPendingTests: 1, numTodoTests: 2,
    }), "vitest-json")).toMatchObject({ total: 5, passed: 2, failed: 0, skipped: 3, warnings: [] });
  });

  it("rejects supplied malformed optional Jest/Vitest counts rather than treating them as zero", () => {
    for (const format of ["jest-json", "vitest-json"] as const) {
      for (const key of ["numPendingTests", "numTodoTests"]) {
        for (const value of [-1, 1.5, null, false, "", "invalid"]) {
          expect(() => parseTestReport(JSON.stringify({
            numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, [key]: value,
          }), format), `${format}: ${key}=${JSON.stringify(value)}`).toThrow(/invalid.*count/i);
        }
      }
    }
  });

  it("rejects supplied malformed optional pytest counts instead of losing failure signals", () => {
    for (const key of ["failed", "error", "skipped", "xfailed"]) {
      for (const value of [-1, 1.5, null, false, "", "invalid"]) {
        expect(() => parseTestReport(JSON.stringify({
          summary: { total: 1, passed: 1, [key]: value },
        }), "pytest-json"), `${key}=${JSON.stringify(value)}`).toThrow(/invalid.*count/i);
      }
    }
  });

  it("preserves absent optional counts and explicit numeric zero", () => {
    expect(parseTestReport('{"numTotalTests":1,"numPassedTests":1,"numFailedTests":0}', "vitest-json"))
      .toMatchObject({ passed: 1, failed: 0, skipped: 0, warnings: [] });
    expect(parseTestReport('{"summary":{"total":1,"passed":1,"failed":0,"error":"0","skipped":0,"xfailed":0}}', "pytest-json"))
      .toMatchObject({ passed: 1, failed: 0, skipped: 0, warnings: [] });
  });

  it("does not publish CI evidence from a report with a malformed supplied count", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentiq-report-"));
    const script = fileURLToPath(new URL("../scripts/write-ci-evidence.ts", import.meta.url));
    const artifact = join(dir, "agentiq-evidence.json");
    const env = {
      PATH: process.env.PATH, GITHUB_REPOSITORY: "fixture/example",
      GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SHA: "fixture-sha", GITHUB_WORKFLOW: "CI",
    };
    const run = (pending: number) => {
      writeFileSync(join(dir, "test-results.json"), JSON.stringify({
        numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: pending,
      }));
      return spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script],
        { cwd: dir, env, encoding: "utf8", timeout: 10_000 });
    };
    try {
      const malformed = run(-1);
      expect(malformed.error).toBeUndefined();
      expect(malformed.status).not.toBe(0);
      expect(existsSync(artifact)).toBe(false);
      const valid = run(0);
      expect(valid.status, valid.stderr).toBe(0);
      expect(JSON.parse(readFileSync(artifact, "utf8")).evidence[1].data)
        .toMatchObject({ total: 1, passed: 1, failed: 0, skipped: 0, runAttempt: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['{"numTotalTests":1,"numPassedTests":0,"numFailedTests":1,"numPassedTests":1,"numFailedTests":0}', "vitest-json"],
    ['{"numTotalTests":1,"numPassedTests":1,"numFailedTests":1,"numFailed\\u0054ests":0}', "jest-json"],
    ['{"summary":{"total":1,"passed":0,"failed":1,"passed":1,"failed":0}}', "pytest-json"],
    ['{"summary":{"total":1,"passed":0,"failed":1},"summary":{"total":1,"passed":1}}', "pytest-json"],
  ] as const)("rejects duplicate JSON members: %s", (content, format) => {
    expect(() => parseTestReport(content, format)).toThrow(/duplicate JSON member/i);
  });

  it("accepts repeated keys in separate objects and punctuation in strings", () => {
    const report = JSON.stringify({
      numTotalTests: 1, numPassedTests: 1, numFailedTests: 0,
      suites: [{ name: 'string with "{duplicate}": value' }, { name: "Unicode سندھ" }],
    });
    expect(parseTestReport(report, "vitest-json")).toMatchObject({ passed: 1, failed: 0 });
  });

  it("does not publish CI evidence from a duplicate count report", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentiq-duplicate-"));
    const script = fileURLToPath(new URL("../scripts/write-ci-evidence.ts", import.meta.url));
    const artifact = join(dir, "agentiq-evidence.json");
    const env = {
      PATH: process.env.PATH, GITHUB_REPOSITORY: "fixture/example",
      GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SHA: "fixture-sha", GITHUB_WORKFLOW: "CI",
    };
    const run = (content: string) => {
      writeFileSync(join(dir, "test-results.json"), content);
      return spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script],
        { cwd: dir, env, encoding: "utf8", timeout: 10_000 });
    };
    try {
      const ambiguous = run('{"numTotalTests":1,"numPassedTests":0,"numFailedTests":1,"numPassedTests":1,"numFailedTests":0}');
      expect(ambiguous.error).toBeUndefined();
      expect(ambiguous.status).not.toBe(0);
      expect(existsSync(artifact)).toBe(false);
      const valid = run('{"numTotalTests":1,"numPassedTests":0,"numFailedTests":1}');
      expect(valid.status, valid.stderr).toBe(0);
      expect(JSON.parse(readFileSync(artifact, "utf8")).evidence[1].data)
        .toMatchObject({ total: 1, passed: 0, failed: 1, skipped: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces a 5 MiB input limit", () => {
    expect(() => parseTestReport("x".repeat(5 * 1024 * 1024 + 1), "junit-xml"))
      .toThrow("5 MiB size limit");
  });
});
