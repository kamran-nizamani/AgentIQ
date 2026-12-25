export type ArtifactTestSummary = { framework: string; total: number; passed: number; failed: number; skipped: number };
type ArtifactEvidence = {
  status: "verified" | "unavailable" | "rejected";
  testSummary?: ArtifactTestSummary;
};

/** Treat cached rejected/unavailable counts as untrusted, even if present. */
export function describeArtifactTests(artifact?: ArtifactEvidence): { title: string; description: string } | null {
  if (artifact?.status === "rejected") return {
    title: "Artifact counts not accepted",
    description: "Rejected artifact counts are excluded from scoring; separate accepted job-log evidence may still be available.",
  };
  if (artifact?.status !== "verified" || !artifact.testSummary) return null;
  const { framework, passed, total, failed, skipped } = artifact.testSummary;
  return {
    title: `${framework} · ${passed}/${total} passed`,
    description: `${failed} failed · ${skipped} skipped · verified artifact counts`,
  };
}
