import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultBusinessConfiguration } from "../src/contracts/contracts";
import { contextGrantCeiling } from "../src/execution/models/settings";
import { operationsForConfiguration } from "../src/platform/access";
import { setupPlatformSchema } from "../src/composition/setup";
import { executeTool } from "../src/capabilities/tools";
import { EvidenceStore } from "../src/execution/context/evidence";
import { PlatformStore } from "../src/product/agents/store";
import { connectFixtureModel } from "./model-fixture";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("web search runtime", () => {
  let admin: Pool, pool: Pool, store: PlatformStore;
  const name = `agents_web_search_${randomUUID().replaceAll("-", "")}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    pool = new Pool({ connectionString: url.href });
    await setupPlatformSchema(pool);
    store = new PlatformStore(pool);
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await dropClosedTestDatabase(admin, name);
      await admin.end();
    }
  });

  it("executes web.search through the task tool path with the fake provider", async () => {
    const previous = process.env.AGENTS_WEB_SEARCH_PROVIDER;
    process.env.AGENTS_WEB_SEARCH_PROVIDER = "fake";
    try {
      const account = await store.ensureAccount({ issuer: "https://web-search.fixture.test", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
      const org = await store.createOrganization(account.id, "Web search");
      await connectFixtureModel(pool, account.id, org.id);
      const configuration = defaultBusinessConfiguration();
      configuration.capabilities.web = { enabled: true };
      const agent = await store.createAgent({ accountId: account.id, organizationId: org.id, name: "Researcher", configuration });
      const version = await store.createVersion({ accountId: account.id, organizationId: org.id, agentId: agent.id, expectedRevision: 1 });
      const authority = { product: "agents" as const, organizationId: org.id, resourceId: agent.id, callerClientId: "agents-execution",
        principal: { kind: "human" as const, issuer: account.issuer, subject: account.subject } };
      const grantId = randomUUID();
      await store.createGrant({ accountId: account.id, grant: {
        id: grantId, ...authority, versionId: version.id, operations: operationsForConfiguration(configuration),
        sourceRevisionIds: [], connectedToolBindingIds: [], maxInputBytes: configuration.model.maxInputBytes,
        maxOutputTokens: configuration.model.maxOutputTokens, maxContextTokens: contextGrantCeiling(configuration),
        expiresAt: new Date(Date.now() + 300_000).toISOString(), revokedAt: null,
      } });
      const { task } = await store.admitTask({ authority, versionId: version.id, grantId, requestKey: randomUUID(), input: "Find current information" });
      const output = await executeTool(pool, {} as never, task.id, randomUUID(), "web.search", JSON.stringify({ query: "agent schedules", limit: 2 })) as {
        provider: string; results: Array<{ title: string; url: string; citation: string }>;
      };
      expect(output.provider).toBe("fake");
      expect(output.results).toHaveLength(2);
      expect(output.results[0]).toMatchObject({ citation: "W1" });
      expect(output.results[0]!.url).toMatch(/^https:\/\/example\.test\//);
      const stored = (await pool.query(`SELECT citation_label AS citation,title,url,rank FROM agents_platform.web_search_results
        WHERE task_id=$1 AND organization_id=$2 ORDER BY rank`, [task.id, org.id])).rows;
      expect(stored).toEqual(output.results.map(result => ({ citation: result.citation, title: result.title, url: result.url, rank: result.rank })));
      expect((await pool.query("SELECT searches,tool_calls,cache_hits FROM agents_platform.web_search_usage WHERE organization_id=$1", [org.id])).rows[0])
        .toEqual({ searches: 1, tool_calls: 1, cache_hits: 0 });
      const evidence = new EvidenceStore(pool);
      expect(await evidence.validateCitations(task.id, "Grounded [W1] and [W2].")).toEqual([]);
      await expect(evidence.validateCitations(task.id, "Unsupported [W99].")).rejects.toMatchObject({ code: "CITATION_UNKNOWN" });
      const cachedOutput = await executeTool(pool, {} as never, task.id, randomUUID(), "web.search", JSON.stringify({ query: "agent schedules", limit: 2 })) as {
        provider: string; results: Array<{ citation: string }>;
      };
      expect(cachedOutput.results.map(result => result.citation)).toEqual(["W3", "W4"]);
      expect((await pool.query("SELECT searches,tool_calls,cache_hits FROM agents_platform.web_search_usage WHERE organization_id=$1", [org.id])).rows[0])
        .toEqual({ searches: 1, tool_calls: 2, cache_hits: 1 });
      expect((await pool.query("SELECT count(*)::int AS count FROM agents_platform.web_search_results WHERE task_id=$1", [task.id])).rows[0].count).toBe(4);

      const plainConfiguration = defaultBusinessConfiguration();
      const plainAgent = await store.createAgent({ accountId: account.id, organizationId: org.id, name: "No web", configuration: plainConfiguration });
      const plainVersion = await store.createVersion({ accountId: account.id, organizationId: org.id, agentId: plainAgent.id, expectedRevision: 1 });
      const plainAuthority = { ...authority, resourceId: plainAgent.id };
      const plainGrantId = randomUUID();
      await store.createGrant({ accountId: account.id, grant: {
        id: plainGrantId, ...plainAuthority, versionId: plainVersion.id, operations: operationsForConfiguration(plainConfiguration),
        sourceRevisionIds: [], connectedToolBindingIds: [], maxInputBytes: plainConfiguration.model.maxInputBytes,
        maxOutputTokens: plainConfiguration.model.maxOutputTokens, maxContextTokens: contextGrantCeiling(plainConfiguration),
        expiresAt: new Date(Date.now() + 300_000).toISOString(), revokedAt: null,
      } });
      const { task: plainTask } = await store.admitTask({ authority: plainAuthority, versionId: plainVersion.id, grantId: plainGrantId, requestKey: randomUUID(), input: "Try web search" });
      await expect(executeTool(pool, {} as never, plainTask.id, randomUUID(), "web.search", JSON.stringify({ query: "denied" })))
        .rejects.toMatchObject({ code: "TOOL_DENIED", statusCode: 403 });
    } finally {
      if (previous === undefined) delete process.env.AGENTS_WEB_SEARCH_PROVIDER;
      else process.env.AGENTS_WEB_SEARCH_PROVIDER = previous;
    }
  }, 30000);
});
