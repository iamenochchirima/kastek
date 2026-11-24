import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { PlatformError } from "../../contracts/contracts";
import { requirePermission } from "../../platform/access";
import { agentsBillingClient, agentsBillingEnforcementEnabled } from "../billing/billing";

type Scope = { accountId: string; organizationId: string };

export interface WebSearchUsage {
  enabled: boolean;
  billingAvailable: boolean;
  plan: { key: string; name: string } | null;
  periodStart: string;
  resetsAt: string;
  searches: number;
  toolCalls: number;
  cacheHits: number;
  cacheHitRate: number;
  limit: number | null;
  remaining: number | null;
}

/** Read the current calendar-month web-search ledger and, when enforced, the plan allowance. */
export async function readWebSearchUsage(
  pool: Pool,
  organizationId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<WebSearchUsage> {
  const row = (await pool.query<{
    period_start: string; resets_at: Date; searches: number; tool_calls: number; cache_hits: number;
  }>(`SELECT date_trunc('month',now())::date::text AS period_start,
      date_trunc('month',now()) + interval '1 month' AS resets_at,
      coalesce(u.searches,0)::int AS searches, coalesce(u.tool_calls,0)::int AS tool_calls,
      coalesce(u.cache_hits,0)::int AS cache_hits
    FROM (SELECT 1) base
    LEFT JOIN agents_platform.web_search_usage u
      ON u.organization_id=$1 AND u.period_start=date_trunc('month',now())::date`, [organizationId])).rows[0]!;

  let enabled = true, billingAvailable = false, plan: WebSearchUsage["plan"] = null, limit: number | null = null;
  const client = agentsBillingClient(environment);
  if (agentsBillingEnforcementEnabled(environment)) {
    if (!client) throw new PlatformError("BILLING_UNAVAILABLE", 503, "Customer billing is not configured");
    try {
      const snapshot = await client.snapshot(organizationId);
      billingAvailable = true;
      enabled = snapshot.features["agents.feature.web_search"] === true;
      plan = snapshot.plan ? { key: snapshot.plan.key, name: snapshot.plan.name } : null;
      const raw = snapshot.limits["limit.web_search_monthly"] ?? snapshot.meters.web_search?.limit ?? null;
      const parsed = raw === null ? null : Number(raw);
      limit = parsed !== null && Number.isFinite(parsed) ? parsed : null;
    } catch (error) {
      if (error instanceof PlatformError) throw error;
      throw new PlatformError("BILLING_UNAVAILABLE", 503, error instanceof Error ? error.message : "Billing service is unavailable");
    }
  } else {
    billingAvailable = Boolean(client);
  }
  return {
    enabled, billingAvailable, plan,
    periodStart: row.period_start,
    resetsAt: new Date(row.resets_at).toISOString(),
    searches: row.searches, toolCalls: row.tool_calls, cacheHits: row.cache_hits,
    cacheHitRate: row.tool_calls ? Math.round((row.cache_hits / row.tool_calls) * 10_000) / 10_000 : 0,
    limit, remaining: limit === null ? null : Math.max(0, limit - row.searches),
  };
}

export function registerWebSearchRoutes(
  app: FastifyInstance,
  options: { pool: Pool; resolveScope(request: FastifyRequest): Promise<Scope> },
): void {
  app.get("/api/organizations/:organizationId/web-search/usage", async request => {
    const scope = await options.resolveScope(request);
    await requirePermission(options.pool, scope, "agents.read");
    return readWebSearchUsage(options.pool, scope.organizationId);
  });
}
