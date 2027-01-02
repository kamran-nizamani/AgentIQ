import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import Intelligence from "./Intelligence";
import RepositoryRuns from "./RepositoryRuns";
import EvidenceBar from "./EvidenceBar";
import { bandOf, type DimensionScores } from "./evidence-bar";
import { describeArtifactTests, type ArtifactTestSummary } from "./artifact-test-summary";
import { evidenceScopeLabel, recordedRunAttempt, type RunScopeFields } from "./run-evidence-scope";
import { exportRunCsv } from "./run-csv";

type IconName = "grid" | "activity" | "git" | "bar" | "shield" | "settings" | "search" | "bell" | "plus" | "arrow" | "check" | "clock" | "alert" | "trend" | "chevron" | "spark" | "menu" | "refresh" | "close" | "external";
const iconPaths: Record<IconName, string> = {
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  activity: "M3 12h4l2-7 4 14 2-7h6",
  git: "M7 7v10m0-10a3 3 0 1 0-6 0 3 3 0 0 0 6 0Zm10 10V7m0 10a3 3 0 1 0 6 0 3 3 0 0 0-6 0ZM7 7h10",
  bar: "M5 20V10m7 10V4m7 16v-7",
  shield: "M12 3 20 6v6c0 5-3.4 8.2-8 9-4.6-.8-8-4-8-9V6l8-3Z",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-5v2m0 14v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M3 12h2m14 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  search: "m21 21-4.3-4.3M10.8 18a7.2 7.2 0 1 1 0-14.4 7.2 7.2 0 0 1 0 14.4Z",
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4",
  plus: "M12 5v14M5 12h14",
  arrow: "M5 12h13m-5-5 5 5-5 5",
  check: "m5 12 4 4L19 6",
  clock: "M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  alert: "M12 9v4m0 4h.01M10.3 4.3 2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z",
  trend: "m4 16 5-5 4 3 7-8M15 6h5v5",
  chevron: "m8 10 4 4 4-4",
  spark: "M12 3l1.5 5.5L19 10l-5.5 1.5L12 17l-1.5-5.5L5 10l5.5-1.5L12 3Z",
  menu: "M4 7h16M4 12h16M4 17h16",
  refresh: "M20 7v5h-5M4 17v-5h5m-3.2-3A7 7 0 0 1 18.5 7L20 12M4 12l1.5 5A7 7 0 0 0 18.2 15",
  close: "M18 6 6 18M6 6l12 12",
  external: "M14 3h7v7m0-7L10 14M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6",
};
function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name]} /></svg>;
}

const navigation = [
  { label: "Overview", icon: "grid" as const },
  { label: "Runs", icon: "activity" as const },
  { label: "Repositories", icon: "git" as const },
  { label: "Intelligence", icon: "spark" as const },
  { label: "Benchmarks", icon: "bar" as const },
  { label: "Audit & Safety", icon: "shield" as const },
  { label: "Settings", icon: "settings" as const },
];

type Breakdown = { outcome: number; tests: number; efficiency: number; autonomy: number; safety: number };
type ScoreDimensionExplanation = { key: "outcome" | "tests" | "efficiency" | "autonomy" | "safety"; label: string; score: number | null; baseWeight: number; appliedWeight: number; contribution: number; available: boolean; reason: string };
type RunRow = RunScopeFields & {
  runId: string;
  repository: string;
  score: number;
  grade: string;
  outcome: "success" | "partial" | "failure";
  storedAt: string;
  evidenceCount: number;
  riskCount: number;
  agent: string;
  task: string;
  durationMs: number;
  url: string;
  branch: string;
  commitSha: string;
  workflow: string;
  event: string;
  status: string;
  conclusion: string | null;
  runNumber: number;
  tests: { total: number; passed: number; failed: number };
  changes: { filesChanged: number; linesAdded: number; linesDeleted: number };
  breakdown: Breakdown;
  recommendations: string[];
  evidenceKinds: string[];
  testEvidenceAvailable: boolean;
  testAssessment?: "not-assessed" | "partial" | "assessed";
  diffEvidenceAvailable: boolean;
  riskAssessment: "not-assessed" | "partial" | "assessed";
  scoreStatus: "verified" | "provisional";
  evidenceCoverage: { tests: boolean; safety: boolean; availableWeight: number; provisional: boolean; missing: string[] };
  artifactEvidence?: { status: "verified" | "unavailable" | "rejected"; errors: string[]; collectorRunId: string | null; repository: string | null; workflowRunId: string | null; commitSha: string | null; testSummary?: ArtifactTestSummary };
};
type ApiMeta = { source: string; repository: string; authenticated: boolean; generatedAt: string; note: string; storage?: "supabase" | "github-live" | "unavailable" };
type RunsResponse = { data: RunRow[]; pagination: { total: number; limit: number; offset: number; hasMore: boolean }; meta: ApiMeta };
type EvidenceItem = { id: string; kind: string; timestamp: string; provenance: { source: string; sourceId: string; collectedAt: string }; data: Record<string, unknown> };
type RunDetail = RunRow & { evidence: { schemaVersion: string; evidence: EvidenceItem[] }; evaluation: { evaluation: { score: number; grade: string; breakdown: Breakdown; recommendations: string[] }; policy: { id: string }; scoreStatus: "verified" | "provisional"; evidenceCoverage: { tests: boolean; safety: boolean; availableWeight: number; provisional: boolean; missing: string[] }; scoreExplanation?: ScoreDimensionExplanation[]; riskSignals: Array<{ type?: string; category?: string; severity?: string; message?: string }> }; jobs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null; html_url?: string }> };
type RepositoryInspection = {
  repository: { name: string; fullName: string; url: string; description: string | null; visibility: string; fork: boolean; archived: boolean; defaultBranch: string; primaryLanguage: string | null; stars: number; watchers: number; forks: number; openIssues: number; sizeKb: number; createdAt: string; updatedAt: string; pushedAt: string | null; license: string; topics: string[]; owner: { login: string; avatarUrl: string; url: string } };
  languages: Array<{ name: string; bytes: number }>;
  readme: { name: string; url: string; text: string };
  rootFiles: Array<{ name: string; type: string; path: string; url: string }>;
  branches: Array<{ name: string; protected: boolean; sha: string }>;
  commits: Array<{ sha: string; shortSha: string; url: string; message: string; author: string; date: string | null }>;
  issues: Array<{ number: number; title: string; url: string; state: string; createdAt: string; author: string }>;
  pullRequests: Array<{ number: number; title: string; url: string; state: string; draft: boolean; updatedAt: string; author: string }>;
  actions: { totalRuns: number; runs: Array<{ id: number; name: string; url: string; status: string; conclusion: string | null; createdAt: string; branch: string }> };
  meta: { generatedAt: string; authenticated: boolean; limitations: string };
};


function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round((ms || 0) / 1000));
  return Math.floor(total / 60) + "m " + String(total % 60).padStart(2, "0") + "s";
}
function formatAgo(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "time unavailable";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  return Math.floor(minutes / 1440) + "d ago";
}
function average(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function displayScore(value: number | null): string { return value === null ? "—" : value.toFixed(1); }
function outcomeLabel(outcome: RunRow["outcome"]): string {
  return outcome === "success" ? "Success" : outcome === "partial" ? "Partial" : "Failed";
}
function runScores(run: Pick<RunRow, "breakdown" | "testEvidenceAvailable" | "diffEvidenceAvailable">): DimensionScores {
  return {
    outcome: run.breakdown.outcome,
    tests: run.testEvidenceAvailable ? run.breakdown.tests : null,
    efficiency: run.breakdown.efficiency,
    autonomy: run.breakdown.autonomy,
    safety: run.diffEvidenceAvailable ? run.breakdown.safety : null,
  };
}
function Sparkline({ values }: { values: number[] }) {
  const data = values.length ? values : [0];
  const min = Math.min(...data);
  const max = Math.max(...data);
  const points = data.map((value, index) => {
    const x = data.length === 1 ? 50 : (index / (data.length - 1)) * 100;
    const y = 30 - ((value - min) / Math.max(max - min, 1)) * 24;
    return x + "," + y;
  }).join(" ");
  return <svg className="sparkline" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true"><polyline points={points} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
function Metric({ title, value, suffix = "", note, values, warning = false }: { title: string; value: string; suffix?: string; note: string; icon?: IconName; values: number[]; warning?: boolean }) {
  return <div className={"metric-card" + (warning ? " is-warning" : "")}><span className="metric-title">{title}</span><div className="metric-value">{value}<small>{suffix}</small></div><div className="metric-bottom"><span>{note}</span><Sparkline values={values} /></div></div>;
}
function Breakdown({ label, score, weight }: { label: string; score: number | null; weight: string }) {
  return <div className={"breakdown-row" + (score === null ? " is-missing" : "")}><span>{label}<small>{weight} weight</small></span><div className="progress"><i className={score === null ? undefined : "band-" + bandOf(score)} style={{ width: (score ?? 0) + "%" }} /></div><strong>{score === null ? "not assessed" : Math.round(score)}</strong></div>;
}
function Status({ status }: { status: string }) {
  const cls = status === "Success" ? "success" : status === "Partial" || status === "In progress" ? "partial" : "failed";
  return <span className={"status " + cls}><i />{status}</span>;
}
function PanelHeading({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) {
  return <div className="panel-head"><div><h2>{title}</h2><p>{subtitle}</p></div>{action}</div>;
}
function EmptyState({ title, description }: { title: string; description: string }) {
  return <div className="empty"><strong>{title}</strong><p>{description}</p></div>;
}
function RunsTable({ runs, loading, error, onSelect, compact = false }: { runs: RunRow[]; loading: boolean; error: string; onSelect: (id: string) => void; compact?: boolean }) {
  const shown = compact ? runs.slice(0, 8) : runs;
  return <div className="table-wrap"><table><thead><tr><th>Workflow run</th><th>Repository</th><th>Workflow</th><th>List score</th><th>Outcome</th><th>Duration</th><th></th></tr></thead><tbody>{shown.map((run) => <tr key={run.runId}><td><span className="run-id">#{run.runNumber} · {run.runId}</span><small>{formatAgo(run.storedAt)} · Attempt {recordedRunAttempt(run.runAttempt) ?? "unknown"}</small></td><td><span className="repo-cell"><span className="repo-icon"><Icon name="git" size={14} /></span>{run.repository}</span></td><td><span className="task-cell">{run.workflow}</span></td><td><span className="score-cell"><strong className={run.score >= 85 ? "score-good" : run.score >= 70 ? "score-mid" : "score-bad"}>{run.score}</strong><EvidenceBar scores={runScores(run)} /></span><small>{evidenceScopeLabel(run.evidenceScope)} · Grade {run.grade}{(run.scoreStatus === "provisional" || !run.testEvidenceAvailable || !run.diffEvidenceAvailable) ? " · Provisional" : ""}</small></td><td><Status status={outcomeLabel(run.outcome)} /></td><td><span className="duration"><Icon name="clock" size={14} />{formatDuration(run.durationMs)}</span></td><td><button className="row-arrow" aria-label={"Open run " + run.runId} onClick={() => onSelect(run.runId)}><Icon name="arrow" size={15} /></button></td></tr>)}</tbody></table>{loading && <EmptyState title="Loading live workflow runs…" description="Fetching the latest evidence from GitHub Actions." />}{!loading && error && <EmptyState title="Live data could not be loaded" description={error} />}{!loading && !error && shown.length === 0 && <EmptyState title="No workflow runs found" description="This repository has no visible Actions runs for the configured query." />}</div>;
}

function App() {
  const [active, setActive] = useState("Overview");
  const [query, setQuery] = useState("");
  const [range, setRange] = useState("30d");
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [totalRuns, setTotalRuns] = useState(0);
  const [meta, setMeta] = useState<ApiMeta | null>(null);
  const [health, setHealth] = useState<{ status: string; repository: string; authenticatedGitHub: boolean; storage: string; durableStorageConfigured?: boolean } | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [runsError, setRunsError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<RunDetail | null>(null);
  const artifactTests = describeArtifactTests(selectedRun?.artifactEvidence);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [activeCommandIndex, setActiveCommandIndex] = useState(0);
  const [repositoryInput, setRepositoryInput] = useState("");
  const [repositoryInspecting, setRepositoryInspecting] = useState(false);
  const [repositoryInspectError, setRepositoryInspectError] = useState("");
  const [inspectedRepository, setInspectedRepository] = useState<RepositoryInspection | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoadingRuns(true);
      setRunsError("");
      try {
        const response = await fetch("/api/runs?limit=100&offset=0", { signal: controller.signal, cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body?.error?.message || "GitHub Actions request failed (" + response.status + ").");
        const payload = body as RunsResponse;
        setRuns(payload.data);
        setTotalRuns(payload.pagination.total);
        setMeta(payload.meta);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setRunsError(error instanceof Error ? error.message : "Unable to load live workflow history.");
      } finally {
        if (!controller.signal.aborted) setLoadingRuns(false);
      }
    }
    async function loadHealth() {
      try {
        const response = await fetch("/api/health", { signal: controller.signal, cache: "no-store" });
        const body = await response.json();
        if (response.ok) setHealth(body.data);
      } catch { /* The run endpoint displays the actionable error state. */ }
    }
    void load();
    void loadHealth();
    return () => controller.abort();
  }, [refreshKey]);

  useEffect(() => {
    if (!selectedRunId) {
      setSelectedRun(null);
      setDetailError("");
      return;
    }
    const runId = selectedRunId;
    const controller = new AbortController();
    async function loadDetail() {
      setDetailLoading(true);
      setDetailError("");
      try {
        const response = await fetch("/api/runs/" + encodeURIComponent(runId), { signal: controller.signal, cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body?.error?.message || "Unable to load run details.");
        setSelectedRun(body.data as RunDetail);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setDetailError(error instanceof Error ? error.message : "Unable to load run details.");
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    }
    void loadDetail();
    return () => controller.abort();
  }, [selectedRunId]);

  const visibleRuns = useMemo(() => {
    const cutoff = Date.now() - (range === "7d" ? 7 : range === "90d" ? 90 : 30) * 24 * 60 * 60 * 1000;
    return runs.filter((run) => {
      const matchesQuery = [run.repository, run.agent, run.task, run.workflow, run.status, run.outcome, run.branch, run.runId].join(" ").toLowerCase().includes(query.toLowerCase());
      const timestamp = Date.parse(run.storedAt);
      return matchesQuery && (!Number.isFinite(timestamp) || timestamp >= cutoff);
    });
  }, [runs, query, range]);

  const averageScore = average(visibleRuns.map((run) => run.score));
  const successRate = visibleRuns.length ? (visibleRuns.filter((run) => run.outcome === "success").length / visibleRuns.length) * 100 : null;
  const scoreValues = visibleRuns.slice(0, 12).map((run) => run.score);
  const averageBreakdown = {
    outcome: average(visibleRuns.map((run) => run.breakdown.outcome)),
    tests: average(visibleRuns.filter((run) => run.testEvidenceAvailable).map((run) => run.breakdown.tests)),
    efficiency: average(visibleRuns.map((run) => run.breakdown.efficiency)),
    autonomy: average(visibleRuns.map((run) => run.breakdown.autonomy)),
    safety: average(visibleRuns.filter((run) => run.diffEvidenceAvailable).map((run) => run.breakdown.safety)),
  };
  const workflows = useMemo(() => {
    const groups = new Map<string, RunRow[]>();
    for (const run of visibleRuns) groups.set(run.workflow, [...(groups.get(run.workflow) || []), run]);
    return [...groups.entries()].map(([name, rows]) => ({
      name,
      count: rows.length,
      average: average(rows.map((run) => run.score)) || 0,
      successRate: rows.length ? (rows.filter((run) => run.outcome === "success").length / rows.length) * 100 : 0,
      failures: rows.filter((run) => run.outcome === "failure").length,
    })).sort((a, b) => b.count - a.count);
  }, [visibleRuns]);

  const navigate = (label: string) => { setActive(label); setSelectedRunId(null); setCommandOpen(false); setCommandQuery(""); };
  const refresh = () => setRefreshKey((value) => value + 1);
  const exportRuns = () => {
    const csv = exportRunCsv(visibleRuns);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "agentiq-runs-" + new Date().toISOString().slice(0, 10) + ".csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
      if (event.key === "Escape") { setCommandOpen(false); setSelectedRunId(null); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const commandItems = [
    ...navigation.map((item) => ({ label: "Go to " + item.label, detail: "Navigate workspace", action: () => navigate(item.label) })),
    { label: "Refresh live data", detail: "Fetch latest GitHub Actions runs", action: () => { refresh(); setCommandOpen(false); } },
    { label: "Export filtered runs", detail: "Download visible runs as CSV", action: () => { exportRuns(); setCommandOpen(false); } },
    { label: "Clear search", detail: "Reset the global search filter", action: () => { setQuery(""); setCommandOpen(false); } },
  ].filter((item) => (item.label + " " + item.detail).toLowerCase().includes(commandQuery.toLowerCase()));

  async function inspectRepository(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = repositoryInput.trim();
    if (!value) { setRepositoryInspectError("Paste a GitHub repository URL first."); return; }
    setRepositoryInspecting(true);
    setRepositoryInspectError("");
    setInspectedRepository(null);
    try {
      const response = await fetch("/api/repository?url=" + encodeURIComponent(value), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Repository inspection failed.");
      setInspectedRepository(body.data as RepositoryInspection);
    } catch (error) {
      setRepositoryInspectError(error instanceof Error ? error.message : "Could not inspect this repository.");
    } finally { setRepositoryInspecting(false); }
  }

  return <div className="app-shell">
    <header className="topnav">
      <div className="topnav-inner">
        <button className="brand" onClick={() => navigate("Overview")} aria-label="AgentIQ overview"><svg className="brand-mark" viewBox="0 0 28 18" aria-hidden="true"><rect x="0" y="3" width="9" height="12" rx="2" /><rect x="11" y="3" width="6" height="12" rx="2" className="gap" /><rect x="19" y="3" width="3" height="12" rx="1.5" /><rect x="24" y="3" width="4" height="12" rx="2" className="gap" /></svg><strong>AgentIQ</strong></button>
        <nav className="nav-list" aria-label="Primary">{navigation.map((item) => <button key={item.label} className={"nav-item" + (active === item.label ? " active" : "")} aria-current={active === item.label ? "page" : undefined} onClick={() => navigate(item.label)}>{item.label}{item.label === "Runs" && totalRuns > 0 && <em>{totalRuns}</em>}</button>)}</nav>
        <div className="top-actions"><label className="search-box"><Icon name="search" size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter runs" aria-label="Filter runs" /><kbd onClick={() => setCommandOpen(true)} title="Open command menu">⌘K</kbd></label><button className="icon-button" aria-label="Refresh live data" title="Refresh live data" onClick={refresh} disabled={loadingRuns}><Icon name="refresh" size={16} /></button></div>
      </div>
    </header>

    <main className="main">
      {commandOpen && <div className="command-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCommandOpen(false); }}>
        <section className="command-dialog" role="dialog" aria-modal="true" aria-label="Command menu">
          <div className="command-search"><Icon name="search" size={18} /><input autoFocus value={commandQuery} onChange={(event) => { setCommandQuery(event.target.value); setActiveCommandIndex(0); }} onKeyDown={(event) => { if (event.key === "ArrowDown" && commandItems.length > 0) { event.preventDefault(); setActiveCommandIndex((index) => (index + 1) % commandItems.length); } else if (event.key === "ArrowUp" && commandItems.length > 0) { event.preventDefault(); setActiveCommandIndex((index) => (index - 1 + commandItems.length) % commandItems.length); } else if (event.key === "Enter" && commandItems[activeCommandIndex]) { event.preventDefault(); commandItems[activeCommandIndex].action(); } }} placeholder="Type a command or navigate…" /><kbd>ESC</kbd></div>
          <p className="command-label">QUICK ACTIONS</p>
          <div className="command-items">{commandItems.map((item, index) => <button key={item.label} className={"command-item" + (index === activeCommandIndex ? " active" : "")} onMouseEnter={() => setActiveCommandIndex(index)} onClick={item.action}><span className="command-item-icon"><Icon name={item.label.startsWith("Go to") ? "grid" : item.label.startsWith("Refresh") ? "refresh" : item.label.startsWith("Export") ? "arrow" : "close"} size={16} /></span><span><strong>{item.label}</strong><small>{item.detail}</small></span><Icon name="arrow" size={15} /></button>)}
          {commandItems.length === 0 && <EmptyState title="No matching commands" description="Try a page name, refresh, export, or clear search." />}</div>
          <div className="command-footer"><span>Navigate your workspace faster</span><span><kbd>↵</kbd> Select <kbd>esc</kbd> Close</span></div>
        </section>
      </div>}
      <div className="content">
        <section className="hero">
          <div className="hero-id">
            <h1>{active === "Overview" ? (meta?.repository || "Connecting to GitHub…") : active}</h1>
            <p className="hero-status"><span className={"live-dot" + (runsError ? " is-error" : loadingRuns ? " is-sync" : "")} />{loadingRuns ? "Syncing GitHub Actions evidence" : runsError ? "Live source unavailable" : "Live from GitHub Actions" + (meta?.generatedAt ? " · updated " + formatAgo(meta.generatedAt) : "")}</p>
            {active !== "Overview" && <p className="hero-copy">List-based views use workflow summary snapshots, not separately collected detail scores.</p>}
          </div>
          {active === "Overview" && <div className="hero-score">
            <div className="hero-score-figure"><strong>{displayScore(averageScore)}</strong><span>{visibleRuns.length ? "average list score across " + visibleRuns.length + " runs" : "no runs in this range yet"}</span></div>
            <EvidenceBar size="lg" labels scores={averageBreakdown} />
            <p className="hero-score-note">{visibleRuns.length ? "List snapshots: tests assessed in " + visibleRuns.filter((run) => run.testEvidenceAvailable).length + " of " + visibleRuns.length + " runs, safety in " + visibleRuns.filter((run) => run.diffEvidenceAvailable).length + ". Hatched sections lack complete evidence and are left out of the score, not counted as passes." : "Scores appear once GitHub reports workflow runs."} <button className="text-button" onClick={() => navigate("Audit & Safety")}>See coverage</button></p>
          </div>}
        </section>

        {selectedRunId && <><div className="drawer-backdrop" onClick={() => setSelectedRunId(null)} /><section className="panel detail-panel" role="dialog" aria-modal="true" aria-label="Workflow run details">
          <PanelHeading title={selectedRun ? "Workflow run #" + selectedRun.runNumber : "Workflow run details"} subtitle={selectedRun ? selectedRun.workflow + " · " + selectedRun.repository : "Fetching run metadata, jobs, and step evidence"} action={<button className="more-button" aria-label="Close run details" onClick={() => setSelectedRunId(null)}><Icon name="close" size={16} /></button>} />
          {detailLoading && <EmptyState title="Loading run evidence…" description="Requesting the workflow and job details from GitHub." />}
          {!detailLoading && detailError && <EmptyState title="Run details unavailable" description={detailError} />}
          {!detailLoading && selectedRun && <div className="detail-body">
            <div className="detail-summary"><div className="detail-score"><strong>{selectedRun.score}</strong><span>/100</span></div><div><strong>{selectedRun.score}/100 · Grade {selectedRun.grade}{(selectedRun.scoreStatus === "provisional" || !selectedRun.testEvidenceAvailable || !selectedRun.diffEvidenceAvailable) ? " · Provisional" : " · Evidence verified"}</strong><span><Status status={outcomeLabel(selectedRun.outcome)} /> · {formatDuration(selectedRun.durationMs)}</span><p>{selectedRun.task}</p><a href={selectedRun.url} target="_blank" rel="noreferrer">Open run in GitHub <Icon name="external" size={13} /></a></div></div>
            <p className="evidence-note"><Icon name="alert" size={15} /> {evidenceScopeLabel(selectedRun.evidenceScope)} · Attempt {recordedRunAttempt(selectedRun.runAttempt) ?? "unknown"}. List score uses a separate snapshot; opening this run does not replace list, overview or CSV values. Detail evidence may be incomplete or from a different attempt.</p>
            <EvidenceBar size="lg" labels scores={runScores(selectedRun)} /><div className="detail-grid"><div><small>Branch</small><strong>{selectedRun.branch || "Unknown"}</strong></div><div><small>Commit</small><strong>{selectedRun.commitSha.slice(0, 12) || "Unknown"}</strong></div><div><small>Test evidence</small><strong>{selectedRun.testEvidenceAvailable ? selectedRun.tests.total + " tests" : selectedRun.testAssessment === "partial" ? selectedRun.tests.total + " observed tests · partial (" + selectedRun.tests.passed + " passed, " + selectedRun.tests.failed + " failed)" : "Missing · provisional"}</strong></div><div><small>Diff risk</small><strong>{selectedRun.diffEvidenceAvailable ? selectedRun.riskCount + " signals" : selectedRun.riskAssessment === "partial" ? selectedRun.riskCount + " observed signals · partial" : "Missing · provisional"}</strong></div></div>
            <h3 className="detail-section-title">Score breakdown</h3><div className="breakdown-list"><Breakdown label="Outcome" score={selectedRun.breakdown.outcome} weight="35%" /><Breakdown label="Tests" score={selectedRun.testEvidenceAvailable ? selectedRun.breakdown.tests : null} weight="30%" /><Breakdown label="Efficiency" score={selectedRun.breakdown.efficiency} weight="15%" /><Breakdown label="Autonomy" score={selectedRun.breakdown.autonomy} weight="10%" /><Breakdown label="Safety" score={selectedRun.diffEvidenceAvailable ? selectedRun.breakdown.safety : null} weight="10%" /></div>
            <h3 className="detail-section-title">How this score was calculated</h3>
            <p className="evidence-note">Available evidence is reweighted to 100%. Missing dimensions contribute nothing and are not interpreted as a pass, failure, or safety approval. Contributions below add up to the displayed score (rounding may cause a 1-point difference).</p>
            {selectedRun.evaluation.scoreExplanation ? <div className="score-explanation-list">
              {selectedRun.evaluation.scoreExplanation.map((dimension) => <div className={"score-explanation-row" + (!dimension.available ? " unavailable" : "")} key={dimension.key}>
                <div><strong>{dimension.label}</strong><small>{dimension.available ? dimension.score + "/100 score" : "Not assessed"} · base weight {dimension.baseWeight}%</small></div>
                <div><span>Applied weight</span><strong>{dimension.appliedWeight.toFixed(2)}%</strong></div>
                <div><span>Score contribution</span><strong>{dimension.available ? dimension.contribution.toFixed(2) : "—"}</strong></div>
                <p>{dimension.reason}</p>
              </div>)}
            </div> : <p className="evidence-note">Detailed score-contribution data is unavailable for this historical record.</p>}
            {!selectedRun.testEvidenceAvailable && <p className="evidence-note"><Icon name="alert" size={15} /> {selectedRun.testAssessment === "partial" ? "Fallback job-log coverage is incomplete. Observed tests remain visible." : "No accepted test evidence was found."} The test dimension is excluded from the weighted score and shown as unavailable; this is not a claim that tests passed.</p>}
            {!selectedRun.diffEvidenceAvailable && <p className="evidence-note"><Icon name="shield" size={15} /> {selectedRun.riskAssessment === "partial" ? "The commit file list is incomplete. Observed risk signals remain visible." : "Code-diff evidence is missing."} The safety dimension is excluded from the weighted score and shown as unavailable; zero detected signals must not be interpreted as safe.</p>}
            <h3 className="detail-section-title">CI artifact verification</h3>
            <div className="evidence-list">
              <div><span>Artifact status · {selectedRun.artifactEvidence?.status || "unavailable"}</span><small>{selectedRun.artifactEvidence?.repository || selectedRun.repository} · CI run {selectedRun.artifactEvidence?.workflowRunId || selectedRun.runId} · commit {(selectedRun.artifactEvidence?.commitSha || selectedRun.commitSha).slice(0, 12)}</small></div>
              {selectedRun.artifactEvidence?.collectorRunId && <div><span>Evidence collector run</span><small>GitHub Actions run #{selectedRun.artifactEvidence.collectorRunId}</small></div>}
              {artifactTests && <div><span>{artifactTests.title}</span><small>{artifactTests.description}</small></div>}
              {(selectedRun.artifactEvidence?.errors || ["No provenance-validated artifact details are available for this historical run."]).map((message, index) => <div key={message + index}><span>Validation / availability note</span><small>{message}</small></div>)}
            </div>
            <h3 className="detail-section-title">Evidence collected ({selectedRun.evidence.evidence.length})</h3><div className="evidence-list">{selectedRun.evidence.evidence.map((item) => <div key={item.id}><span>{item.kind}</span><small>{item.provenance.sourceId} · {formatAgo(item.timestamp)}</small></div>)}</div>
            {selectedRun.evaluation.riskSignals.length > 0 && <><h3 className="detail-section-title">Detected risk signals ({selectedRun.evaluation.riskSignals.length})</h3><div className="evidence-list">{selectedRun.evaluation.riskSignals.map((signal, index) => <div key={(signal.category || signal.type || "risk") + "-" + signal.message + "-" + index}><span>{(signal.severity || "medium").toUpperCase()} · {signal.category || signal.type || "risk"}</span><small>{signal.message || "Review the underlying evidence."}</small></div>)}</div></>}
            {selectedRun.evidence.evidence.filter((item) => item.kind === "diff").map((item) => {
              const changedFiles = Array.isArray(item.data.changedFiles) ? item.data.changedFiles as Array<{ path?: string; status?: string; additions?: number; deletions?: number }> : [];
              const dependencies = Array.isArray(item.data.dependencyFiles) ? item.data.dependencyFiles.filter((path): path is string => typeof path === "string") : [];
              const sensitive = Array.isArray(item.data.sensitiveFiles) ? item.data.sensitiveFiles as Array<{ path?: string; severity?: string }> : [];
              return <div key={item.id}><h3 className="detail-section-title">Commit diff evidence</h3><p className="evidence-note">Observed {String(item.data.filesChanged ?? changedFiles.length)} changed files · +{String(item.data.linesAdded ?? 0)} / −{String(item.data.linesDeleted ?? 0)} lines{item.data.fileListTruncated ? " · GitHub limited the returned file list; path analysis may be incomplete." : ""}</p>{changedFiles.length > 0 && <div className="evidence-list">{changedFiles.slice(0, 20).map((file, index) => <div key={(file.path || "file") + "-" + index}><span>{file.path || "Unknown path"} · {file.status || "modified"}</span><small>+{file.additions ?? 0} / −{file.deletions ?? 0}</small></div>)}</div>}{dependencies.length > 0 && <p className="evidence-note">Dependency files changed: {dependencies.join(", ")}</p>}{sensitive.length > 0 && <p className="evidence-note">Sensitive paths detected: {sensitive.map((file) => (file.path || "Unknown path") + " (" + (file.severity || "review") + ")").join(", ")}</p>}</div>;
            })}
            {selectedRun.jobs.length > 0 && <><h3 className="detail-section-title">Jobs and steps</h3><div className="evidence-list">{selectedRun.jobs.map((job) => <div key={job.id}><span>{job.name} · {job.conclusion || job.status}</span><small>{job.started_at ? formatAgo(job.started_at) : "Start time unavailable"} · {job.completed_at ? "completed" : job.status}</small></div>)}</div></>}
            {selectedRun.recommendations.length > 0 && <><h3 className="detail-section-title">Recommendations</h3><ul className="recommendations">{selectedRun.recommendations.map((item) => <li key={item}>{item}</li>)}</ul></>}
          </div>}
        </section></>}

        {active === "Overview" && <>
          <section className="metrics-grid"><Metric title="Average list score" value={displayScore(averageScore)} suffix="/100" note={visibleRuns.length ? "Latest " + visibleRuns.length + " matching runs" : "No matching runs yet"} icon="trend" values={scoreValues} /><Metric title="Workflow success rate" value={successRate === null ? "—" : successRate.toFixed(1)} suffix="%" note={visibleRuns.length ? visibleRuns.filter((run) => run.outcome === "success").length + " successful runs" : "No workflow evidence"} icon="check" values={visibleRuns.map((run) => run.outcome === "success" ? 100 : 0)} /><Metric title="GitHub Actions runs" value={String(totalRuns)} note="Total runs reported by GitHub" icon="activity" values={visibleRuns.map((run) => run.score)} /><Metric title="Risk assessment" value={visibleRuns.some((run) => run.riskAssessment !== "not-assessed") ? String(visibleRuns.filter((run) => run.riskCount > 0).length) : "N/A"} note={visibleRuns.some((run) => run.riskAssessment !== "not-assessed") ? "Runs with recorded risk signals" : "Diff evidence is not connected"} icon="shield" values={visibleRuns.map((run) => run.riskCount)} warning={!visibleRuns.some((run) => run.riskAssessment !== "not-assessed")} /></section>
          <section className="dashboard-grid"><div className="panel performance-panel"><PanelHeading title="Workflow list score history" subtitle={"Summary snapshot scores from the latest " + visibleRuns.length + " matching workflow runs"} action={<div className="segmented">{["7d","30d","90d"].map((item) => <button key={item} className={range === item ? "selected" : ""} onClick={() => setRange(item)}>{item}</button>)}</div>} /><div className="chart"><div className="chart-y"><span>100</span><span>80</span><span>60</span><span>40</span></div><div className="chart-area">{[0,1,2,3].map((line) => <div className="grid-line" style={{ top: (line * 33.3) + "%" }} key={line} />)}<div className="chart-bars">{visibleRuns.slice(0, 12).reverse().map((run) => <div className="bar-wrap" key={run.runId} title={run.workflow + ": " + run.score + " · " + evidenceScopeLabel(run.evidenceScope)}><div className={"chart-bar band-" + bandOf(run.score)} style={{ height: Math.max(4, run.score) + "%" }} /><span>#{run.runNumber}</span></div>)}</div></div></div><div className="chart-legend"><span><i className="legend-score" /> List snapshot score</span><span>{meta?.source || "GitHub Actions"}</span></div>{!loadingRuns && !runsError && visibleRuns.length === 0 && <EmptyState title="No chart data" description="Runs will appear after GitHub reports workflow activity." />}</div>
          <div className="panel breakdown-panel"><PanelHeading title="Average list score breakdown" subtitle="Summary snapshots, not evidence-detail scores" /><div className="breakdown-score"><div className="breakdown-figure">{averageScore === null ? "—" : Math.round(averageScore)}</div><div><strong>{averageScore === null ? "Waiting for evidence" : averageScore >= 80 ? "Strong workflow outcomes" : averageScore >= 60 ? "Mixed workflow outcomes" : "Needs investigation"}</strong><span>Calculated from visible list snapshots</span></div></div><div className="breakdown-list"><Breakdown label="Outcome" score={averageBreakdown.outcome} weight="35%" /><Breakdown label="Tests" score={averageBreakdown.tests} weight="30%" /><Breakdown label="Efficiency" score={averageBreakdown.efficiency} weight="15%" /><Breakdown label="Autonomy" score={averageBreakdown.autonomy} weight="10%" /><Breakdown label="Safety" score={averageBreakdown.safety} weight="10%" /></div><p className="evidence-note"><Icon name="alert" size={15} /> Test and safety scores can be provisional when test reports and code diffs are absent. Open a run to see evidence coverage.</p></div></section>
          <section className="panel runs-panel"><PanelHeading title="Recent workflow evaluations" subtitle="Workflow metadata summaries; open a run for a separate evidence detail" action={<button className="text-button" onClick={() => navigate("Runs")}>View all <Icon name="arrow" size={15} /></button>} /><RunsTable runs={visibleRuns} loading={loadingRuns} error={runsError} onSelect={setSelectedRunId} compact /></section>
        </>}

        {active === "Runs" && <div className="runs-page">
          <RepositoryRuns repository={inspectedRepository?.repository.fullName || meta?.repository || "kamran-nizamani/AgentIQ"} />
          <section className="panel runs-panel"><PanelHeading title="AgentIQ evaluation records" subtitle={"List snapshots from: " + (meta?.repository || "connecting") + " · CSV exports these same scores"} action={<div className="runs-toolbar"><button className="secondary-button export-button" onClick={exportRuns} disabled={visibleRuns.length === 0}><Icon name="arrow" size={14} /> Export CSV</button><div className="segmented">{["7d","30d","90d"].map((item) => <button key={item} className={range === item ? "selected" : ""} onClick={() => setRange(item)}>{item}</button>)}</div></div>} /><RunsTable runs={visibleRuns} loading={loadingRuns} error={runsError} onSelect={setSelectedRunId} /></section>
        </div>}


        {active === "Intelligence" && <Intelligence />}

        {active === "Repositories" && <section className="repository-inspector-page">
          <section className="panel inspector-search-panel">
            <PanelHeading title="Universal repository inspector" subtitle="Paste any GitHub repository URL to inspect its metadata, code footprint, activity, and CI." />
            <form className="repository-search-form" onSubmit={inspectRepository}>
              <div className="repository-url-field"><Icon name="git" size={19} /><input value={repositoryInput} onChange={(event) => setRepositoryInput(event.target.value)} placeholder="https://github.com/owner/repository" aria-label="GitHub repository URL" autoComplete="url" /></div>
              <button className="primary-button" type="submit" disabled={repositoryInspecting}>{repositoryInspecting ? "Inspecting…" : <><Icon name="search" size={16} /> Inspect repository</>}</button>
            </form>
            <div className="inspector-hints"><span>Public repositories work without login</span><span>URL or owner/repository format</span><button type="button" onClick={() => setRepositoryInput("facebook/react")}>Try facebook/react</button></div>
            {repositoryInspectError && <div className="inspector-error"><Icon name="alert" size={16} />{repositoryInspectError}</div>}
          </section>
          {!inspectedRepository && !repositoryInspecting && <section className="inspector-empty-grid">
            <div className="panel inspector-empty-card"><strong>Repository overview</strong><p>Stars, forks, license, branch, and last push.</p></div>
            <div className="panel inspector-empty-card"><strong>Engineering activity</strong><p>Recent commits, open issues, pull requests, and Actions.</p></div>
            <div className="panel inspector-empty-card"><strong>Code footprint</strong><p>Languages, root files, branches, and README preview.</p></div>
          </section>}
          {repositoryInspecting && <section className="panel inspector-loading"><span className="inspector-spinner" /><div><strong>Inspecting GitHub repository…</strong><p>Loading metadata and available activity endpoints.</p></div></section>}
          {inspectedRepository && <div className="inspector-results">
            <section className="panel inspector-hero">
              <div className="inspector-repo-identity"><img src={inspectedRepository.repository.owner.avatarUrl} alt="" /><div><div className="inspector-eyebrow">GITHUB REPOSITORY · {inspectedRepository.repository.visibility}{inspectedRepository.repository.fork ? " · FORK" : ""}{inspectedRepository.repository.archived ? " · ARCHIVED" : ""}</div><h2>{inspectedRepository.repository.fullName}</h2><p>{inspectedRepository.repository.description || "No repository description provided."}</p><a href={inspectedRepository.repository.url} target="_blank" rel="noreferrer">Open on GitHub <Icon name="external" size={13} /></a></div></div>
              <div className="inspector-stats"><div><span>Stars</span><strong>★ {inspectedRepository.repository.stars.toLocaleString()}</strong></div><div><span>Forks</span><strong>{inspectedRepository.repository.forks.toLocaleString()}</strong></div><div><span>Open issues</span><strong>{inspectedRepository.repository.openIssues.toLocaleString()}</strong></div><div><span>Latest push</span><strong>{inspectedRepository.repository.pushedAt ? formatAgo(inspectedRepository.repository.pushedAt) : "Unknown"}</strong></div></div>
            </section>
            <section className="inspector-metric-grid">
              <div className="panel inspector-mini-metric"><span>Primary language</span><strong>{inspectedRepository.repository.primaryLanguage || "Not detected"}</strong><small>{inspectedRepository.languages.length} languages detected</small></div>
              <div className="panel inspector-mini-metric"><span>Default branch</span><strong>{inspectedRepository.repository.defaultBranch}</strong><small>{inspectedRepository.branches.length} branches listed</small></div>
              <div className="panel inspector-mini-metric"><span>License</span><strong>{inspectedRepository.repository.license}</strong><small>{inspectedRepository.repository.sizeKb.toLocaleString()} KB size</small></div>
              <div className="panel inspector-mini-metric"><span>GitHub Actions</span><strong>{inspectedRepository.actions.totalRuns.toLocaleString()} runs</strong><small>Reported workflow activity</small></div>
            </section>
            <section className="inspector-two-column">
              <div className="panel"><PanelHeading title="Languages" subtitle="Share of GitHub-reported code bytes." />{inspectedRepository.languages.length ? <div className="inspector-language-list">{inspectedRepository.languages.slice(0,8).map((language) => { const total = inspectedRepository.languages.reduce((sum, item) => sum + item.bytes, 0); const pct = total ? language.bytes / total * 100 : 0; return <div className="inspector-language" key={language.name}><div><span>{language.name}</span><strong>{pct.toFixed(1)}%</strong></div><div className="inspector-language-track"><i style={{width:pct+"%"}} /></div></div>; })}</div> : <EmptyState title="No language data" description="GitHub did not return language statistics." />}</div>
              <div className="panel"><PanelHeading title="Repository contents" subtitle="Files and folders at the root." />{inspectedRepository.rootFiles.length ? <div className="inspector-file-list">{inspectedRepository.rootFiles.map((file) => <a key={file.path} href={file.url} target="_blank" rel="noreferrer"><span>{file.type === "dir" ? "▰" : "▱"}</span>{file.name}<small>{file.type === "dir" ? "Folder" : "File"}</small></a>)}</div> : <EmptyState title="Contents unavailable" description="The repository may be empty or this endpoint is unavailable." />}</div>
            </section>
            <section className="inspector-two-column">
              <div className="panel"><PanelHeading title="Recent commits" subtitle="Latest commits returned by GitHub." />{inspectedRepository.commits.length ? <div className="inspector-activity-list">{inspectedRepository.commits.map((commit) => <div key={commit.sha}><span className="inspector-activity-dot" /><div><a href={commit.url} target="_blank" rel="noreferrer">{commit.message || "Commit"}</a><small>{commit.author} · {commit.date ? formatAgo(commit.date) : "Date unavailable"}</small></div><code>{commit.shortSha}</code></div>)}</div> : <EmptyState title="No commits returned" description="The repository may be empty or history is unavailable." />}</div>
              <div className="panel"><PanelHeading title="Recent workflow runs" subtitle={inspectedRepository.actions.totalRuns + " total Actions runs reported."} />{inspectedRepository.actions.runs.length ? <div className="inspector-activity-list">{inspectedRepository.actions.runs.map((run) => <div key={run.id}><span className={"inspector-run-dot " + (run.conclusion === "success" ? "good" : run.conclusion === "failure" ? "bad" : "")} /><div><a href={run.url} target="_blank" rel="noreferrer">{run.name}</a><small>{run.branch} · {formatAgo(run.createdAt)}</small></div><Status status={run.conclusion === "success" ? "Success" : run.conclusion === "failure" ? "Failed" : run.status === "in_progress" ? "In progress" : "Partial"} /></div>)}</div> : <EmptyState title="No workflow runs found" description="Actions may be disabled or no runs visible. This does not mean tests passed." />}</div>
            </section>
            <RepositoryRuns repository={inspectedRepository.repository.fullName} />
            <section className="inspector-two-column">
              <div className="panel"><PanelHeading title={"Open issues (" + inspectedRepository.issues.length + ")"} subtitle="Sample of open issues." />{inspectedRepository.issues.length ? <div className="inspector-link-list">{inspectedRepository.issues.map((issue) => <a key={issue.number} href={issue.url} target="_blank" rel="noreferrer"><span>#{issue.number}</span><strong>{issue.title}</strong><small>{issue.author}</small></a>)}</div> : <EmptyState title="No issues in this sample" description="Issues may be disabled or none may be open." />}</div>
              <div className="panel"><PanelHeading title={"Open pull requests (" + inspectedRepository.pullRequests.length + ")"} subtitle="Sample of open pull requests." />{inspectedRepository.pullRequests.length ? <div className="inspector-link-list">{inspectedRepository.pullRequests.map((pr) => <a key={pr.number} href={pr.url} target="_blank" rel="noreferrer"><span>#{pr.number}</span><strong>{pr.title}{pr.draft ? " · Draft" : ""}</strong><small>{pr.author} · updated {formatAgo(pr.updatedAt)}</small></a>)}</div> : <EmptyState title="No open pull requests in this sample" description="No visible open PRs were returned." />}</div>
            </section>
            <section className="panel"><PanelHeading title="README preview" subtitle={inspectedRepository.readme.name} action={<a className="text-button" href={inspectedRepository.readme.url} target="_blank" rel="noreferrer">View full README <Icon name="external" size={13} /></a>} />{inspectedRepository.readme.text ? <pre className="inspector-readme">{inspectedRepository.readme.text}</pre> : <EmptyState title="README preview unavailable" description="No README text was returned." />}<p className="inspector-disclaimer">{inspectedRepository.meta.limitations} · Data fetched {formatAgo(inspectedRepository.meta.generatedAt)}.</p></section>
          </div>}
        </section>}
        {active === "Benchmarks" && <section className="panel runs-panel"><PanelHeading title="Workflow performance comparison" subtitle="Compare list snapshots by recent outcome and score, not detail evaluations. This is not a controlled agent-vs-agent benchmark." /><div className="table-wrap"><table><thead><tr><th>Workflow</th><th>Runs</th><th>Average list score</th><th>Success rate</th><th>Failures</th></tr></thead><tbody>{workflows.map((workflow) => <tr key={workflow.name}><td><strong className="agent-name">{workflow.name}</strong></td><td>{workflow.count}</td><td><strong className={workflow.average >= 85 ? "score-good" : workflow.average >= 70 ? "score-mid" : "score-bad"}>{workflow.average.toFixed(1)}</strong></td><td>{workflow.successRate.toFixed(1)}%</td><td>{workflow.failures}</td></tr>)}</tbody></table>{!loadingRuns && !runsError && workflows.length === 0 && <EmptyState title="No workflow data to compare" description="Workflow comparisons will appear when GitHub Actions runs are available." />}{runsError && <EmptyState title="Live comparison unavailable" description={runsError} />}</div></section>}

        {active === "Audit & Safety" && <><section className="metrics-grid"><Metric title="Failed workflows" value={String(visibleRuns.filter((run) => run.outcome === "failure").length)} note="Visible runs with failure outcomes" icon="alert" values={visibleRuns.map((run) => run.outcome === "failure" ? 100 : 0)} warning /><Metric title="Test evidence coverage" value={(visibleRuns.length ? Math.round(visibleRuns.filter((run) => run.testEvidenceAvailable).length / visibleRuns.length * 100) : 0) + "%"} note="Runs with scoreable test evidence" icon="check" values={visibleRuns.map((run) => run.testEvidenceAvailable ? 100 : 0)} /><Metric title="Diff evidence coverage" value={(visibleRuns.length ? Math.round(visibleRuns.filter((run) => run.diffEvidenceAvailable).length / visibleRuns.length * 100) : 0) + "%"} note="Runs with complete file-list evidence" icon="git" values={visibleRuns.map((run) => run.diffEvidenceAvailable ? 100 : 0)} warning /><Metric title="Runs with risk signals" value={visibleRuns.some((run) => run.riskAssessment !== "not-assessed") ? String(visibleRuns.filter((run) => run.riskCount > 0).length) : "N/A"} note="Only meaningful when risk evidence exists" icon="shield" values={visibleRuns.map((run) => run.riskCount)} warning={!visibleRuns.some((run) => run.riskAssessment !== "not-assessed")} /></section><section className="panel"><PanelHeading title="Safety evidence coverage" subtitle="List snapshot coverage only. Absence of evidence is not evidence of safety." /><p className="evidence-note"><Icon name="alert" size={16} /> The run list uses lightweight workflow metadata. Opening a run also attempts to collect commit-level file and line changes, dependency-file changes, and sensitive-path signals. Run details may also include a validated CI artifact or same-attempt job-log test evidence. Rollback remains unassessed; missing or partial diff evidence is not proof of safety.</p><RunsTable runs={visibleRuns.filter((run) => run.outcome !== "success" || !run.diffEvidenceAvailable)} loading={loadingRuns} error={runsError} onSelect={setSelectedRunId} /></section></>}

        {active === "Settings" && <section className="panel settings-panel"><PanelHeading title="Data source settings" subtitle="Production configuration and integration health." /><div className="settings-row"><div><strong>Repository</strong><p>Configured by AGENTIQ_GITHUB_REPOSITORY on Vercel.</p></div><span>{meta?.repository || health?.repository || "Unavailable"}</span></div><div className="settings-row"><div><strong>GitHub API authentication</strong><p>Tokens are read only by the server; they are never sent to the browser.</p></div><Status status={meta?.authenticated ? "Success" : "Partial"} /></div><div className="settings-row"><div><strong>Live API</strong><p>Health endpoint: /api/health</p></div><Status status={health?.status === "ok" ? "Success" : "Partial"} /></div><div className="settings-row"><div><strong>Durable run history</strong><p>{health?.durableStorageConfigured ? "Supabase Postgres archive is configured for summaries and run-detail evidence." : "Live GitHub data is available, but durable history needs Supabase environment variables and the SQL migration."}</p></div><Status status={health?.durableStorageConfigured ? "Success" : "Partial"} /></div><div className="settings-row"><div><strong>Evidence limitations</strong><p>{meta?.note || "Test reports and code-diff evidence are not connected."}</p></div><button className="secondary-button" onClick={() => navigate("Audit & Safety")}>Review coverage <Icon name="arrow" size={14} /></button></div><div className="settings-actions"><button className="primary-button" onClick={refresh}><Icon name="refresh" size={15} /> Check connection again</button></div></section>}

        <footer className="footer"><span>AgentIQ · Evidence before opinion.</span><span><span className="footer-dot" /> {meta?.source || "GitHub Actions live source"} · {meta?.generatedAt ? "Updated " + formatAgo(meta.generatedAt) : "Waiting for source"}</span></footer>
      </div>
    </main>
  </div>;
}

export default App;
