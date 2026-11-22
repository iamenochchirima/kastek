import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import type { EvalComparison, EvalRun, EvalRunDetail, JudgeCalibration, ProductActivity } from "../../../shared/types";
import { ActivityPanel } from "../ActivityPanel";
import { Markdown } from "../Markdown";
import { api, errorMessage, formatDate, shortId } from "../api";
import { EmptyState, ErrorBox, Loading, PageHeader, StatusBadge } from "../components";

function percent(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${Math.round(value * 100)}%`
    : "—";
}

function duration(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value < 1000) return `${Math.round(value)}ms`;
  return `${(value / 1000).toFixed(1)}s`;
}

type RunView = "results" | "compare" | "calibration";
type AttemptView = "transcript" | "grades" | "activity";

export default function RunDetailPage() {
  const { id = "" } = useParams();
  const [run, setRun] = useState<EvalRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [baselineError, setBaselineError] = useState<string | null>(null);
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [baselineId, setBaselineId] = useState("");
  const [comparison, setComparison] = useState<EvalComparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [calibration, setCalibration] = useState<JudgeCalibration | null>(null);
  const [calibrationError, setCalibrationError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [caseBusy, setCaseBusy] = useState(false);
  const [caseError, setCaseError] = useState<string | null>(null);
  const [savedCase, setSavedCase] = useState<{ datasetId: string; caseKey: string } | null>(null);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [view, setView] = useState<RunView>("results");
  const [attemptView, setAttemptView] = useState<AttemptView>("transcript");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api<{ run: EvalRunDetail }>(`/api/eval-runs/${encodeURIComponent(id)}`)
      .then((value) => {
        if (cancelled) return;
        setRun(value.run);
        setError(null);
        setSelected((current) => {
          if (current && value.run.attempts.some((attempt) => attempt.id === current)) return current;
          return value.run.attempts.find((attempt) =>
            attempt.grades.some((grade) => !grade.passed))?.id
            ?? value.run.attempts[0]?.id
            ?? null;
        });
      })
      .catch((value) => { if (!cancelled) setError(errorMessage(value)); });
    return () => { cancelled = true; };
  }, [id, refresh]);

  useEffect(() => {
    if (!run || (run.status !== "pending" && run.status !== "running")) return;
    const timer = setTimeout(() => setRefresh((value) => value + 1), 2_000);
    return () => clearTimeout(timer);
  }, [run]);

  useEffect(() => {
    let cancelled = false;
    api<{ runs: EvalRun[] }>("/api/eval-runs")
      .then((value) => {
        if (cancelled) return;
        const candidates = value.runs.filter((item) =>
          item.id !== id && item.status === "completed");
        setRuns(candidates);
        setBaselineId((current) =>
          candidates.some((item) => item.id === current) ? current : candidates[0]?.id ?? "");
      })
      .catch(() => { if (!cancelled) setRuns([]); });
    return () => { cancelled = true; };
  }, [id, refresh]);

  useEffect(() => {
    let cancelled = false;
    api<{ calibration: JudgeCalibration }>(`/api/eval-runs/${encodeURIComponent(id)}/calibration`)
      .then((value) => { if (!cancelled) { setCalibration(value.calibration); setCalibrationError(null); } })
      .catch((value) => { if (!cancelled) setCalibrationError(errorMessage(value)); });
    return () => { cancelled = true; };
  }, [id, refresh]);

  const attempt = useMemo(
    () => run?.attempts.find((item) => item.id === selected) ?? null,
    [run, selected],
  );
  const visibleAttempts = useMemo(
    () => (run?.attempts ?? []).filter((item) =>
      !failuresOnly || item.status === "failed" || item.grades.some((grade) => !grade.passed)),
    [run, failuresOnly],
  );
  const activity = useMemo((): ProductActivity | null => {
    const turns = attempt?.trace?.turns ?? [];
    const last = turns[turns.length - 1];
    return last
      ? {
          task: last.task as unknown as ProductActivity["task"],
          operations: last.operations as unknown as ProductActivity["operations"],
          events: last.events as unknown as ProductActivity["events"],
          operationsNextCursor: null,
          eventsNextCursor: null,
        }
      : null;
  }, [attempt]);

  async function markBaseline() {
    if (!run || baselineBusy) return;
    setBaselineBusy(true);
    setBaselineError(null);
    try {
      await api(`/api/eval-runs/${encodeURIComponent(run.id)}/baseline`, { method: "POST" });
      setRefresh((value) => value + 1);
    } catch (value) {
      setBaselineError(errorMessage(value));
    } finally {
      setBaselineBusy(false);
    }
  }

  async function review(gradeId: string, agrees: boolean) {
    if (reviewing) return;
    setReviewing(gradeId);
    setCalibrationError(null);
    try {
      await api(`/api/eval-grades/${encodeURIComponent(gradeId)}/review`, {
        method: "POST",
        body: JSON.stringify({ agrees }),
      });
      setRefresh((value) => value + 1);
    } catch (value) {
      setCalibrationError(errorMessage(value));
    } finally {
      setReviewing(null);
    }
  }

  async function saveCase() {
    if (!attempt || caseBusy) return;
    setCaseBusy(true);
    setCaseError(null);
    setSavedCase(null);
    try {
      const value = await api<{ dataset: { id: string }; case: { key: string } }>(
        `/api/eval-runs/${encodeURIComponent(id)}/attempts/${encodeURIComponent(attempt.id)}/case`,
        { method: "POST" },
      );
      setSavedCase({ datasetId: value.dataset.id, caseKey: value.case.key });
    } catch (value) {
      setCaseError(errorMessage(value));
    } finally {
      setCaseBusy(false);
    }
  }

  async function compare() {
    if (!baselineId || comparing) return;
    setComparing(true);
    setCompareError(null);
    try {
      const result = await api<{ comparison: EvalComparison }>(
        `/api/eval-runs/${encodeURIComponent(id)}/compare?baseline=${encodeURIComponent(baselineId)}`,
      );
      setComparison(result.comparison);
    } catch (value) {
      setCompareError(errorMessage(value));
    } finally {
      setComparing(false);
    }
  }

  if (error) return <ErrorBox message={error} />;
  if (!run) return <Loading label="Loading run" />;

  const summary = run.summary;
  const agent = run.manifest.agent as Record<string, unknown> | undefined;
  const environment = run.manifest.environment as Record<string, unknown> | undefined;
  const calibrationAvailable = Boolean(calibration?.judgeGrades.length);
  const compareAvailable = runs.length > 0;
  const activeView =
    (view === "compare" && !compareAvailable) ||
    (view === "calibration" && !calibrationAvailable)
      ? "results"
      : view;

  return (
    <>
      <PageHeader
        eyebrow="Evaluation run"
        title={`Run ${shortId(run.id)}`}
        description={[
          `${summary.cases} ${summary.cases === 1 ? "case" : "cases"}`,
          `k=${run.k}`,
          String(environment?.kind ?? "environment"),
          `agent ${agent?.productVersionId ? shortId(String(agent.productVersionId)) : "—"}`,
          `judge ${run.judgeModel ?? "deterministic only"}`,
          formatDate(run.createdAt),
        ].join(" · ")}
        actions={
          <>
            <Link className="button ghost" to="/runs"><ArrowLeft size={15} /> Runs</Link>
            <button className="button ghost" onClick={markBaseline} disabled={baselineBusy || run.baseline}>
              <CheckCircle2 size={15} /> {run.baseline ? "Baseline" : baselineBusy ? "Saving…" : "Mark baseline"}
            </button>
            <StatusBadge status={run.status} />
          </>
        }
      />
      {baselineError && <ErrorBox message={baselineError} />}
      {run.error && <ErrorBox message={run.error} />}

      <section className="run-summary" aria-label="Run summary">
        <div className="run-metric">
          <span className="run-metric-label">Pass rate</span>
          <strong className="run-metric-value">{percent(summary.passRate)}</strong>
          <span className="run-metric-hint">{summary.passed}/{summary.graded} graded</span>
        </div>
        {run.k > 1 && (
          <div className="run-metric">
            <span className="run-metric-label">pass@k</span>
            <strong className="run-metric-value">{percent(summary.passAtK)}</strong>
            <span className="run-metric-hint">One attempt passes</span>
          </div>
        )}
        {run.k > 1 && (
          <div className="run-metric">
            <span className="run-metric-label">pass^k</span>
            <strong className="run-metric-value">{percent(summary.passPowerK)}</strong>
            <span className="run-metric-hint">Every attempt passes</span>
          </div>
        )}
        <div className="run-metric">
          <span className="run-metric-label">Latency</span>
          <strong className="run-metric-value">{duration(summary.latencyP50)}</strong>
          <span className="run-metric-hint">p95 {duration(summary.latencyP95)}</span>
        </div>
        <div className="run-metric">
          <span className="run-metric-label">Tokens</span>
          <strong className="run-metric-value">{summary.tokens.toLocaleString()}</strong>
          <span className="run-metric-hint">All attempts</span>
        </div>
      </section>

      <div className="tabs run-tabs" role="tablist" aria-label="Run views">
        <button
          type="button"
          role="tab"
          aria-selected={activeView === "results"}
          className={`tab${activeView === "results" ? " active" : ""}`}
          onClick={() => setView("results")}
        >
          Results <span className="tab-count">{summary.attempts}</span>
        </button>
        {compareAvailable && (
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "compare"}
            className={`tab${activeView === "compare" ? " active" : ""}`}
            onClick={() => setView("compare")}
          >
            Compare
          </button>
        )}
        {calibrationAvailable && (
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "calibration"}
            className={`tab${activeView === "calibration" ? " active" : ""}`}
            onClick={() => setView("calibration")}
          >
            Calibration <span className="tab-count">{calibration!.reviewed}/{calibration!.judgeGrades.length}</span>
          </button>
        )}
      </div>

      {activeView === "results" && (
        <>
          {run.attempts.length !== 1 && (
          <section className="panel">
            <div className="panel-head">
              <h2>Attempts</h2>
              <button className={`button ghost${failuresOnly ? " active" : ""}`} onClick={() => setFailuresOnly((value) => !value)}>
                Failures only
              </button>
            </div>
            {visibleAttempts.length === 0 ? <EmptyState title={failuresOnly ? "No failing attempts" : "No attempts yet"} /> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Case</th><th>Try</th><th>State</th><th>Latency</th><th>Tokens</th><th>Grades</th><th>Error</th></tr></thead>
                  <tbody>
                    {visibleAttempts.map((item) => {
                      const passed = item.grades.filter((grade) => grade.passed).length;
                      return (
                        <tr
                          key={item.id}
                          className={item.id === selected ? "selected" : undefined}
                          onClick={() => setSelected(item.id)}
                          style={{ cursor: "pointer" }}
                        >
                          <td>
                            <span>{item.caseName}</span>
                            <div className="muted small mono">{item.caseKey}</div>
                          </td>
                          <td className="mono">{item.attempt}</td>
                          <td><StatusBadge status={item.status} /></td>
                          <td className="mono">{duration(item.latencyMs)}</td>
                          <td className="mono">{item.tokens == null ? "—" : item.tokens.toLocaleString()}</td>
                          <td className="mono">{item.grades.length ? `${passed}/${item.grades.length}` : "—"}</td>
                          <td className="muted small">{item.error ?? ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          )}

          {attempt && (
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2>{attempt.caseName}</h2>
                  <p className="muted">Attempt {attempt.attempt} · {attempt.state ?? attempt.status} · {duration(attempt.latencyMs)}</p>
                </div>
                <div className="button-row">
                  <button className="button ghost" onClick={saveCase} disabled={caseBusy}>
                    {caseBusy ? "Saving…" : "Save as case"}
                  </button>
                  <StatusBadge status={attempt.status} />
                </div>
              </div>
              {caseError && <ErrorBox message={caseError} />}
              {savedCase && (
                <p className="muted small">
                  Saved <Link to={`/datasets/${savedCase.datasetId}`}>{savedCase.caseKey}</Link> in a new dataset version.
                </p>
              )}
              {attempt.error && <ErrorBox message={attempt.error} />}

              <div className="tabs attempt-tabs" role="tablist" aria-label="Attempt views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={attemptView === "transcript"}
                  className={`tab${attemptView === "transcript" ? " active" : ""}`}
                  onClick={() => setAttemptView("transcript")}
                >
                  Transcript
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={attemptView === "grades"}
                  className={`tab${attemptView === "grades" ? " active" : ""}`}
                  onClick={() => setAttemptView("grades")}
                >
                  Grades <span className="tab-count">{attempt.grades.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={attemptView === "activity"}
                  className={`tab${attemptView === "activity" ? " active" : ""}`}
                  onClick={() => setAttemptView("activity")}
                >
                  Activity
                </button>
              </div>

              {attemptView === "transcript" && (
                <div className="chat-thread attempt-transcript">
                  {attempt.transcript.map((message) => (
                    <div className={`message ${message.role}`} key={message.id}>
                      {message.role === "assistant" ? <Markdown text={message.text} /> : message.text}
                    </div>
                  ))}
                </div>
              )}

              {attemptView === "grades" && (
                attempt.grades.length === 0 ? <EmptyState title="No grades" /> : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead><tr><th>Criterion</th><th>Result</th><th>Score</th><th>Rationale</th><th>Evidence</th><th>Review</th></tr></thead>
                      <tbody>
                        {attempt.grades.map((grade) => (
                          <tr key={grade.id}>
                            <td className="mono">{grade.criterion}</td>
                            <td><StatusBadge status={grade.passed ? "passed" : "failed"} /></td>
                            <td className="mono">{grade.score == null ? "—" : grade.score.toFixed(2)}</td>
                            <td className="muted">{grade.rationale ?? "—"}</td>
                            <td><code className="small">{JSON.stringify(grade.evidence)}</code></td>
                            <td>
                              {grade.graderType !== "judge" ? <span className="muted">—</span> : grade.review ? (
                                <span className={`badge ${grade.review.agrees ? "passed" : "failed"}`}>
                                  {grade.review.agrees ? "agrees" : "disagrees"}
                                </span>
                              ) : (
                                <div className="button-row">
                                  <button className="button ghost" onClick={() => void review(grade.id, true)} disabled={reviewing === grade.id}>Agree</button>
                                  <button className="button ghost destructive" onClick={() => void review(grade.id, false)} disabled={reviewing === grade.id}>Disagree</button>
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {attemptView === "activity" && (
                <div className="attempt-tab-content">
                  <ActivityPanel
                    activity={activity}
                    error={null}
                    live={false}
                    emptyText="No activity recorded for this attempt."
                  />
                </div>
              )}
            </section>
          )}
        </>
      )}

      {activeView === "compare" && (
        <section className="panel">
          <div className="panel-head">
            <h2>Compare</h2>
            {comparison && (
              <span className="muted small">
                {comparison.regressed} regressed · {comparison.fixed} fixed · {comparison.unchanged} unchanged
              </span>
            )}
          </div>
          <div className="compare-controls">
            <label className="field">
              <span className="field-label">Baseline</span>
              <select className="select" value={baselineId} onChange={(event) => { setBaselineId(event.target.value); setComparison(null); }}>
                {runs.map((item) => <option key={item.id} value={item.id}>{shortId(item.id)} · {formatDate(item.createdAt)}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">&nbsp;</span>
              <button className="button" onClick={compare} disabled={!baselineId || comparing}>
                {comparing ? "Comparing…" : "Compare"}
              </button>
            </label>
          </div>
          {runs.length === 0 && <p className="muted small">No completed runs to compare.</p>}
          {compareError && <ErrorBox message={compareError} />}
          {comparison && (
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table className="table">
                <thead><tr><th>Case</th><th>Baseline</th><th>Candidate</th><th>Judge Δ</th><th>Status</th></tr></thead>
                <tbody>
                  {comparison.cases.map((item) => (
                    <tr key={item.caseKey}>
                      <td><span>{item.caseName}</span><div className="muted small mono">{item.caseKey}</div></td>
                      <td>{item.baseline}</td>
                      <td>{item.candidate}</td>
                      <td className="mono">{item.judgeDelta == null ? "—" : `${item.judgeDelta >= 0 ? "+" : ""}${item.judgeDelta.toFixed(2)}`}</td>
                      <td>
                        <span className={`badge ${item.status === "fixed" ? "passed" : item.status === "regressed" ? "failed" : item.status === "new" ? "running" : "neutral"}`}>
                          {item.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeView === "calibration" && calibrationAvailable && calibration && (
        <section className="panel">
          <div className="panel-head">
            <div><h2>Calibration</h2><p className="muted">Human agreement with judge verdicts.</p></div>
            <span className="muted small">
              {calibration.reviewed}/{calibration.judgeGrades.length} reviewed · {percent(calibration.agreement)} agreement
            </span>
          </div>
          {calibrationError && <ErrorBox message={calibrationError} />}
          <p className="muted small">Review judge verdicts in an attempt's Grades tab.</p>
        </section>
      )}
    </>
  );
}
