import { describe, expect, it } from "vitest";
import { describeArtifactTests } from "./artifact-test-summary";

describe("artifact test evidence display", () => {
  const claim = { framework: "vitest", total: 999, passed: 999, failed: 0, skipped: 0 };

  it("does not present historical rejected counts as passes", () => {
    const description = describeArtifactTests({ status: "rejected", testSummary: claim });
    expect(description?.title).toBe("Artifact counts not accepted");
    expect(description?.description).toContain("excluded from scoring");
    expect(JSON.stringify(description)).not.toContain("999");
  });

  it("does not present unavailable or missing counts as evidence", () => {
    expect(describeArtifactTests({ status: "unavailable", testSummary: claim })).toBeNull();
    expect(describeArtifactTests({ status: "verified" })).toBeNull();
    expect(describeArtifactTests()).toBeNull();
  });

  it("displays accepted counts only for verified artifacts", () => {
    expect(describeArtifactTests({ status: "verified", testSummary: {
      framework: "vitest", total: 3, passed: 2, failed: 1, skipped: 0,
    }})).toEqual({
      title: "vitest · 2/3 passed",
      description: "1 failed · 0 skipped · verified artifact counts",
    });
  });
});
