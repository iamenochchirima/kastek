import type { EvalRunDetail } from "./eval-store.js";

type RunAttempt = EvalRunDetail["attempts"][number];

export interface EvalRunSummary {
  cases: number;
  attempts: number;
  completed: number;
  failed: number;
  graded: number;
  passed: number;
  passRate: number | null;
  passAtK: number | null;
  passPowerK: number | null;
  latencyP50: number | null;
  latencyP95: number | null;
  tokens: number;
}

export interface EvalCaseComparison {
  caseKey: string;
  caseName: string;
  baseline: "passed" | "failed" | "ungraded" | "missing";
  candidate: "passed" | "failed" | "ungraded" | "missing";
  baselineJudgeScore: number | null;
  candidateJudgeScore: number | null;
  judgeDelta: number | null;
  status: "fixed" | "regressed" | "unchanged" | "new" | "missing";
}

export interface EvalComparison {
  baselineRunId: string;
  candidateRunId: string;
  baseline: EvalRunSummary;
  candidate: EvalRunSummary;
  cases: EvalCaseComparison[];
  fixed: number;
  regressed: number;
  unchanged: number;
  newCases: number;
  missingCases: number;
}

function percentile(values: number[], fraction: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index] ?? null;
}

function passed(attempt: RunAttempt): boolean | null {
  if (!attempt.grades.length) return null;
  return attempt.grades.every((grade) => grade.passed);
}

function caseState(attempts: RunAttempt[]): "passed" | "failed" | "ungraded" {
  const values = attempts.map(passed).filter((value): value is boolean => value != null);
  if (!values.length) return "ungraded";
  return values.every(Boolean) ? "passed" : "failed";
}

export function summarizeRun(detail: EvalRunDetail): EvalRunSummary {
  const byCase = new Map<string, RunAttempt[]>();
  for (const attempt of detail.attempts) {
    byCase.set(attempt.caseKey, [...(byCase.get(attempt.caseKey) ?? []), attempt]);
  }
  const graded = detail.attempts.filter((attempt) => attempt.grades.length > 0);
  const passedAttempts = graded.filter((attempt) => attempt.grades.every((grade) => grade.passed));
  const latencies = detail.attempts
    .map((attempt) => attempt.latencyMs)
    .filter((value): value is number => typeof value === "number");
  const cases = [...byCase.values()];
  const anyPass = cases.filter((attempts) => attempts.some((attempt) => passed(attempt) === true)).length;
  const allPass = cases.filter((attempts) => {
    const values = attempts.map(passed).filter((value): value is boolean => value != null);
    return values.length > 0 && values.every(Boolean);
  }).length;
  return {
    cases: cases.length,
    attempts: detail.attempts.length,
    completed: detail.attempts.filter((attempt) => attempt.status === "completed").length,
    failed: detail.attempts.filter((attempt) => attempt.status === "failed").length,
    graded: graded.length,
    passed: passedAttempts.length,
    passRate: graded.length ? passedAttempts.length / graded.length : null,
    passAtK: cases.length ? anyPass / cases.length : null,
    passPowerK: cases.length ? allPass / cases.length : null,
    latencyP50: percentile(latencies, 0.5),
    latencyP95: percentile(latencies, 0.95),
    tokens: detail.attempts.reduce((total, attempt) => total + (attempt.tokens ?? 0), 0),
  };
}

export function compareRuns(
  baseline: EvalRunDetail,
  candidate: EvalRunDetail,
): EvalComparison {
  const baselineByCase = new Map<string, RunAttempt[]>();
  const candidateByCase = new Map<string, RunAttempt[]>();
  for (const attempt of baseline.attempts) {
    baselineByCase.set(attempt.caseKey, [...(baselineByCase.get(attempt.caseKey) ?? []), attempt]);
  }
  for (const attempt of candidate.attempts) {
    candidateByCase.set(attempt.caseKey, [...(candidateByCase.get(attempt.caseKey) ?? []), attempt]);
  }
  const keys = [...new Set([...baselineByCase.keys(), ...candidateByCase.keys()])].sort();
  const cases: EvalCaseComparison[] = keys.map((key) => {
    const base = baselineByCase.get(key);
    const next = candidateByCase.get(key);
    const baselineState = base ? caseState(base) : "missing";
    const candidateState = next ? caseState(next) : "missing";
    const status = baselineState === "missing"
      ? "new"
      : candidateState === "missing"
        ? "missing"
        : baselineState === "failed" && candidateState === "passed"
          ? "fixed"
          : baselineState === "passed" && candidateState === "failed"
            ? "regressed"
            : "unchanged";
    const sample = base?.[0] ?? next?.[0];
    const score = (attempts: RunAttempt[] | undefined): number | null => {
      const values = (attempts ?? []).flatMap((attempt) =>
        attempt.grades.filter((grade) => grade.graderType === "judge" && grade.score != null)
          .map((grade) => grade.score as number));
      return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
    };
    const baselineJudgeScore = score(base);
    const candidateJudgeScore = score(next);
    return {
      caseKey: key,
      caseName: sample?.caseName ?? key,
      baseline: baselineState,
      candidate: candidateState,
      baselineJudgeScore,
      candidateJudgeScore,
      judgeDelta: baselineJudgeScore != null && candidateJudgeScore != null
        ? candidateJudgeScore - baselineJudgeScore
        : null,
      status,
    };
  });
  const order: Record<EvalCaseComparison["status"], number> = {
    regressed: 0, fixed: 1, missing: 2, new: 3, unchanged: 4,
  };
  cases.sort((left, right) => order[left.status] - order[right.status] || left.caseKey.localeCompare(right.caseKey));
  return {
    baselineRunId: baseline.id,
    candidateRunId: candidate.id,
    baseline: summarizeRun(baseline),
    candidate: summarizeRun(candidate),
    cases,
    fixed: cases.filter((item) => item.status === "fixed").length,
    regressed: cases.filter((item) => item.status === "regressed").length,
    unchanged: cases.filter((item) => item.status === "unchanged").length,
    newCases: cases.filter((item) => item.status === "new").length,
    missingCases: cases.filter((item) => item.status === "missing").length,
  };
}
