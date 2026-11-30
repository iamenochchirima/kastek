import type { Pool } from "pg";
import type { TaskRecord } from "../../contracts/records";

type Json = Record<string, unknown>;

const safeEventPayload = (kind: string, payload: Json): Json => {
  const pick = (keys: string[]) =>
    Object.fromEntries(keys.filter((key) => payload[key] !== undefined).map((key) => [key, payload[key]]));
  switch (kind) {
    case "operation.started":
      return pick(["kind", "name", "operationId"]);
    case "operation.completed":
      return pick(["operationId", "errorCode", "accountedTokens"]);
    case "model.observed":
      return pick(["operationId", "role", "durationMs", "firstTokenMs", "outputTokens"]);
    case "context.prepared":
      return pick(["compacted", "estimatedTokens"]);
    case "context.plan":
      return { ...pick(["route", "reason"]), counts: payload.counts };
    default:
      return {};
  }
};

function limit(value: unknown, fallback: number): number {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 100 ? parsed : fallback;
}

/**
 * Execution trace for an application-owned run. This is the same operation and
 * event history the workspace shows, projected to fields an integrating product
 * may see. Model text, prompts, reasoning and internal budgets stay out.
 */
export async function readApplicationRunActivity(
  pool: Pool,
  task: TaskRecord,
  query: { operationsLimit?: unknown; eventsLimit?: unknown } = {},
): Promise<{
  task: {
    id: string;
    state: string;
    errorCode: string | null;
    elapsedMs: number;
    modelCalls: number;
    toolCalls: number;
    tokensUsed: number;
    startedAt: string;
    completedAt: string;
  };
  operations: Array<{
    operationId: string;
    kind: string;
    name: string;
    label: string;
    state: string;
    errorCode: string | null;
    accountedTokens: number;
    durationMs: number;
    startedAt: string | null;
    completedAt: string | null;
  }>;
  events: Array<{ sequence: string; kind: string; payload: Json; createdAt: string }>;
}> {
  const operationsLimit = limit(query.operationsLimit, 100);
  const eventsLimit = limit(query.eventsLimit, 100);
  const operations = (await pool.query(
    `SELECT o.id AS operation_id, o.kind, o.name, o.state, o.error_code,
       o.accounted_tokens, o.started_at, o.completed_at,
       greatest(0, extract(epoch FROM (coalesce(o.completed_at, now())-o.started_at))*1000)::float8 AS duration_ms
     FROM agents_platform.operations o
     WHERE o.task_id=$1
     ORDER BY o.started_at, o.id
     LIMIT $2`,
    [task.id, operationsLimit],
  )).rows;
  const events = (await pool.query(
    `SELECT sequence, kind, payload, created_at
     FROM agents_platform.task_events
     WHERE task_id=$1
     ORDER BY sequence
     LIMIT $2`,
    [task.id, eventsLimit],
  )).rows;

  const modelCalls = operations.filter((operation) => operation.kind === "model").length;
  const toolCalls = operations.filter((operation) => operation.kind !== "model").length;
  const tokensUsed = operations.reduce(
    (total, operation) => total + Number(operation.accounted_tokens ?? 0),
    0,
  );

  return {
    task: {
      id: task.id,
      state: task.state,
      errorCode: task.error_code,
      elapsedMs: Math.max(0, task.updated_at.getTime() - task.created_at.getTime()),
      modelCalls,
      toolCalls,
      tokensUsed,
      startedAt: task.created_at.toISOString(),
      completedAt: task.updated_at.toISOString(),
    },
    operations: operations.map((operation) => ({
      operationId: String(operation.operation_id),
      kind: String(operation.kind),
      name: String(operation.name),
      label: String(operation.name),
      state: String(operation.state),
      errorCode: operation.error_code == null ? null : String(operation.error_code),
      accountedTokens: Number(operation.accounted_tokens ?? 0),
      durationMs: Number(operation.duration_ms ?? 0),
      startedAt: operation.started_at ? new Date(operation.started_at).toISOString() : null,
      completedAt: operation.completed_at ? new Date(operation.completed_at).toISOString() : null,
    })),
    events: events.map((event) => ({
      sequence: String(event.sequence),
      kind: String(event.kind),
      payload: safeEventPayload(
        String(event.kind),
        (event.payload && typeof event.payload === "object" ? event.payload : {}) as Json,
      ),
      createdAt: new Date(event.created_at).toISOString(),
    })),
  };
}
