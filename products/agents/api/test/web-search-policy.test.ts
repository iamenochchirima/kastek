import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

const billing = vi.hoisted(() => ({ feature: vi.fn(), limit: vi.fn(), client: vi.fn() }));
vi.mock("../src/product/billing/billing", async original => ({
  ...await original<typeof import("../src/product/billing/billing")>(),
  assertAgentsBillingFeature: billing.feature,
  assertAgentsBillingLimit: billing.limit,
  agentsBillingClient: billing.client,
}));

import { WebSearchService, type WebSearchProvider } from "../src/product/web-search/web-search";
import { subscribeWebSearchTelemetry, type WebSearchEvent } from "../src/observability/web-search-telemetry";
import { PlatformError } from "../src/contracts/contracts";

function pool(searches = 0, taskSearches = 0) {
  return { query: vi.fn(async (sql: string) => {
    if (sql.includes("SELECT count(*)::int AS count FROM agents_platform.operations")) return { rows: [{ count: taskSearches }] };
    if (sql.includes("SELECT searches")) return { rows: [{ searches }] };
    if (sql.includes("INSERT INTO agents_platform.web_search_usage")) return { rows: [{ searches: searches + 1 }] };
    return { rows: [] };
  }) } as unknown as Pool;
}
const context = { organizationId: randomUUID(), rootTaskId: randomUUID(), taskId: randomUUID(), operationId: randomUUID() };
const provider = (search = vi.fn(async () => [{ title: "Result", url: "https://example.test/", snippet: "Snippet" }])): WebSearchProvider => ({ name: "policy-fixture", search });

describe("web search subscription policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    billing.feature.mockResolvedValue(undefined);
    billing.limit.mockResolvedValue(undefined);
    billing.client.mockReturnValue(null);
  });

  it("checks the plan feature and monthly limit before calling the provider", async () => {
    const search = vi.fn(async () => [{ title: "Result", url: "https://example.test/", snippet: "Snippet" }]);
    await new WebSearchService(pool(4), provider(search)).search({ query: "policy success" }, context);
    expect(billing.feature).toHaveBeenCalledWith(expect.anything(), context.organizationId, "agents.feature.web_search");
    expect(billing.limit).toHaveBeenCalledWith(expect.anything(), context.organizationId, "limit.web_search_monthly", 4, 1);
    expect(search).toHaveBeenCalledOnce();
  });

  it("records outcomes without query or snippet text", async () => {
    const events: WebSearchEvent[] = [];
    const unsubscribe = subscribeWebSearchTelemetry(event => { events.push(event); });
    try {
      await new WebSearchService(pool(), provider()).search({ query: "private customer question", limit: 1 }, context);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ event: "web.search", outcome: "success", cacheHit: false, resultCount: 1 });
      expect(JSON.stringify(events[0])).not.toContain("private customer question");
      expect(JSON.stringify(events[0])).not.toContain("Snippet");
    } finally { unsubscribe(); }
  });

  it("records a structured failure without leaking the query", async () => {
    const events: WebSearchEvent[] = [];
    const unsubscribe = subscribeWebSearchTelemetry(event => { events.push(event); });
    try {
      billing.feature.mockRejectedValue(new PlatformError("BILLING_PLAN_REQUIRED", 403, "plan required"));
      await expect(new WebSearchService(pool(), provider()).search({ query: "secret query" }, context)).rejects.toMatchObject({ code: "BILLING_PLAN_REQUIRED" });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ event: "web.search", outcome: "failure", failureCode: "BILLING_PLAN_REQUIRED", resultCount: 0 });
      expect(JSON.stringify(events[0])).not.toContain("secret query");
    } finally { unsubscribe(); }
  });

  it("does not call the provider when the plan feature is missing", async () => {
    const search = vi.fn(async () => []);
    billing.feature.mockRejectedValue(new PlatformError("BILLING_PLAN_REQUIRED", 403, "plan required"));
    await expect(new WebSearchService(pool(), provider(search)).search({ query: "policy missing" }, context))
      .rejects.toMatchObject({ code: "BILLING_PLAN_REQUIRED", message: expect.stringContaining("Upgrade the plan") });
    expect(search).not.toHaveBeenCalled();
  });

  it("caps searches per task", async () => {
    const search = vi.fn(async () => []);
    await expect(new WebSearchService(pool(0, 6), provider(search)).search({ query: "task cap" }, context))
      .rejects.toMatchObject({ code: "WEB_SEARCH_LIMIT", statusCode: 429 });
    expect(search).not.toHaveBeenCalled();
  });

  it("does not call the provider when the monthly limit is reached", async () => {
    const search = vi.fn(async () => []);
    billing.limit.mockRejectedValue(new PlatformError("BILLING_LIMIT_REACHED", 403, "limit reached"));
    await expect(new WebSearchService(pool(500), provider(search)).search({ query: "policy limit" }, context))
      .rejects.toMatchObject({ code: "WEB_SEARCH_LIMIT", statusCode: 429, message: expect.stringContaining("Upgrade the plan") });
    expect(search).not.toHaveBeenCalled();
  });
});
