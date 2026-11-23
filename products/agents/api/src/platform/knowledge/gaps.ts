import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";

/** Rows older than this are pruned by the shared retention loop. */
export const KNOWLEDGE_GAP_RETENTION_DAYS = 180;

/**
 * Records a search that found no supported evidence.
 *
 * The digest always lands so operators can group repeats; the text is stored only when
 * AGENTS_KNOWLEDGE_GAP_TEXT is on, because it can contain customer phrasing.
 */
export async function recordKnowledgeGap(pool: Pool, input: {
  organizationId: string; agentId: string; taskId?: string; query: string; topScore: number | null;
}): Promise<void> {
  const digest = createHash("sha256").update(input.query).digest("hex");
  const text = process.env.AGENTS_KNOWLEDGE_GAP_TEXT === "1" ? input.query.slice(0, 1024) : null;
  await pool.query(`INSERT INTO agents_platform.knowledge_gaps(id,organization_id,agent_id,task_id,query_digest,query_text,top_score)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [randomUUID(), input.organizationId, input.agentId, input.taskId ?? null, digest, text, input.topScore]);
}

export async function pruneKnowledgeGaps(pool: Pool, days = KNOWLEDGE_GAP_RETENTION_DAYS): Promise<number> {
  const result = await pool.query(
    `DELETE FROM agents_platform.knowledge_gaps WHERE created_at < now() - ($1::int * interval '1 day')`, [days]);
  return result.rowCount ?? 0;
}
