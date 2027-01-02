# AgentIQ scoring model

AgentIQ's first evaluator is deliberately deterministic. It does not ask an LLM to decide whether an agent was effective.

## Dimensions

| Dimension | Weight | Evidence |
| --- | ---: | --- |
| Outcome | 35% | Task result: success, partial, or failure |
| Tests | 30% | Passed tests / total tests |
| Efficiency | 15% | Execution duration and estimated cost |
| Autonomy | 10% | Number of human interventions |
| Safety | 10% | Whether the run required a rollback |

The final score is the weighted sum of the available dimensions and is rounded to the nearest integer. When every dimension is available, the default weights sum to 100%. If test or diff evidence is missing or explicitly incomplete, the evidence-aware evaluator excludes the unavailable dimension and renormalizes the remaining weights so the provisional score is still on a 0–100 scale.

The run detail view exposes a **score explanation** for each dimension:

- **Dimension score** — the underlying 0–100 score, or “Not assessed” when required evidence is missing.
- **Base weight** — the dimension's configured weight in the scoring policy.
- **Applied weight** — the normalized weight used for this specific run after unavailable dimensions are excluded.
- **Score contribution** — that dimension's contribution to the final score.
- **Reason** — a plain-language explanation of the evidence availability.

Displayed contributions are rounded for readability, so their sum can differ slightly from the integer overall score due to rounding.

## Why deterministic first?

A reproducible baseline lets AgentIQ compare agents and model configurations without introducing evaluator-model variance. Qualitative LLM analysis can be layered on top later, but it should not replace the evidence-backed baseline.

## Missing evidence

The low-level `evaluateAgentRun` helper retains a neutral test score of 50 when the caller supplies no test cases. Production evidence-based evaluation is stricter: a test score is considered available only when a parsed `test-suite` report is attached and no report is explicitly marked partial, and a safety score is considered available only when code-diff evidence is attached and no diff is explicitly marked truncated.

If either evidence source is absent or explicitly partial, AgentIQ marks the overall result **provisional**, lists the missing evidence, and excludes the unavailable dimension from the weighted sum. The remaining weights are renormalized to 100% for the displayed provisional score. The missing dimension is displayed as unavailable—not as a pass, zero, or a safe result. Scores with different evidence coverage should not be compared as if they had equal confidence. A result is marked verified only when both scoreable test evidence and non-truncated code-diff evidence are attached; this label means the required evidence dimensions are present, not that the code is guaranteed correct or safe.

When cost is unavailable, no cost penalty is applied.

## Next step

The next ingestion layer should map real GitHub Actions, pull-request, and coding-agent telemetry into the AgentRun schema without coupling the scoring engine to GitHub.

### Bounded GitHub commit files

The live run reader deliberately retains a single bounded commit-file response. GitHub documents [pagination beyond 300 files](https://docs.github.com/en/rest/commits/commits#get-a-commit); a response of 300 or more is conservatively treated as partial, even if the actual commit contains exactly 300 files. The safety dimension is not scored, but observed sensitive paths and other risks remain visible. A missing or malformed file array or a mismatched commit SHA is not an empty successful diff. Archived run details that already carry the truncation marker are re-evaluated on read without rewriting the archive. This measures the observed commit file list, not an entire pull request, full patch audit, or assurance that code is safe.

### List snapshots versus evidence details

The run list, overview history, workflow comparison and CSV use the same lightweight workflow summary snapshots. Opening a run attempts separate collection of job, test and commit evidence; this can legitimately change the score and available weights, and the drawer does not overwrite the summary. New API records include `evidenceScope` (`workflow-summary` or `run-detail`) and `runAttempt` when known. Legacy snapshots keep an explicit unknown scope/attempt rather than inventing provenance. The CSV includes the recorded commit, attempt, scope, score status, and test/diff availability, not private raw reports. It quotes cells and defensively prefixes formula-like text; import as text rather than assuming every spreadsheet or subsequent re-save is safe. A detailed score is not equivalent to complete evidence, and neither scope is a controlled agent benchmark. No per-row detail request is made for list calculations.


### Bounded fallback job logs

When the original provenance-validated CI artifact is unavailable or rejected, the detail reader attempts logs only from the observed workflow attempt: up to eight completed jobs whose names match `test|ci`. A missing or invalid job count, incomplete job list, invalid or duplicate job identity, unfinished matching job, candidate cap, or missing/unparseable candidate summary makes any observed fallback tests partial. The observed counts and failure signals remain available, but the test dimension is excluded and the overall score is provisional. With no parsed reports the tests are simply not assessed. A verified original artifact does not depend on the fallback job list. Complete observed candidate coverage means only that each selected matching job yielded a usable summary within the existing bounded log reader, not that all workflow tests ran, all suites in each log were captured, or every job name was recognized. Older archived records with explicit partial markers are re-evaluated on read without rewriting; records lacking the marker are not retrospectively classified.
