import { test, expect, type Page } from "@playwright/test";

const organizationId = "11111111-1111-4111-8111-111111111111";
const agentId = "22222222-2222-4222-8222-222222222222";
const configuration = {
  executionKind: "business", instructions: "Research current public information.",
  model: { provider: "openrouter", model: "nvidia/nemotron-3-super-120b-a12b:free", maxInputBytes: 16384, maxOutputTokens: 1024, maxDurationSeconds: 120 },
  sourceRevisionIds: [] as string[], connectedToolBindingIds: [] as string[], retrievalProfile: { kind: "lexical-v1" },
  tools: [] as string[], skillIds: [] as string[], memory: { enabled: false },
  capabilities: { delegation: { enabled: false }, sandbox: { enabled: false }, businessActions: { enabled: false },
    workflows: { enabled: false }, schedules: { enabled: false }, web: { enabled: false } },
};

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

// Simulated transport for the capability card's states and responsive layout.
test("web search capability: opt-in toggle and monthly usage at desktop, tablet and mobile widths", async ({ page }) => {
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session") return route.fulfill({ json: { account: { id: "owner", email: "owner@example.com", displayName: "Owner" }, organizations: [{ id: organizationId, name: "Acme", role: "owner" }] } });
    if (path === `/api/organizations/${organizationId}/agents/${agentId}`) return route.fulfill({ json: {
      agent: { id: agentId, name: "Researcher", draft: configuration, draftRevision: 1, updatedAt: "2026-11-24T00:00:00.000Z" },
      versions: [], deployments: [],
    } });
    if (path === `/api/organizations/${organizationId}/agents/summaries`) return route.fulfill({ json: { agents: [], nextCursor: null } });
    if (path === `/api/organizations/${organizationId}/knowledge/sources`) return route.fulfill({ json: { sources: [], imports: [] } });
    if (path === `/api/organizations/${organizationId}/conversations`) return route.fulfill({ json: { conversations: [], nextCursor: null } });
    if (path === `/api/organizations/${organizationId}/web-search/usage`) return route.fulfill({ json: {
      enabled: true, billingAvailable: true, plan: { key: "growth", name: "Growth" },
      periodStart: "2026-11-01", resetsAt: "2026-12-01T00:00:00.000Z", searches: 120, toolCalls: 200,
      cacheHits: 80, cacheHitRate: 0.4, limit: 500, remaining: 380,
    } });
    return route.fulfill({ status: 404, json: { error: { message: "Not found" } } });
  });

  await page.goto(`/app/agents/${agentId}?section=capabilities`);
  const card = page.getByRole("article").filter({ hasText: "Web search" });
  const toggle = card.getByRole("switch", { name: "Enable web search" });
  await expect(card).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(card.getByText(/searches this month/)).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(card.getByText(/120 of 500 searches this month/)).toBeVisible();
  await expect(card.getByText(/40% cached/)).toBeVisible();
  await noOverflow(page);

  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(card.getByText(/120 of 500 searches this month/)).toBeVisible();
  await noOverflow(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toggle).toBeChecked();
  await expect(card.getByText(/120 of 500 searches this month/)).toBeVisible();
  await noOverflow(page);
});

// Stored search results are the only source list the task view can render.
test("web sources list: stored citations render as clickable sources at desktop and mobile widths", async ({ page }) => {
  const taskId = "66666666-6666-4666-8666-666666666666";
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session") return route.fulfill({ json: { account: { id: "owner", email: "owner@example.com", displayName: "Owner" }, organizations: [{ id: organizationId, name: "Acme", role: "owner" }] } });
    if (path === `/api/organizations/${organizationId}/tasks/${taskId}`) return route.fulfill({ json: {
      task: { id: taskId, state: "completed", output: "Current answer [W1].", errorCode: null, conversationId: "conversation",
        versionId: "version", input: "Find current information", requestKey: "request" },
      webSources: [{ citation: "W1", title: "Example source", url: "https://example.test/source", snippet: "Stored source snippet", publishedAt: null, rank: 1 }],
      events: [], operations: [], children: [], resources: [], artifacts: [], actions: [], updates: [], canControl: false,
    } });
    if (path === `/api/organizations/${organizationId}/tasks/${taskId}/events`) return route.fulfill({ json: { events: [], nextCursor: null } });
    if (path === `/api/organizations/${organizationId}/agents/summaries`) return route.fulfill({ json: { agents: [], nextCursor: null } });
    if (path === `/api/organizations/${organizationId}/conversations`) return route.fulfill({ json: { conversations: [], nextCursor: null } });
    return route.fulfill({ status: 404, json: { error: { message: "Not found" } } });
  });

  await page.goto(`/app/tasks/${taskId}`);
  await page.getByText("Web sources", { exact: true }).click();
  const source = page.getByRole("link", { name: "Example source", exact: true });
  await expect(source).toHaveAttribute("href", "https://example.test/source");
  await expect(page.getByText("Stored source snippet", { exact: true })).toBeVisible();
  await expect(page.getByText("[W1]", { exact: true })).toBeVisible();
  await noOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(source).toBeVisible();
  await noOverflow(page);
});
