import { describe, expect, it } from "vitest";
import { evidenceScopeLabel, evidenceScopeValue, recordedRunAttempt } from "./run-evidence-scope";

describe("run evidence scope", () => {
  it("labels the recorded scope rather than assuming a detail score is complete", () => {
    expect(evidenceScopeLabel("workflow-summary")).toBe("Workflow summary");
    expect(evidenceScopeLabel("run-detail")).toBe("Evidence detail");
    expect(evidenceScopeValue("run-detail")).toBe("run-detail");
  });
  it.each([undefined, null, "verified", "", "legacy"])("keeps unknown historical scope explicit (%s)", scope => {
    expect(evidenceScopeLabel(scope)).toBe("Scope not recorded");
    expect(evidenceScopeValue(scope)).toBe("unknown");
  });
  it.each([undefined, null, 0, -1, 1.5, "2", Infinity])("keeps invalid attempt unknown (%s)", attempt => {
    expect(recordedRunAttempt(attempt)).toBeNull();
  });
  it("preserves a recorded attempt", () => {
    expect(recordedRunAttempt(2)).toBe(2);
  });
});
