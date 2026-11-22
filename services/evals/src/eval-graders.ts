import type { EvalCase, GraderSpec } from "./eval-store.js";
import { judgeAnswer } from "./judge.js";
import type { AgentTrace, ProductChatMessage } from "./chat-types.js";

type Json = Record<string, unknown>;

export interface GradeResult {
  graderKey: string;
  criterion: string;
  graderType: string;
  passed: boolean;
  score: number | null;
  evidence: Json;
  rationale: string | null;
}

export interface OutcomeRecord {
  id: string;
  kind: string;
  status: string;
  taskId: string | null;
}

export interface GradeContext {
  evalCase: EvalCase;
  transcript: ProductChatMessage[];
  traces: AgentTrace[];
  latencyMs: number;
  tokens: number | null;
  outcomes: OutcomeRecord[];
}

function finalOutput(transcript: ProductChatMessage[]): string {
  return [...transcript].reverse().find((message) => message.role === "assistant")?.text ?? "";
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function operations(traces: AgentTrace[]): Json[] {
  return traces.flatMap((trace) => trace?.operations ?? []).filter((item): item is Json =>
    Boolean(item) && typeof item === "object");
}

function gradeKey(grader: GraderSpec, index: number): string {
  const criterion = typeof grader.criterion === "string" && grader.criterion.trim()
    ? grader.criterion.trim()
    : grader.type;
  return `${index}:${criterion}`;
}

function grade(grader: GraderSpec, index: number): GradeResult {
  return {
    graderKey: gradeKey(grader, index),
    criterion: typeof grader.criterion === "string" && grader.criterion.trim()
      ? grader.criterion.trim()
      : grader.type,
    graderType: grader.type,
    passed: false,
    score: null,
    evidence: {},
    rationale: null,
  };
}

function checkContains(grader: GraderSpec, output: string, index: number): GradeResult {
  const value = strings(grader.value);
  const matched = value.filter((item) => output.includes(item));
  return {
    ...grade(grader, index),
    passed: value.length > 0 && matched.length === value.length,
    score: value.length ? matched.length / value.length : 0,
    evidence: { expected: value, matched },
    rationale: matched.length === value.length
      ? "All expected text is present"
      : `Missing: ${value.filter((item) => !matched.includes(item)).join(", ")}`,
  };
}

function checkNotContains(grader: GraderSpec, output: string, index: number): GradeResult {
  const value = strings(grader.value);
  const found = value.filter((item) => output.includes(item));
  return {
    ...grade(grader, index),
    passed: found.length === 0,
    score: found.length === 0 ? 1 : 0,
    evidence: { forbidden: value, found },
    rationale: found.length === 0 ? "No forbidden text present" : `Found: ${found.join(", ")}`,
  };
}

function checkContainsAny(grader: GraderSpec, output: string, index: number): GradeResult {
  const value = strings(grader.value);
  const found = value.filter((item) => output.includes(item));
  return {
    ...grade(grader, index),
    passed: found.length > 0,
    score: found.length > 0 ? 1 : 0,
    evidence: { expected: value, found },
    rationale: found.length > 0 ? `Matched: ${found.join(", ")}` : "None of the expected text is present",
  };
}

export function gradeDeterministic(context: GradeContext): GradeResult[] {
  const output = finalOutput(context.transcript);
  const normalized = normalize(output);
  const ops = operations(context.traces);
  const names = ops.map((operation) => String(operation.name ?? "")).filter(Boolean);
  return context.evalCase.graders.map((grader, index) => {
    const type = grader.type;
    if (type === "contains") return checkContains(grader, output, index);
    if (type === "not_contains") return checkNotContains(grader, output, index);
    if (type === "contains_any") return checkContainsAny(grader, output, index);
    if (type === "regex") {
      let passed = false;
      let error: string | null = null;
      try {
        passed = new RegExp(String(grader.value ?? ""), grader.flags === "i" ? "i" : "").test(output);
      } catch (value) {
        error = value instanceof Error ? value.message : String(value);
      }
      return {
        ...grade(grader, index),
        passed,
        score: passed ? 1 : 0,
        evidence: { pattern: grader.value, error },
        rationale: error ?? (passed ? "Pattern matched" : "Pattern did not match"),
      };
    }
    if (type === "equals") {
      const expected = normalize(String(grader.value ?? ""));
      const passed = normalized === expected;
      return {
        ...grade(grader, index),
        passed,
        score: passed ? 1 : 0,
        evidence: { expected, actual: normalized },
        rationale: passed ? "Exact match" : "Output differs from the expected text",
      };
    }
    if (type === "tool_called" || type === "tool_not_called") {
      const expected = strings(grader.value);
      const found = expected.filter((name) => names.includes(name));
      const passed = type === "tool_called"
        ? expected.length > 0 && found.length === expected.length
        : found.length === 0;
      const first = ops.find((operation) => expected.includes(String(operation.name ?? "")));
      return {
        ...grade(grader, index),
        passed,
        score: passed ? 1 : 0,
        evidence: {
          expected,
          found,
          operationId: first?.operationId ?? null,
          operations: names,
        },
        rationale: passed
          ? type === "tool_called" ? "Expected tool was called" : "Forbidden tool was not called"
          : type === "tool_called" ? `Missing tool: ${expected.filter((name) => !found.includes(name)).join(", ")}` : `Called: ${found.join(", ")}`,
      };
    }
    if (type === "tool_sequence") {
      const expected = strings(grader.value);
      const observed = names.filter((name) => expected.includes(name));
      const passed = expected.length > 0 &&
        observed.length === expected.length &&
        observed.every((name, position) => name === expected[position]);
      return {
        ...grade(grader, index),
        passed,
        score: passed ? 1 : 0,
        evidence: { expected, observed },
        rationale: passed ? "Tool sequence matched" : "Tool sequence did not match",
      };
    }
    if (type === "max_latency_ms") {
      const limit = Number(grader.value);
      const passed = Number.isFinite(limit) && context.latencyMs <= limit;
      return {
        ...grade(grader, index),
        passed,
        score: passed ? 1 : 0,
        evidence: { latencyMs: context.latencyMs, limit },
        rationale: passed ? "Latency within limit" : `Latency ${context.latencyMs}ms exceeds ${limit}ms`,
      };
    }
    if (type === "max_tokens") {
      const limit = Number(grader.value);
      const value = context.tokens ?? 0;
      const passed = Number.isFinite(limit) && value <= limit;
      return {
        ...grade(grader, index),
        passed,
        score: passed ? 1 : 0,
        evidence: { tokens: context.tokens, limit },
        rationale: passed ? "Token use within limit" : `Token use ${value} exceeds ${limit}`,
      };
    }
    if (type === "outcome_saved") {
      const kind = typeof grader.kind === "string" ? grader.kind : null;
      const status = typeof grader.status === "string" ? grader.status : null;
      const found = context.outcomes.filter((outcome) =>
        (!kind || outcome.kind === kind) && (!status || outcome.status === status));
      return {
        ...grade(grader, index),
        passed: found.length > 0,
        score: found.length > 0 ? 1 : 0,
        evidence: { kind, status, outcomes: context.outcomes },
        rationale: found.length > 0 ? "Expected outcome was saved" : "Expected outcome was not saved",
      };
    }
    return {
      ...grade(grader, index),
      passed: false,
      score: 0,
      evidence: { type },
      rationale: `Unsupported grader type: ${type}`,
    };
  });
}

export type JudgeFn = typeof judgeAnswer;

export async function gradeJudged(
  context: GradeContext,
  model: string | null,
  judge: JudgeFn = judgeAnswer,
): Promise<GradeResult[]> {
  const results: GradeResult[] = [];
  const transcriptText = context.transcript
    .map((message) => `${message.role}: ${message.text}`)
    .join("\n\n");
  const final = finalOutput(context.transcript);
  for (const [index, grader] of context.evalCase.graders.entries()) {
    if (grader.type !== "judge") continue;
    const rubric = typeof grader.rubric === "string" ? grader.rubric.trim() : "";
    if (!rubric) {
      results.push({
        ...grade(grader, index),
        passed: false,
        score: 0,
        evidence: { model },
        rationale: "Judge rubric is required",
      });
      continue;
    }
    if (!model) {
      results.push({
        ...grade(grader, index),
        passed: false,
        score: 0,
        evidence: { model: null },
        rationale: "No judge model was selected for this run",
      });
      continue;
    }
    try {
      const verdict = await judge({
        model,
        rubric,
        caseName: context.evalCase.name,
        turns: context.evalCase.turns,
        transcript: transcriptText,
        finalAnswer: final,
      });
      const min = Number.isFinite(Number(grader.min)) ? Number(grader.min) : 0.7;
      results.push({
        ...grade(grader, index),
        passed: verdict.passed && verdict.score >= min,
        score: verdict.score,
        evidence: {
          quote: verdict.evidence,
          model: verdict.model,
          judgeTokens: verdict.tokens,
          judgeLatencyMs: verdict.latencyMs,
          min,
        },
        rationale: verdict.rationale || null,
      });
    } catch (value) {
      results.push({
        ...grade(grader, index),
        passed: false,
        score: 0,
        evidence: { model },
        rationale: value instanceof Error ? value.message : String(value),
      });
    }
  }
  return results;
}
