import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { defaultBusinessConfiguration } from "../src/contracts/contracts";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { ScheduleService, scheduleTaskSchema } from "../src/product/schedules/schedules";
import { ScheduleRuntime } from "../src/product/schedules/schedule-runtime";
import { ReadState } from "../src/product/inbox/read-state";
import { NotificationService } from "../src/product/notifications/notifications";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("schedule service", () => {
  let admin: Pool, pool: Pool, store: PlatformStore, service: ScheduleService;
  const name = `agents_schedules_${randomUUID().replaceAll("-", "")}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    pool = new Pool({ connectionString: url.href });
    await setupPlatformSchema(pool);
    store = new PlatformStore(pool);
    service = new ScheduleService(pool);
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
    const org = await store.createOrganization(account.id, "Schedules");
    const configuration = defaultBusinessConfiguration();
    configuration.capabilities.schedules = { enabled: true, maxActive: 10, taskKinds: ["agent_prompt", "unread_digest", "workspace_digest"] };
    const agent = await store.createAgent({ accountId: account.id, organizationId: org.id, name: "Assistant", configuration });
    const version = await store.createVersion({ accountId: account.id, organizationId: org.id, agentId: agent.id, expectedRevision: 1 });
    return { account, org, agent, version, scope: { accountId: account.id, organizationId: org.id } };
  }

  function input(f: Awaited<ReturnType<typeof fixture>>, overrides: Record<string, unknown> = {}) {
    return {
      name: "Morning digest",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      ...overrides,
    };
  }

  it("accepts the three typed tasks and rejects an unknown kind", () => {
    for (const task of [{ kind: "agent_prompt", instruction: "Summarize the day" }, { kind: "unread_digest" }, { kind: "workspace_digest" }])
      expect(scheduleTaskSchema.safeParse(task).success).toBe(true);
    expect(scheduleTaskSchema.safeParse({ kind: "report" }).success).toBe(false);
  });

  it("creates a daily digest with a next run, preview and default 90-day expiry", async () => {
    const f = await fixture();
    const schedule = await service.create(f.scope, randomUUID(), input(f));
    expect(schedule).toMatchObject({ state: "active", revision: 1, scope: "member", maxOccurrencesPerDay: 1 });
    expect(schedule.nextOccurrenceAt).toBeTruthy();
    const days = (Date.parse(schedule.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);
    expect((await service.list(f.scope)).map((value) => value.id)).toEqual([schedule.id]);
    const preview = await service.preview(f.scope, schedule.id);
    expect(preview.nextRuns).toHaveLength(3);
    expect(preview.nextRuns.every((value) => Date.parse(value) > Date.now())).toBe(true);
    const draft = await service.previewRule(f.scope, { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "09:30" });
    expect(draft.nextRuns).toHaveLength(3);
    expect(new Intl.DateTimeFormat("en-ZA", { timeZone: "Africa/Johannesburg", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(draft.nextRuns[0]!)))
      .toBe("09:30");
  });

  it("replays the same create and rejects a conflicting replay", async () => {
    const f = await fixture();
    const operationId = randomUUID();
    const first = await service.create(f.scope, operationId, input(f));
    const replay = await service.create(f.scope, operationId, input(f));
    expect(replay.id).toBe(first.id);
    await expect(service.create(f.scope, operationId, input(f, { name: "Different" }))).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("pauses, resumes and revokes with revision fencing", async () => {
    const f = await fixture();
    const created = await service.create(f.scope, randomUUID(), input(f));
    const paused = await service.change(f.scope, created.id, randomUUID(), 1, "pause");
    expect(paused).toMatchObject({ state: "paused", revision: 2, nextOccurrenceAt: null });
    const resumed = await service.change(f.scope, created.id, randomUUID(), 2, "resume");
    expect(resumed.state).toBe("active");
    expect(resumed.nextOccurrenceAt).toBeTruthy();
    const revoked = await service.change(f.scope, created.id, randomUUID(), 3, "revoke");
    expect(revoked).toMatchObject({ state: "revoked", nextOccurrenceAt: null });
    await expect(service.change(f.scope, created.id, randomUUID(), 4, "pause")).rejects.toMatchObject({ code: "SCHEDULE_ACCESS_DENIED" });
  });

  it("rejects stale revisions and replayed mutations with different input", async () => {
    const f = await fixture();
    const created = await service.create(f.scope, randomUUID(), input(f));
    const operationId = randomUUID();
    const paused = await service.change(f.scope, created.id, operationId, 1, "pause");
    expect(await service.change(f.scope, created.id, operationId, 1, "pause")).toEqual(paused);
    await expect(service.change(f.scope, created.id, operationId, 1, "resume")).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(service.change(f.scope, created.id, randomUUID(), 1, "resume")).rejects.toMatchObject({ code: "SCHEDULE_REVISION_CONFLICT" });
  });

  it("skips the next occurrence and advances the rule idempotently", async () => {
    const f = await fixture();
    const created = await service.create(f.scope, randomUUID(), input(f));
    const operationId = randomUUID();
    const skipped = await service.skipNext(f.scope, created.id, operationId);
    expect(Date.parse(skipped.nextOccurrenceAt)).toBeGreaterThan(Date.parse(created.nextOccurrenceAt!));
    expect((await service.occurrences(f.scope, created.id))[0]).toMatchObject({ status: "skipped_stale", errorCode: "SCHEDULE_SKIPPED_BY_OWNER" });
    expect(await service.skipNext(f.scope, created.id, operationId)).toEqual(skipped);
  });

  it("rejects past once times, excessive expiry and short intervals", async () => {
    const f = await fixture();
    await expect(service.create(f.scope, randomUUID(), input(f, { rule: { kind: "once", at: new Date(Date.now() - 1000).toISOString() } }))).rejects.toMatchObject({ code: "SCHEDULE_INVALID" });
    await expect(service.create(f.scope, randomUUID(), input(f, { expiresAt: new Date(Date.now() + 366 * 86_400_000).toISOString() }))).rejects.toMatchObject({ code: "SCHEDULE_EXPIRY_INVALID" });
    await expect(service.create(f.scope, randomUUID(), input(f, { rule: { kind: "interval", anchor: new Date().toISOString(), everySeconds: 60 } }))).rejects.toBeInstanceOf(ZodError);
  });

  it("keeps personal schedules private and makes workspace schedules read-only for members", async () => {
    const f = await fixture();
    const personal = await service.create(f.scope, randomUUID(), input(f));
    const member = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "member@example.test", displayName: "Member" });
    await pool.query("INSERT INTO agents_platform.memberships(organization_id,account_id,role) VALUES($1,$2,'member')", [f.org.id, member.id]);
    const memberScope = { accountId: member.id, organizationId: f.org.id };
    expect((await service.list(memberScope)).map((value) => value.id)).not.toContain(personal.id);
    const workspace = await service.create(f.scope, randomUUID(), input(f, { scope: "workspace", name: "Team digest", task: { kind: "workspace_digest", maxItems: 20 } }));
    expect((await service.list(memberScope)).map((value) => value.id)).toContain(workspace.id);
    await expect(service.change(memberScope, workspace.id, randomUUID(), 1, "pause")).rejects.toMatchObject({ code: "SCHEDULE_ACCESS_DENIED" });
    await expect(service.create(memberScope, randomUUID(), input(f, { scope: "workspace", name: "Not allowed", task: { kind: "workspace_digest", maxItems: 20 } })))
      .rejects.toMatchObject({ code: "SCHEDULE_ACCESS_DENIED" });
  });

  it("honors the organization flag and owner-only settings", async () => {
    const f = await fixture();
    await service.setSettings(f.scope, { enabled: false });
    expect(await service.getSettings(f.scope)).toEqual({ enabled: false });
    await expect(service.create(f.scope, randomUUID(), input(f))).rejects.toMatchObject({ code: "SCHEDULE_DISABLED" });
    await service.setSettings(f.scope, { enabled: true });
    const schedule = await service.create(f.scope, randomUUID(), input(f));
    const runtime = new ScheduleRuntime(pool, new ReadState(pool), new NotificationService(pool));
    expect((await runtime.occur(schedule.id, 1, new Date())).status).toBe("completed");
    await service.setSettings(f.scope, { enabled: false });
    expect(await runtime.occur(schedule.id, 1, new Date(Date.now() + 60_000))).toBeNull();
    expect((await runtime.snapshot(schedule.id, 1))?.enabled).toBe(false);
    await service.setSettings(f.scope, { enabled: true });
    expect((await runtime.snapshot(schedule.id, 1))?.enabled).toBe(true);
    const member = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "member@example.test", displayName: "Member" });
    await pool.query("INSERT INTO agents_platform.memberships(organization_id,account_id,role) VALUES($1,$2,'member')", [f.org.id, member.id]);
    await expect(service.setSettings({ accountId: member.id, organizationId: f.org.id }, { enabled: true })).rejects.toMatchObject({ code: "SCHEDULE_ACCESS_DENIED" });
  });

  it("rate-limits schedule changes per member", async () => {
    const f = await fixture();
    await service.rateLimit(f.scope, 2);
    await service.rateLimit(f.scope, 2);
    await expect(service.rateLimit(f.scope, 2)).rejects.toMatchObject({ code: "SCHEDULE_RATE_LIMIT" });
  });

  it("caps active personal schedules", async () => {
    const f = await fixture();
    for (let index = 0; index < 10; index++) await service.create(f.scope, randomUUID(), input(f, { name: `Digest ${index}` }));
    await expect(service.create(f.scope, randomUUID(), input(f, { name: "Too many" }))).rejects.toMatchObject({ code: "SCHEDULE_LIMIT" });
  });

  it("requires a linked WhatsApp channel and an approved template", async () => {
    const f = await fixture();
    await expect(service.create(f.scope, randomUUID(), input(f, { delivery: { channels: ["whatsapp"] } })))
      .rejects.toMatchObject({ code: "SCHEDULE_DESTINATION_UNAVAILABLE", message: expect.stringContaining("Link WhatsApp") });
    const connection = randomUUID();
    await pool.query(`INSERT INTO agents_platform.channel_connections(id,organization_id,created_by,kind,name,asset_id,mode,state,revision,credential_revision)
      VALUES($1,$2,$3,'whatsapp','WhatsApp',$4,'cloud_api','active',1,0)`, [connection, f.org.id, f.account.id, `fixture-${connection}`]);
    await pool.query(`INSERT INTO agents_platform.member_channel_links(id,organization_id,account_id,connection_id,connection_revision,credential_revision,state,expires_at,sender_id,chat_id)
      VALUES($1,$2,$3,$4,1,0,'active',now()+interval '1 day','sender','chat')`, [randomUUID(), f.org.id, f.account.id, connection]);
    await expect(service.create(f.scope, randomUUID(), input(f, { delivery: { channels: ["whatsapp"] } })))
      .rejects.toMatchObject({ code: "SCHEDULE_DESTINATION_UNAVAILABLE", message: expect.stringContaining("template") });
    await pool.query(`INSERT INTO agents_platform.member_notification_templates(organization_id,connection_id,kind,name,language,parameters)
      VALUES($1,$2,'schedule_digest','schedule_digest_v1','en','["title","link"]')`, [f.org.id, connection]);
    expect(await service.create(f.scope, randomUUID(), input(f, { delivery: { channels: ["whatsapp"] } }))).toMatchObject({ state: "active" });
  });

  it("requires the schedules capability and an allowed task kind", async () => {
    const f = await fixture();
    const disabledAgent = await store.createAgent({ accountId: f.account.id, organizationId: f.org.id, name: "No schedules", configuration: defaultBusinessConfiguration() });
    const disabledVersion = await store.createVersion({ accountId: f.account.id, organizationId: f.org.id, agentId: disabledAgent.id, expectedRevision: 1 });
    await expect(service.create(f.scope, randomUUID(), input({ ...f, agent: disabledAgent, version: disabledVersion }))).rejects.toMatchObject({ code: "SCHEDULE_VERSION_DENIED" });
    const restricted = defaultBusinessConfiguration();
    restricted.capabilities.schedules = { enabled: true, maxActive: 10, taskKinds: ["agent_prompt"] };
    const restrictedAgent = await store.createAgent({ accountId: f.account.id, organizationId: f.org.id, name: "Prompts only", configuration: restricted });
    const restrictedVersion = await store.createVersion({ accountId: f.account.id, organizationId: f.org.id, agentId: restrictedAgent.id, expectedRevision: 1 });
    await expect(service.create(f.scope, randomUUID(), input({ ...f, agent: restrictedAgent, version: restrictedVersion }))).rejects.toMatchObject({ code: "SCHEDULE_TASK_DENIED" });
  });

  it("denies another workspace access to a personal schedule", async () => {
    const owner = await fixture();
    const created = await service.create(owner.scope, randomUUID(), input(owner));
    const other = await fixture();
    await expect(service.get(other.scope, created.id)).rejects.toMatchObject({ code: "SCHEDULE_NOT_FOUND" });
    await expect(service.change(other.scope, created.id, randomUUID(), 1, "pause")).rejects.toMatchObject({ code: "SCHEDULE_NOT_FOUND" });
  });

  it("rejects unlinked WhatsApp delivery and mismatched digest scopes", async () => {
    const f = await fixture();
    await expect(service.create(f.scope, randomUUID(), input(f, { delivery: { channels: ["whatsapp"] } }))).rejects.toMatchObject({ code: "SCHEDULE_DESTINATION_UNAVAILABLE" });
    await expect(service.create(f.scope, randomUUID(), input(f, { task: { kind: "workspace_digest" } }))).rejects.toMatchObject({ code: "SCHEDULE_INVALID" });
    await expect(service.create(f.scope, randomUUID(), input(f, { scope: "workspace", task: { kind: "unread_digest" } }))).rejects.toMatchObject({ code: "SCHEDULE_INVALID" });
  });
});
