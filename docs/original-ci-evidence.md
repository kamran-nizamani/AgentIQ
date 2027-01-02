# Original CI evidence

The main-branch CI push runs Vitest once and publishes the actual JSON report together
with an AgentIQ evidence bundle. Artifact names include the GitHub run attempt
(`agentiq-evidence-attempt-2`, for example); GitHub reuses the run ID on reruns.
Failed tests retain their failing exit status, while the subsequent evidence steps
can publish their report. If CI stops before producing a report, no artifact is published.

The server reads artifacts directly from the requested run, requires the exact observed
attempt, checks the repository, run ID, attempt and commit in both evidence records,
and compares the counts with the raw report. It never runs downloaded code or accepts
older collector reruns as original CI evidence. Historical runs without the new artifact
and pull-request runs may use job-log summaries instead; their artifact status remains
unavailable. Job and fallback log lookup is pinned to the attempt read from run
metadata using GitHub's [attempt-specific jobs endpoint](https://docs.github.com/en/rest/actions/workflow-jobs?apiVersion=2022-11-28#list-jobs-for-a-workflow-run-attempt).
An unknown attempt or unavailable endpoint does not fall back to the moving
latest-attempt listing. Explicitly mismatched job identities are excluded.
The returned test count and score both use the collected evidence from the
same snapshot. Fallback log summaries are not equivalent to a verified artifact.
Rejected artifacts expose validation errors, not accepted test counts; the run
view also hides rejected or unavailable artifact counts from historical records.
Any accepted fallback test evidence remains separate.

The named evidence and raw report ZIP members must each be unambiguous.
The reader checks the entire declared central directory before accepting a
match, rejects duplicate requested names, inconsistent local names or
compression methods, member data extending into the directory, and invalid
UTF-8. It supports bounded stored/deflated members and does not extract files
to disk. Such archive errors leave original-artifact evidence unavailable;
this check is not a full ZIP validator or proof of report authenticity.
An artifact is evidence of a particular CI attempt, not proof of agent identity.
