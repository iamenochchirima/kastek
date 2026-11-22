import type { Pool } from "pg";
import type { EvalsConfig } from "./config.js";
import type { AgentTrace, ProductChatMessage } from "./chat-types.js";
import { runAgentTurn } from "./agent-execution.js";
import { gradeDeterministic, gradeJudged, type OutcomeRecord } from "./eval-graders.js";
import {
  claimAttempts,
  completeAttempt,
  finishRunIfDone,
  getAttemptContext,
  insertGrades,
  recoverRunningAttempts,
} from "./eval-store.js";
import { getAgentRef, getSandbox } from "./store.js";
import { writeRunArtifacts } from "./eval-artifacts.js";

let timer: NodeJS.Timeout | undefined;
let running = false;

async function finishAndExport(config: EvalsConfig, pool: Pool, runId: string): Promise<void> {
  if (!await finishRunIfDone(pool, runId)) return;
  try {
    await writeRunArtifacts(config, pool, runId);
  } catch (error) {
    console.error(`eval artifacts failed for ${runId}`, error);
  }
}

export function startEvalRunner(config: EvalsConfig, pool: Pool): void {
  if (timer) return;
  timer = setInterval(() => {
    void processEvalQueue(config, pool).catch(() => undefined);
  }, 1_500);
  timer.unref();
  void recoverRunningAttempts(pool)
    .catch(() => undefined)
    .finally(() => void processEvalQueue(config, pool).catch(() => undefined));
}

export function stopEvalRunner(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}

async function outcomesFor(
  pool: Pool,
  sandboxId: string,
  agentRefId: string,
  taskIds: string[],
): Promise<OutcomeRecord[]> {
  if (!taskIds.length) return [];
  const result = await pool.query(
    `SELECT id, kind, status, task_id FROM evals.outcome_refs
     WHERE sandbox_id=$1 AND agent_ref_id=$2 AND task_id = ANY($3::text[])`,
    [sandboxId, agentRefId, taskIds],
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    kind: String(row.kind),
    status: String(row.status),
    taskId: row.task_id == null ? null : String(row.task_id),
  }));
}

export async function executeEvalAttempt(
  config: EvalsConfig,
  pool: Pool,
  attemptId: string,
): Promise<void> {
  const context = await getAttemptContext(pool, attemptId);
  if (!context) return;
  if (context.run.status === "cancelled") {
    await completeAttempt(pool, attemptId, {
      status: "skipped",
      error: "Run cancelled",
    });
    await finishAndExport(config, pool, context.run.id);
    return;
  }

  const sandbox = await getSandbox(pool, context.run.sandboxId);
  const agentRef = await getAgentRef(pool, context.run.sandboxId, context.run.agentRefId);
  if (!sandbox || !agentRef) {
    await completeAttempt(pool, attemptId, {
      status: "failed",
      error: !sandbox ? "Environment not found" : "Agent reference not found",
    });
    await finishAndExport(config, pool, context.run.id);
    return;
  }

  const apiEnvironment = (sandbox.sandbox.runtime as Record<string, unknown>).kind === "api";
  let transcript: ProductChatMessage[] = [];
  const traces: AgentTrace[] = [];
  const taskIds: string[] = [];
  let conversationId: string | undefined;
  let latencyMs = 0;
  let tokens = 0;
  let state = "unknown";
  let status: "completed" | "failed" = "completed";
  let error: string | null = null;

  try {
    for (const message of context.evalCase.turns) {
      const turn = await runAgentTurn(config, pool, {
        sandboxId: context.run.sandboxId,
        agentRef,
        message,
        ...(conversationId ? { conversationId } : {}),
      });
      conversationId = turn.conversationId;
      taskIds.push(turn.taskId);
      latencyMs += turn.latencyMs;
      tokens += turn.tokens ?? 0;
      state = turn.state;
      if (turn.trace) traces.push(turn.trace);
      if (apiEnvironment) {
        const seen = new Set(transcript.map((item) => item.id));
        transcript = [...transcript, ...turn.messages.filter((item) => !seen.has(item.id))];
      } else {
        transcript = turn.messages;
      }
      if (turn.state !== "completed") {
        status = "failed";
        error = `Turn ended ${turn.state}`;
        break;
      }
    }
  } catch (value) {
    status = "failed";
    error = value instanceof Error ? value.message : String(value);
  }

  try {
    const outcomes = await outcomesFor(
      pool,
      context.run.sandboxId,
      context.run.agentRefId,
      taskIds,
    );
    const deterministicCase = {
      ...context.evalCase,
      graders: context.evalCase.graders.filter((grader) => grader.type !== "judge"),
    };
    const grades = gradeDeterministic({
      evalCase: deterministicCase,
      transcript,
      traces,
      latencyMs,
      tokens: tokens > 0 ? tokens : null,
      outcomes,
    });
    grades.push(...await gradeJudged({
      evalCase: context.evalCase,
      transcript,
      traces,
      latencyMs,
      tokens: tokens > 0 ? tokens : null,
      outcomes,
    }, context.run.judgeModel));
    await completeAttempt(pool, attemptId, {
      status,
      conversationId: conversationId ?? null,
      taskId: taskIds[taskIds.length - 1] ?? null,
      state,
      latencyMs,
      tokens: tokens > 0 ? tokens : null,
      transcript: transcript as unknown as Array<Record<string, unknown>>,
      trace: { turns: traces },
      error,
    });
    await insertGrades(pool, attemptId, grades);
  } catch (value) {
    await completeAttempt(pool, attemptId, {
      status: "failed",
      conversationId: conversationId ?? null,
      taskId: taskIds[taskIds.length - 1] ?? null,
      state,
      latencyMs,
      tokens: tokens > 0 ? tokens : null,
      transcript: transcript as unknown as Array<Record<string, unknown>>,
      trace: { turns: traces },
      error: value instanceof Error ? value.message : String(value),
    });
  }
  await finishAndExport(config, pool, context.run.id);
}

export async function processEvalQueue(
  config: EvalsConfig,
  pool: Pool,
  limit = 2,
): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const attempts = await claimAttempts(pool, limit);
    await Promise.all(attempts.map(async (attempt) => {
      try {
        await executeEvalAttempt(config, pool, attempt.id);
      } catch (value) {
        const message = value instanceof Error ? value.message : String(value);
        await completeAttempt(pool, attempt.id, { status: "failed", error: message });
        await finishAndExport(config, pool, attempt.runId).catch(() => undefined);
      }
    }));
    return attempts.length;
  } catch {
    return 0;
  } finally {
    running = false;
  }
}
