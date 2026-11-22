import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformError, defaultBusinessConfiguration } from "../src/contracts/contracts";
import { PlatformStore } from "../src/product/agents/store";
import { ReadState } from "../src/product/inbox/read-state";
import { NotificationService } from "../src/product/notifications/notifications";
import { ScheduleService } from "../src/product/schedules/schedules";
import { ScheduleRuntime } from "../src/product/schedules/schedule-runtime";
import { registerScheduleRoutes } from "../src/product/schedules/schedule-routes";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("schedule HTTP routes", () => {
  let admin: Pool, pool: Pool, store: PlatformStore, service: ScheduleService, runtime: ScheduleRuntime, app: ReturnType<typeof Fastify>;
  const name = `agents_schedule_http_${randomUUID().replaceAll("-", "")}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    pool = new Pool({ connectionString: url.href });
    await setupPlatformSchema(pool);
    store = new PlatformStore(pool);
    service = new ScheduleService(pool);
    runtime = new ScheduleRuntime(pool, new ReadState(pool), new NotificationService(pool));
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    if (admin) {
      await dropClosedTestDatabase(admin, name);
      await admin.end();
    }
  });

  async function fixture() {
    const account = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const org = await store.createOrganization(account.id, "HTTP schedules");
    const configuration = defaultBusinessConfiguration();
    configuration.capabilities.schedules = { enabled: true, maxActive: 10, taskKinds: ["unread_digest"] };
    const agent = await store.createAgent({ accountId: account.id, organizationId: org.id, name: "Assistant", configuration });
    const version = await store.createVersion({ accountId: account.id, organizationId: org.id, agentId: agent.id, expectedRevision: 1 });
    const scope = { accountId: account.id, organizationId: org.id };
    app = Fastify();
    app.setErrorHandler((error, _request, reply) => {
      const failure = error as PlatformError;
      reply.code(failure.statusCode ?? 400).send({ error: { code: failure.code ?? "BAD_REQUEST", message: error.message } });
    });
    registerScheduleRoutes(app, service, runtime, async () => scope);
    return { account, org, agent, version, scope };
  }

  function input(f: Awaited<ReturnType<typeof fixture>>) {
    return {
      name: "HTTP digest", scope: "member", agentId: f.agent.id, versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
    };
  }

  it("creates, previews, runs, pauses, resumes, revokes and toggles the workspace flag", async () => {
    const f = await fixture();
    const base = `/api/organizations/${f.org.id}/schedules`;
    const created = await app.inject({ method: "POST", url: base, payload: { operationId: randomUUID(), ...input(f) } });
    expect(created.statusCode).toBe(201);
    const schedule = created.json().schedule;
    expect(schedule).toMatchObject({ name: "HTTP digest", state: "active", revision: 1, task: { kind: "unread_digest", version: 1 } });

    const listed = await app.inject({ url: base });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().schedules.map((item: { id: string }) => item.id)).toEqual([schedule.id]);

    const rulePreview = await app.inject({ method: "POST", url: `${base}/rule-preview`, payload: { rule: input(f).rule } });
    expect(rulePreview.statusCode).toBe(200);
    expect(rulePreview.json().nextRuns).toHaveLength(3);

    const preview = await app.inject({ url: `${base}/${schedule.id}/preview` });
    expect(preview.json().nextRuns).toHaveLength(3);

    const run = await app.inject({ method: "POST", url: `${base}/${schedule.id}/run-now`, payload: {} });
    expect(run.statusCode).toBe(200);
    expect(run.json().occurrence.status).toBe("completed");
    expect((await app.inject({ url: `${base}/${schedule.id}/occurrences` })).json().occurrences).toHaveLength(1);

    const paused = await app.inject({ method: "POST", url: `${base}/${schedule.id}/pause`, payload: { operationId: randomUUID(), expectedRevision: 1 } });
    expect(paused.json().schedule).toMatchObject({ state: "paused", revision: 2 });
    const resumed = await app.inject({ method: "POST", url: `${base}/${schedule.id}/resume`, payload: { operationId: randomUUID(), expectedRevision: 2 } });
    expect(resumed.json().schedule).toMatchObject({ state: "active", revision: 3 });
    const revoked = await app.inject({ method: "POST", url: `${base}/${schedule.id}/revoke`, payload: { operationId: randomUUID(), expectedRevision: 3 } });
    expect(revoked.json().schedule).toMatchObject({ state: "revoked", revision: 4 });

    expect((await app.inject({ url: `${base}/settings` })).json()).toEqual({ enabled: true });
    const disabled = await app.inject({ method: "PUT", url: `${base}/settings`, payload: { enabled: false } });
    expect(disabled.json()).toEqual({ enabled: false });
    const rejected = await app.inject({ method: "POST", url: base, payload: { operationId: randomUUID(), ...input(f) } });
    expect(rejected.statusCode).toBe(403);
    expect(rejected.json().error.code).toBe("SCHEDULE_DISABLED");
  });
});
