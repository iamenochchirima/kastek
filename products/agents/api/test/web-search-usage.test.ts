import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { registerWebSearchRoutes } from "../src/product/web-search/routes";
import { PlatformError } from "../src/contracts/contracts";
import { collectNativeMetrics } from "../src/observability/metrics";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
const billing = vi.hoisted(() => ({ enforced: false }));
vi.mock("../src/product/billing/billing", async original => {
  const actual = await original<typeof import("../src/product/billing/billing")>();
  return {
    ...actual,
    agentsBillingEnforcementEnabled: () => billing.enforced,
    agentsBillingClient: () => billing.enforced ? {
      snapshot: async () => ({
        features: { "agents.feature.web_search": true }, plan: { key: "growth", name: "Growth" },
        limits: { "limit.web_search_monthly": "500" }, meters: {},
      }),
    } : null,
  };
});

(databaseUrl ? describe : describe.skip)("web search usage endpoint", () => {
  let admin: Pool, pool: Pool, store: PlatformStore;
  const database = `agents_web_search_usage_${randomUUID().replaceAll("-", "")}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE DATABASE "${database}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${database}`;
    pool = new Pool({ connectionString: url.href });
    await setupPlatformSchema(pool);
    store = new PlatformStore(pool);
  });

  afterAll(async () => {
    billing.enforced = false;
    await pool?.end();
    if (admin) {
      await dropClosedTestDatabase(admin, database);
      await admin.end();
    }
  });

  async function fixture() {
    const account = await store.ensureAccount({ issuer: "https://usage.fixture.test", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const organization = await store.createOrganization(account.id, "Usage");
    const app = Fastify();
    registerWebSearchRoutes(app, { pool, resolveScope: async () => ({ accountId: account.id, organizationId: organization.id }) });
    app.setErrorHandler((error, _request, reply) => {
      const failure = error as PlatformError;
      reply.code(failure.statusCode ?? 500).send({ error: { code: failure.code, message: error.message } });
    });
    return { account, organization, app };
  }

  it("reports the current month, local counters and an unlimited local allowance", async () => {
    billing.enforced = false;
    const f = await fixture();
    const response = await f.app.inject({ url: `/api/organizations/${f.organization.id}/web-search/usage` });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ enabled: true, billingAvailable: false, plan: null, searches: 0, toolCalls: 0, cacheHits: 0,
      cacheHitRate: 0, limit: null, remaining: null });
  });

  it("reports plan entitlement, limit, remaining and cache hit rate", async () => {
    billing.enforced = true;
    const f = await fixture();
    await pool.query(`INSERT INTO agents_platform.web_search_usage(organization_id,period_start,searches,tool_calls,cache_hits)
      VALUES($1,date_trunc('month',now())::date,120,200,80)`, [f.organization.id]);
    const response = await f.app.inject({ url: `/api/organizations/${f.organization.id}/web-search/usage` });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ enabled: true, billingAvailable: true, plan: { key: "growth", name: "Growth" },
      searches: 120, toolCalls: 200, cacheHits: 80, cacheHitRate: 0.4, limit: 500, remaining: 380 });
    expect(response.json().resetsAt).toEqual(expect.any(String));
    const points = await collectNativeMetrics(pool, "test");
    expect(points.filter(point => point.name === "agents.web_search.monthly")).toEqual(expect.arrayContaining([
      { name: "agents.web_search.monthly", value: 120, attributes: { tenant: f.organization.id, kind: "searches" } },
      { name: "agents.web_search.monthly", value: 200, attributes: { tenant: f.organization.id, kind: "tool_calls" } },
      { name: "agents.web_search.monthly", value: 80, attributes: { tenant: f.organization.id, kind: "cache_hits" } },
    ]));
    billing.enforced = false;
  });
});
