import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultBusinessConfiguration } from "../src/contracts/contracts";
import type { Execution } from "../src/contracts/execution";
import { builtinToolEnabled } from "../src/capabilities/tool-definitions";
import { executeScheduleTool } from "../src/capabilities/schedule-tools";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("schedule agent tools", () => {
  let admin: Pool, pool: Pool, store: PlatformStore;
  const name = `agents_schedule_tools_${randomUUID().replaceAll("-", "")}`;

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

  async function fixture() {
    const account = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const org = await store.createOrganization(account.id, "Tools");
    const configuration = defaultBusinessConfiguration();
    configuration.capabilities.schedules = { enabled: true, maxActive: 10, taskKinds: ["agent_prompt", "unread_digest"] };
    const agent = await store.createAgent({ accountId: account.id, organizationId: org.id, name: "Assistant", configuration });
    const version = await store.createVersion({ accountId: account.id, organizationId: org.id, agentId: agent.id, expectedRevision: 1 });
    const execution = {
      task: { principal: { kind: "human", issuer: account.issuer, subject: account.subject }, organization_id: org.id, version_id: version.id },
      agentId: agent.id,
    } as unknown as Execution;
    return { account, org, agent, version, execution, scope: { accountId: account.id, organizationId: org.id } };
  }

  it("advertises schedule tools only when the capability is enabled", () => {
    const configuration = defaultBusinessConfiguration();
    expect(builtinToolEnabled(configuration, "schedule.list")).toBe(false);
    configuration.capabilities.schedules = { enabled: true, maxActive: 10, taskKinds: ["agent_prompt", "unread_digest"] };
    expect(builtinToolEnabled(configuration, "schedule.list")).toBe(true);
    expect(builtinToolEnabled(configuration, "schedule.create")).toBe(true);
  });

  it("creates, lists, reads, pauses, resumes, previews and revokes through the tool", async () => {
    const f = await fixture();
    const created = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.create", {
      name: "Morning digest",
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
    }) as { schedule: { id: string; revision: number; state: string } };
    expect(created.schedule).toMatchObject({ state: "active", revision: 1 });
    expect((await pool.query("SELECT created_by_agent_id,created_by_task_id FROM agents_platform.schedules WHERE id=$1", [created.schedule.id])).rows[0])
      .toEqual({ created_by_agent_id: f.agent.id, created_by_task_id: null });
    const listed = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.list", {}) as { schedules: Array<{ id: string }> };
    expect(listed.schedules.map((value) => value.id)).toContain(created.schedule.id);
    const read = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.get", { scheduleId: created.schedule.id }) as { schedule: { id: string } };
    expect(read.schedule.id).toBe(created.schedule.id);
    const paused = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.pause", { scheduleId: created.schedule.id }) as { schedule: { state: string; revision: number } };
    expect(paused.schedule).toMatchObject({ state: "paused", revision: 2 });
    const resumed = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.resume", { scheduleId: created.schedule.id }) as { schedule: { state: string; revision: number } };
    expect(resumed.schedule).toMatchObject({ state: "active", revision: 3 });
    const preview = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.preview", { scheduleId: created.schedule.id }) as { nextRuns: string[] };
    expect(preview.nextRuns).toHaveLength(3);
    const run = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.run_now", { scheduleId: created.schedule.id }) as { occurrence: { status: string } };
    expect(run.occurrence.status).toBe("completed");
    const skipped = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.skip_next", { scheduleId: created.schedule.id }) as { schedule: { nextOccurrenceAt: string | null } };
    expect(skipped.schedule.nextOccurrenceAt).toBeTruthy();
    const revoked = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.revoke", { scheduleId: created.schedule.id }) as { schedule: { state: string } };
    expect(revoked.schedule.state).toBe("revoked");
  });

  it("updates a schedule through the tool", async () => {
    const f = await fixture();
    const created = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.create", {
      name: "Morning digest",
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
    }) as { schedule: { id: string; revision: number } };
    const updated = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.update", { scheduleId: created.schedule.id, name: "Morning brief", rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "09:00" } }) as { schedule: { name: string; revision: number; rule: { localTime: string } } };
    expect(updated.schedule).toMatchObject({ name: "Morning brief", revision: 2 });
    expect(updated.schedule.rule.localTime).toBe("09:00");
  });

  it("does not expose another member's personal schedule", async () => {
    const f = await fixture();
    const created = await executeScheduleTool(pool, f.execution, randomUUID(), "schedule.create", {
      name: "Private digest",
      task: { kind: "unread_digest" },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
    }) as { schedule: { id: string } };
    const other = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "other@example.test", displayName: "Other" });
    await pool.query("INSERT INTO agents_platform.memberships(organization_id,account_id,role) VALUES($1,$2,'member')", [f.org.id, other.id]);
    const otherExecution = { task: { principal: { kind: "human", issuer: other.issuer, subject: other.subject }, organization_id: f.org.id, version_id: f.version.id }, agentId: f.agent.id } as unknown as Execution;
    await expect(executeScheduleTool(pool, otherExecution, randomUUID(), "schedule.get", { scheduleId: created.schedule.id })).rejects.toMatchObject({ code: "SCHEDULE_NOT_FOUND" });
    const listed = await executeScheduleTool(pool, otherExecution, randomUUID(), "schedule.list", {}) as { schedules: Array<{ id: string }> };
    expect(listed.schedules.map((value) => value.id)).not.toContain(created.schedule.id);
  });
});
