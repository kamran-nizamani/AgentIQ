export type TestReportFormat = "junit-xml" | "jest-json" | "vitest-json" | "pytest-json";

export interface ParsedTestReport {
  format: TestReportFormat;
  framework: "junit" | "jest" | "vitest" | "pytest";
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number | null;
  warnings: string[];
}

const MAX_REPORT_BYTES = 5 * 1024 * 1024;

function asCount(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/** Omitted counters may be zero; malformed supplied counters are not evidence. */
function optionalCount(value: unknown, field: string): number {
  if (value === undefined) return 0;
  const count = asCount(value);
  if (count === null) throw new Error(`Invalid test report count: ${field}.`);
  return count;
}

function secondsToMs(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
}

function normalizeCounts(total: number, passed: number, failed: number, skipped: number, warnings: string[]): {
  total: number; passed: number; failed: number; skipped: number;
} {
  if (![total, passed, failed, skipped].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Test report contains invalid or negative test counts.");
  }
  if (passed + failed + skipped > total) {
    throw new Error("Test report counts are inconsistent: passed + failed + skipped exceeds total.");
  }
  if (passed + failed + skipped < total) warnings.push("Some tests have an unclassified status.");
  return { total, passed, failed, skipped };
}

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  const body = tag.replace(/^<[^\s/>]+|\/?\s*>$/g, "");
  const pattern = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of body.matchAll(pattern)) result[match[1]] = match[2] ?? match[3] ?? "";
  return result;
}

/** Suite-only counters must come from unambiguous, quoted attributes. */
function suiteAttributes(tag: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  const body = tag.replace(/^<testsuite|\/?\s*>$/gi, "");
  const pattern = /\s+([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  let cursor = 0;
  while (cursor < body.length) {
    pattern.lastIndex = cursor;
    const match = pattern.exec(body);
    if (!match) {
      if (body.slice(cursor).trim() === "") break;
      throw new Error("Malformed JUnit suite attribute.");
    }
    const key = match[1]!;
    if (Object.hasOwn(result, key)) throw new Error("Duplicate JUnit suite attribute.");
    result[key] = match[2] ?? match[3] ?? "";
    cursor = pattern.lastIndex;
  }
  return result;
}

function suiteCount(attrs: Record<string, string>, key: string, required = false): number {
  const value = attrs[key];
  if (value === undefined && !required) return 0;
  if (value === undefined || !/^\d+$/.test(value.trim()) || asCount(value) === null) {
    throw new Error(`Invalid JUnit suite count: ${key}.`);
  }
  return Number(value);
}

/** Remove CDATA sections and comments so log text inside them is never mistaken for markup. Linear time. */
function stripNonMarkup(xml: string): string {
  const out: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const cdata = xml.indexOf("<![CDATA[", cursor);
    const comment = xml.indexOf("<!--", cursor);
    const starts = [cdata, comment].filter((index) => index >= 0);
    if (!starts.length) { out.push(xml.slice(cursor)); break; }
    const start = Math.min(...starts);
    out.push(xml.slice(cursor, start));
    const closer = start === cdata ? "]]>" : "-->";
    const end = xml.indexOf(closer, start);
    if (end < 0) break; // unterminated section: drop the remainder
    cursor = end + closer.length;
  }
  return out.join("");
}

/** Split out <testcase> elements with a single linear pass (no backtracking on malformed input). */
function extractTestcases(xml: string): string[] {
  const cases: string[] = [];
  const token = /<testcase\b[^<>]*>|<\/testcase\s*>/gi;
  let openStart = -1;
  for (let match = token.exec(xml); match; match = token.exec(xml)) {
    const text = match[0];
    const isClose = text.startsWith("</");
    if (isClose) {
      if (openStart >= 0) { cases.push(xml.slice(openStart, match.index + text.length)); openStart = -1; }
      continue;
    }
    if (openStart >= 0) cases.push(xml.slice(openStart, match.index)); // previous case was never closed
    if (text.endsWith("/>")) { cases.push(text); openStart = -1; }
    else openStart = match.index;
  }
  if (openStart >= 0) cases.push(xml.slice(openStart));
  return cases;
}

function parseJUnit(rawXml: string): ParsedTestReport {
  if (!/<(?:testsuite|testsuites)\b/i.test(rawXml)) throw new Error("Input does not look like JUnit XML.");
  const xml = stripNonMarkup(rawXml);
  const warnings: string[] = [];
  const cases = extractTestcases(xml).map((text) => [text]);
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let durationMs = 0;
  let hasDuration = false;

  for (const item of cases) {
    const testcase = item[0];
    const opening = testcase.match(/^<testcase\b[^>]*>/i)?.[0] ?? testcase;
    const attrs = attributes(opening);
    if (/<(?:failure|error)\b/i.test(testcase)) failed += 1;
    else if (/<(?:skipped|disabled)\b/i.test(testcase)) skipped += 1;
    else passed += 1;
    const duration = secondsToMs(attrs.time);
    if (duration !== null) { durationMs += duration; hasDuration = true; }
  }

  if (cases.length > 0) {
    return {
      format: "junit-xml", framework: "junit",
      ...normalizeCounts(cases.length, passed, failed, skipped, warnings),
      durationMs: hasDuration ? durationMs : null, warnings,
    };
  }

  // Some CI reports emit only suite-level counters. Validate each summary
  // before aggregation so another suite cannot mask contradictory counts.
  const suites = [...xml.matchAll(/<testsuite(?=[\s/>])(?:[^<>"']|"[^"<]*"|'[^'<]*')*>/gi)]
    .map((item) => suiteAttributes(item[0]));
  if (!suites.length) throw new Error("JUnit XML contains no test cases or suite summaries.");
  let total = 0;
  let suitePassed = 0;
  let suiteFailures = 0;
  let suiteSkipped = 0;
  for (const suite of suites) {
    const count = suiteCount(suite, "tests", true);
    const failures = suiteCount(suite, "failures") + suiteCount(suite, "errors");
    const skip = suiteCount(suite, "skipped");
    const pass = suite.passed === undefined ? count - failures - skip : suiteCount(suite, "passed");
    normalizeCounts(count, pass, failures, skip, []);
    total += count;
    suitePassed += pass;
    suiteFailures += failures;
    suiteSkipped += skip;
  }
  const suiteDuration = suites.reduce((value, suite) => value + (secondsToMs(suite.time) ?? 0), 0);
  const hasSuiteDuration = suites.some((suite) => secondsToMs(suite.time) !== null);
  return {
    format: "junit-xml", framework: "junit",
    ...normalizeCounts(total, suitePassed, suiteFailures, suiteSkipped, warnings),
    durationMs: hasSuiteDuration ? suiteDuration : null, warnings,
  };
}

function parseJson(content: string): unknown {
  let parsed: unknown;
  try { parsed = JSON.parse(content) as unknown; }
  catch { throw new Error("Test report is not valid JSON."); }

  // JSON.parse silently keeps the last duplicate member. Scan the already
  // validated JSON text before accepting counts; escaped names compare by
  // their decoded value. Strings are skipped as units, so punctuation inside
  // test names cannot create or close an object scope.
  const objects: Set<string>[] = [];
  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (char === "{") {
      objects.push(new Set());
    } else if (char === "}") {
      objects.pop();
    } else if (char === '"') {
      const start = i;
      for (i++; i < content.length; i++) {
        if (content[i] === "\\") i++;
        else if (content[i] === '"') break;
      }
      let next = i + 1;
      while (next < content.length && /[ \t\r\n]/.test(content[next]!)) next++;
      if (content[next] !== ":") continue;
      const key = JSON.parse(content.slice(start, i + 1)) as string;
      const members = objects[objects.length - 1]!;
      if (members.has(key)) throw new Error("Test report has a duplicate JSON member.");
      members.add(key);
    }
  }
  return parsed;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseJestJson(content: string, framework: "jest" | "vitest"): ParsedTestReport {
  const root = record(parseJson(content));
  if (!root) throw new Error("Test report JSON must be an object.");
  const total = asCount(root.numTotalTests);
  const passed = asCount(root.numPassedTests);
  const failed = asCount(root.numFailedTests);
  const skipped = optionalCount(root.numPendingTests, "numPendingTests") + optionalCount(root.numTodoTests, "numTodoTests");
  if (total === null || passed === null || failed === null) {
    throw new Error("Jest/Vitest JSON requires numTotalTests, numPassedTests, and numFailedTests.");
  }
  const warnings: string[] = [];
  const counts = normalizeCounts(total, passed, failed, skipped, warnings);
  const start = asCount(root.startTime);
  const end = asCount(root.endTime);
  const durationMs = start !== null && end !== null && end >= start ? end - start : null;
  return {
    format: framework === "jest" ? "jest-json" : "vitest-json",
    framework, ...counts, durationMs, warnings,
  };
}

function parsePytestJson(content: string): ParsedTestReport {
  const root = record(parseJson(content));
  const summary = record(root?.summary);
  if (!root || !summary) throw new Error("Pytest JSON requires a summary object (pytest-json-report format).");
  const total = asCount(summary.total);
  const failed = optionalCount(summary.failed, "failed") + optionalCount(summary.error, "error");
  const skipped = optionalCount(summary.skipped, "skipped") + optionalCount(summary.xfailed, "xfailed");
  const passed = asCount(summary.passed);
  if (total === null || passed === null) throw new Error("Pytest summary requires valid total and passed counts.");
  const warnings: string[] = [];
  return {
    format: "pytest-json", framework: "pytest",
    ...normalizeCounts(total, passed, failed, skipped, warnings),
    durationMs: secondsToMs(root.duration), warnings,
  };
}

/**
 * Parse bounded JUnit XML, Jest/Vitest JSON, or pytest-json-report output.
 * The parser extracts aggregate facts only; it never executes report contents.
 */
export function parseTestReport(content: string, format?: TestReportFormat): ParsedTestReport {
  if (typeof content !== "string" || content.length === 0) throw new Error("Test report content is required.");
  if (content.length > MAX_REPORT_BYTES) throw new Error("Test report exceeds the 5 MiB size limit.");
  const selected = format ?? (content.trimStart().startsWith("<") ? "junit-xml" : "jest-json");
  switch (selected) {
    case "junit-xml": return parseJUnit(content);
    case "jest-json": return parseJestJson(content, "jest");
    case "vitest-json": return parseJestJson(content, "vitest");
    case "pytest-json": return parsePytestJson(content);
    default: {
      const exhaustive: never = selected;
      throw new Error("Unsupported test report format: " + exhaustive);
    }
  }
}
