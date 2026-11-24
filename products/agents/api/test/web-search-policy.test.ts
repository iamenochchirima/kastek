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

function pool(searches = 0, taskSearches = 0) {
  return { query: vi.fn(async (sql: string) => {
    if (sql.includes("SELECT count(*)::int AS count FROM agents_platform.operations")) return { rows: [{ count: taskSearches }] };
    if (sql.includes("SELECT searches")) return { rows: [{ searches }] };
    if (sql.includes("INSERT INTO agents_platform.web_search_usage")) return { rows: [{ searches: searches + 1 }] };
    return { rows: [] };
  }) } as unknown as Pool;
}
const context = { organizationId: "org", rootTaskId: "root", taskId: "task", operationId: "operation" };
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
    expect(billing.feature).toHaveBeenCalledWith(expect.anything(), "org", "web_search");
    expect(billing.limit).toHaveBeenCalledWith(expect.anything(), "org", "limit.web_search_monthly", 4, 1);
    expect(search).toHaveBeenCalledOnce();
  });

  it("does not call the provider when the plan feature is missing", async () => {
    const search = vi.fn(async () => []);
    billing.feature.mockRejectedValue(Object.assign(new Error("plan required"), { code: "BILLING_PLAN_REQUIRED" }));
    await expect(new WebSearchService(pool(), provider(search)).search({ query: "policy missing" }, context))
      .rejects.toMatchObject({ code: "BILLING_PLAN_REQUIRED" });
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
    billing.limit.mockRejectedValue(Object.assign(new Error("limit reached"), { code: "BILLING_LIMIT_REACHED" }));
    await expect(new WebSearchService(pool(500), provider(search)).search({ query: "policy limit" }, context))
      .rejects.toMatchObject({ code: "BILLING_LIMIT_REACHED" });
    expect(search).not.toHaveBeenCalled();
  });
});
