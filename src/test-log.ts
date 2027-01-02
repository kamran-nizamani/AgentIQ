export interface ParsedTestSummary {
  framework: "vitest" | "jest" | "pytest";
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  durationMs?: number;
}

type Outcome = "passed" | "failed" | "skipped" | "diagnostic";
type Counts = Pick<ParsedTestSummary, "passed" | "failed" | "skipped">;

function parseCounts(parts: string[], categories: Record<string, Outcome>): Counts | null {
  const result: Counts = { passed: 0, failed: 0, skipped: 0 };
  const seen = new Set<string>();
  for (const part of parts) {
    const match = /^(\d+)\s+([a-z]+)$/i.exec(part.trim());
    if (!match) return null;
    const category = match[2].toLowerCase().replace(/^(errors|warnings)$/, value => value.slice(0, -1));
    if (!Object.hasOwn(categories, category) || seen.has(category)) return null;
    const count = Number(match[1]);
    if (!Number.isSafeInteger(count)) return null;
    seen.add(category);
    const outcome = categories[category];
    if (outcome !== "diagnostic") result[outcome] += count;
  }
  return Object.values(result).every(Number.isSafeInteger) ? result : null;
}

function completeCounts(counts: Counts | null, declared?: number): (Counts & { total: number }) | null {
  if (!counts) return null;
  const total = counts.passed + counts.failed + counts.skipped;
  if (!Number.isSafeInteger(total) || total <= 0 || (declared !== undefined && declared !== total)) return null;
  return { ...counts, total };
}

const runnerCategories: Record<string, Outcome> = {
  passed: "passed", failed: "failed", skipped: "skipped", todo: "skipped",
};

function parseVitest(log: string): ParsedTestSummary | null {
  const lines = log.split(/\r?\n/).filter((line) => /^\s*Tests\s+/i.test(line) && /\b(?:passed|failed|skipped|todo)\b/i.test(line));
  const line = lines[lines.length - 1];
  const match = line && /^\s*Tests\s+(.+?)(?:\s+\((\d+)\))?\s*$/i.exec(line);
  if (!match) return null;
  const count = completeCounts(parseCounts(match[1].split("|"), runnerCategories),
    match[2] === undefined ? undefined : Number(match[2]));
  return count ? { framework: "vitest", ...count } : null;
}

function parseJest(log: string): ParsedTestSummary | null {
  const lines = log.split(/\r?\n/).filter((line) => /^\s*Tests:\s*/i.test(line) && /\btotal\b/i.test(line));
  const line = lines[lines.length - 1];
  const match = line && /^\s*Tests:\s*(.+),\s*(\d+)\s+total\s*$/i.exec(line);
  if (!match) return null;
  const count = completeCounts(parseCounts(match[1].split(","), { ...runnerCategories, pending: "skipped" }), Number(match[2]));
  return count ? { framework: "jest", ...count } : null;
}

function parsePytest(log: string): ParsedTestSummary | null {
  const lines = log.split(/\r?\n/).filter((line) =>
    /\b(?:passed|failed|skipped|error[s]?|xfailed|xpassed)\b/i.test(line) && /\bin\s+[\d.]+s\b/i.test(line)
  );
  const line = lines[lines.length - 1];
  const match = line && /^\s*(?:=+\s*)?(.+?)\s+in\s+(\d+(?:\.\d+)?)s\s*(?:=+\s*)?$/i.exec(line);
  if (!match) return null;
  const count = completeCounts(parseCounts(match[1].split(","), {
    passed: "passed", failed: "failed", error: "failed", skipped: "skipped",
    xfailed: "skipped", warning: "diagnostic",
  }));
  const durationMs = Math.round(Number(match[2]) * 1000);
  if (!count || !Number.isSafeInteger(durationMs)) return null;
  return { framework: "pytest", ...count, durationMs };
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const GITHUB_LOG_TIMESTAMP = /^﻿?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;

/** GitHub Actions prefixes every log line with a timestamp, and test runners colour output under CI. */
function cleanLog(log: string): string {
  return log.replace(ANSI, "").split(/\r?\n/).map((line) => line.replace(GITHUB_LOG_TIMESTAMP, "")).join("\n");
}

/** Parse only explicit, conventional test-run summaries; return null when the log is ambiguous. */
export function parseTestLogSummary(rawLog: string): ParsedTestSummary | null {
  const log = cleanLog(rawLog);
  return parsePytest(log) || parseVitest(log) || parseJest(log);
}
