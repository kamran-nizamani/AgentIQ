import { describe, expect, it } from "vitest";
import { parseTestLogSummary } from "../src/test-log.js";

describe("test log summary parsing", () => {
  it("parses Vitest pass/fail/skip summaries", () => {
    expect(parseTestLogSummary(" ✓ src/a.test.ts (2 tests)\n Tests  1 failed | 8 passed | 1 skipped (10)")).toEqual({
      framework: "vitest", total: 10, passed: 8, failed: 1, skipped: 1,
    });
  });

  it("parses Jest totals", () => {
    expect(parseTestLogSummary("Tests:       2 failed, 9 passed, 1 skipped, 12 total")).toEqual({
      framework: "jest", total: 12, passed: 9, failed: 2, skipped: 1,
    });
  });

  it("parses pytest summaries and duration", () => {
    expect(parseTestLogSummary("===== 3 failed, 12 passed, 2 skipped in 1.24s =====")).toEqual({
      framework: "pytest", total: 17, passed: 12, failed: 3, skipped: 2, durationMs: 1240,
    });
  });

  it.each([
    ["Tests  2 passed | 1 skipped | 1 todo (4)", "vitest"],
    ["Tests: 2 passed, 1 skipped, 1 todo, 4 total", "jest"],
    ["Tests: 2 passed, 1 pending, 1 todo, 4 total", "jest"],
    ["===== 2 passed, 1 skipped, 1 xfailed, 2 warnings in 1.24s =====", "pytest"],
  ])("accounts for every explicitly skipped outcome: %s", (log, framework) => {
    expect(parseTestLogSummary(log)).toMatchObject({ framework, total: 4, passed: 2, failed: 0, skipped: 2 });
  });

  it.each([
    "Tests  2 passed (4)",
    "Tests: 2 passed, 4 total",
    "Tests  2 passed | 2 passed (4)",
    "Tests: 2 passed, 2 passed, 4 total",
    "Tests: 2 passed, 1 unknown, 3 total",
    "Tests  2.5 passed (5)",
    "Tests: -2 passed, 2 total",
    "Tests  9007199254740992 passed (9007199254740992)",
    "Tests: 0 passed, 0 total",
    "===== 2 passed, 1 xpassed in 1.24s =====",
    "===== 2 passed, 1 rerun in 1.24s =====",
    "===== 2 passed, 1 passed in 1.24s =====",
    "===== 2 passed, 1.5 failed in 1.24s =====",
  ])("does not score an incomplete or ambiguous summary: %s", (log) => {
    expect(parseTestLogSummary(log)).toBeNull();
  });

  it("does not invent counts when no supported summary exists", () => {
    expect(parseTestLogSummary("Run tests\nAll steps completed.")).toBeNull();
  });
});
