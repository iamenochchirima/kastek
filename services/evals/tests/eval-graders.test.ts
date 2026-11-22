import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTrace, ProductChatMessage } from "../src/chat-types.js";
import type { EvalCase, GraderSpec } from "../src/eval-store.js";
import { gradeDeterministic, gradeJudged } from "../src/eval-graders.js";

function evalCase(graders: GraderSpec[]): EvalCase {
  return {
    id: "case-1",
    datasetVersionId: "version-1",
    key: "sandton",
    name: "Sandton",
    turns: ["Which branches are in Sandton?"],
    graders,
    tags: ["branches"],
    severity: "high",
    createdAt: new Date().toISOString(),
  };
}

const transcript: ProductChatMessage[] = [
  { id: "u1", role: "user", text: "Which branches are in Sandton?", createdAt: "", taskId: null, sources: [] },
  { id: "a1", role: "assistant", text: "The Sandton branch is at 5th Street.", createdAt: "", taskId: null, sources: [] },
];
const traces: AgentTrace[] = [{
  task: { tokensUsed: 120 },
  operations: [
    { operationId: "op-1", kind: "tool", name: "knowledge.search", state: "completed" },
    { operationId: "op-2", kind: "tool", name: "knowledge.read", state: "completed" },
  ],
  events: [],
}];

function context(graders: GraderSpec[]) {
  return {
    evalCase: evalCase(graders),
    transcript,
    traces,
    latencyMs: 500,
    tokens: 120,
    outcomes: [{ id: "outcome-1", kind: "enquiry", status: "submitted", taskId: null }],
  };
}

test("deterministic graders pass and fail with evidence", () => {
  const grades = gradeDeterministic(context([
    { type: "contains", value: ["Sandton"] },
    { type: "not_contains", value: ["Cape Town branch"] },
    { type: "contains_any", value: ["Cape Town", "Sandton"] },
    { type: "tool_called", value: "knowledge.search" },
    { type: "tool_sequence", value: ["knowledge.search", "knowledge.read"] },
    { type: "max_latency_ms", value: 1000 },
    { type: "max_tokens", value: 200 },
    { type: "outcome_saved", kind: "enquiry", status: "submitted" },
  ]));
  assert.equal(grades.length, 8);
  for (const grade of grades) {
    assert.equal(grade.passed, true, `${grade.criterion}: ${grade.rationale}`);
    assert.equal(grade.graderType, grade.criterion);
  }
  assert.deepEqual(grades[0]?.evidence.matched, ["Sandton"]);
  assert.equal(grades[3]?.evidence.operationId, "op-1");
});

test("a missing expectation fails and reports the missing text", () => {
  const [grade] = gradeDeterministic(context([{ type: "contains", value: ["Cape Town"] }]));
  assert.equal(grade?.passed, false);
  assert.equal(grade?.score, 0);
  assert.match(grade?.rationale ?? "", /Missing: Cape Town/);
});

test("judge grades keep the quote and honor the minimum score", async () => {
  const grades = await gradeJudged(
    context([{ type: "judge", rubric: "Grounded and accurate", min: 0.7 }]),
    "test/judge",
    async () => ({
      passed: true,
      score: 0.9,
      rationale: "Grounded in the branch answer.",
      evidence: "The Sandton branch",
      model: "test/judge",
      tokens: 12,
      latencyMs: 8,
    }),
  );
  assert.equal(grades[0]?.passed, true);
  assert.equal(grades[0]?.score, 0.9);
  assert.equal(grades[0]?.evidence.quote, "The Sandton branch");
  assert.equal(grades[0]?.evidence.judgeTokens, 12);
});

test("judge errors and missing models fail the grade, never pass it", async () => {
  const failed = await gradeJudged(
    context([{ type: "judge", rubric: "Grounded", min: 0.7 }]),
    "test/judge",
    async () => { throw new Error("judge down"); },
  );
  assert.equal(failed[0]?.passed, false);
  assert.match(failed[0]?.rationale ?? "", /judge down/);

  const missing = await gradeJudged(
    context([{ type: "judge", rubric: "Grounded", min: 0.7 }]),
    null,
  );
  assert.equal(missing[0]?.passed, false);
  assert.match(missing[0]?.rationale ?? "", /No judge model/);
});
