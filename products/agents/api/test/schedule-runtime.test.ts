import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PlatformError, defaultBusinessConfiguration } from "../src/contracts/contracts";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { ReadState } from "../src/product/inbox/read-state";
import { NotificationService } from "../src/product/notifications/notifications";
import { ScheduleRuntime, expireSchedules } from "../src/product/schedules/schedule-runtime";
import { ScheduleService } from "../src/product/schedules/schedules";
import { taskKindDefinition } from "../src/product/schedules/task-kinds";
import { connectFixtureModel } from "./model-fixture";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("schedule runtime digest", () => {
  let admin: Pool, pool: Pool, store: PlatformStore, schedules: ScheduleService, runtime: ScheduleRuntime, readState: ReadState, notifications: NotificationService;
  const name = `agents_schedule_runtime_${randomUUID().replaceAll("-", "")}`;
  const previousModelPolicy = process.env.AGENTS_MODEL_POLICY_JSON;

  beforeAll(async () => {
    process.env.AGENTS_MODEL_POLICY_JSON = JSON.stringify({ ...JSON.parse(previousModelPolicy ?? "{}"), maxRootTokens: 32000, maxInputTokens: 8192, maxOutputTokens: 4096, compactAtTokens: 6144 });
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    pool = new Pool({ connectionString: url.href });
    await setupPlatformSchema(pool);
    store = new PlatformStore(pool);
    readState = new ReadState(pool);
    notifications = new NotificationService(pool);
    schedules = new ScheduleService(pool);
    runtime = new ScheduleRuntime(pool, readState, notifications);
  });

  afterAll(async () => {
    if (previousModelPolicy === undefined) delete process.env.AGENTS_MODEL_POLICY_JSON;
    else process.env.AGENTS_MODEL_POLICY_JSON = previousModelPolicy;
    await pool?.end();
    if (admin) {
      await dropClosedTestDatabase(admin, name);
      await admin.end();
    }
  });

  async function fixture() {
    const account = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const org = await store.createOrganization(account.id, "Runtime");
    const configuration = defaultBusinessConfiguration();
    configuration.capabilities.schedules = { enabled: true, maxActive: 10, taskKinds: ["agent_prompt", "unread_digest", "workspace_digest"] };
    const agent = await store.createAgent({ accountId: account.id, organizationId: org.id, name: "Assistant", configuration });
    const version = await store.createVersion({ accountId: account.id, organizationId: org.id, agentId: agent.id, expectedRevision: 1 });
    const deployment = randomUUID();
    await pool.query(`INSERT INTO agents_platform.website_deployments(id,organization_id,agent_id,version_id,allowed_origins,published_by)
      VALUES($1,$2,$3,$4,$5::jsonb,$6)`, [deployment, org.id, agent.id, version.id, JSON.stringify(["https://example.com"]), account.id]);
    const scope = { accountId: account.id, organizationId: org.id };
    const schedule = await schedules.create(scope, randomUUID(), {
      name: "Morning digest",
      scope: "member",
      agentId: agent.id,
      versionId: version.id,
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 20,
    });
    return { account, org, agent, version, deployment, scope, schedule };
  }

  async function visitorMessage(f: Awaited<ReturnType<typeof fixture>>, body: string, createdAt?: string) {
    const session = randomUUID();
    await pool.query("INSERT INTO agents_platform.website_sessions(id,deployment_id,token_hash,origin) VALUES($1,$2,$3,$4)",
      [session, f.deployment, createHash("sha256").update(randomUUID()).digest("hex"), "https://example.com"]);
    const conversation = randomUUID();
    await pool.query(`INSERT INTO agents_platform.customer_conversations(id,organization_id,deployment_id,agent_id,version_id,session_id,next_sequence)
      VALUES($1,$2,$3,$4,$5,$6,2)`, [conversation, f.org.id, f.deployment, f.agent.id, f.version.id, session]);
    await pool.query(`INSERT INTO agents_platform.customer_messages(id,conversation_id,sequence,author_kind,body,request_key,request_digest,ownership_generation,created_at)
      VALUES($1,$2,1,'visitor',$3,$4,$5,1,$6)`,
      [randomUUID(), conversation, body, randomUUID(), createHash("sha256").update(randomUUID()).digest("hex"), createdAt ?? new Date().toISOString()]);
    return conversation;
  }

  it("creates one in-app digest notification and leaves the conversation unread", async () => {
    const f = await fixture();
    const conversation = await visitorMessage(f, "Hello from the website");
    const occurrence = await runtime.occur(f.schedule.id, 1, new Date());
    expect(occurrence.status).toBe("completed");
    expect(occurrence.notification_id).toBeTruthy();
    const list = await notifications.list(f.scope);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ state: "delivered", kind: "schedule_digest" });
    expect(list[0].data.conversations).toHaveLength(1);
    expect(list[0].data.conversations[0]).toMatchObject({ id: conversation, unreadCount: 1 });
    expect((await readState.unreadCount(f.scope)).unread).toBe(1);
    await notifications.acknowledge(f.scope, list[0].id);
    expect((await readState.unreadCount(f.scope)).unread).toBe(1);
  });

  it("applies member notification preferences to a digest", async () => {
    const f = await fixture();
    await notifications.putPreferences(f.scope, { channels: ["in_app"], fallbackOrder: ["in_app"], timeZone: "UTC" });
    const emailOnly = await schedules.create(f.scope, randomUUID(), {
      name: "Email digest",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["email"] },
      maxOccurrencesPerDay: 20,
    });
    await visitorMessage(f, "Preference checked");
    expect((await runtime.occur(emailOnly.id, 1, new Date())).status).toBe("completed");
    const list = await notifications.list(f.scope);
    expect(list[0].channelsRequested).toEqual(["in_app"]);
  });

  it("marks read through the conversation sequence and sends nothing on a quiet run", async () => {
    const f = await fixture();
    const conversation = await visitorMessage(f, "First");
    await runtime.occur(f.schedule.id, 1, new Date());
    await readState.markRead(f.scope, conversation, 1);
    expect((await readState.unreadCount(f.scope)).unread).toBe(0);
    const second = await runtime.occur(f.schedule.id, 1, new Date(Date.now() + 1000));
    expect(second.status).toBe("completed");
    expect(second.notification_id).toBeNull();
    expect(await notifications.list(f.scope)).toHaveLength(1);
  });

  it("excludes messages before the membership read epoch", async () => {
    const f = await fixture();
    await visitorMessage(f, "Old message", new Date(Date.now() - 86_400_000).toISOString());
    expect((await readState.unreadCount(f.scope)).unread).toBe(0);
    const occurrence = await runtime.occur(f.schedule.id, 1, new Date());
    expect(occurrence.status).toBe("completed");
    expect(occurrence.notification_id).toBeNull();
  });

  it("returns the existing occurrence and one notification for a repeated occurrence key", async () => {
    const f = await fixture();
    await visitorMessage(f, "Only once");
    const at = new Date();
    const first = await runtime.occur(f.schedule.id, 1, at);
    const second = await runtime.occur(f.schedule.id, 1, at);
    expect(second.id).toBe(first.id);
    expect(await notifications.list(f.scope)).toHaveLength(1);
  });

  it("expires schedules past their expiry instant", async () => {
    const f = await fixture();
    const short = await schedules.create(f.scope, randomUUID(), {
      name: "Short lived",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 1,
      expiresAt: new Date(Date.now() + 150).toISOString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await expireSchedules(pool)).toBeGreaterThanOrEqual(1);
    expect((await pool.query("SELECT state,next_occurrence_at FROM agents_platform.schedules WHERE id=$1", [short.id])).rows[0])
      .toEqual({ state: "expired", next_occurrence_at: null });
  });

  it("counts only visitor messages and keeps read state per member", async () => {
    const f = await fixture();
    const member = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "member@example.test", displayName: "Member" });
    await pool.query("INSERT INTO agents_platform.memberships(organization_id,account_id,role) VALUES($1,$2,'member')", [f.org.id, member.id]);
    const memberScope = { accountId: member.id, organizationId: f.org.id };
    const conversation = await visitorMessage(f, "Visitor message");
    await pool.query(`INSERT INTO agents_platform.customer_messages(id,conversation_id,sequence,author_kind,body,request_key,request_digest,ownership_generation)
      VALUES($1,$2,2,'assistant','Assistant reply',$3,$4,1)`, [randomUUID(), conversation, randomUUID(), createHash("sha256").update(randomUUID()).digest("hex")]);
    await pool.query("UPDATE agents_platform.customer_conversations SET next_sequence=3 WHERE id=$1", [conversation]);
    const digest = await readState.digest(f.scope, { maxItems: 20, includePreviews: false });
    expect(digest.totalUnread).toBe(1);
    expect(digest.conversations[0]).toMatchObject({ id: conversation, unreadCount: 1 });
    await readState.markRead(f.scope, conversation, 2);
    expect((await readState.unreadCount(f.scope)).unread).toBe(0);
    expect((await readState.unreadCount(memberScope)).unread).toBe(1);
    expect((await readState.digest(f.scope, { maxItems: 20, includePreviews: false })).totalUnread).toBe(0);
    expect((await readState.digest(memberScope, { maxItems: 20, includePreviews: false })).totalUnread).toBe(1);
  });

  it("marks every conversation read for the acting member", async () => {
    const f = await fixture();
    await visitorMessage(f, "One");
    await visitorMessage(f, "Two");
    expect((await readState.unreadCount(f.scope)).unread).toBe(2);
    expect(await readState.markAllRead(f.scope)).toEqual({ updated: 2 });
    expect((await readState.unreadCount(f.scope)).unread).toBe(0);
    const digest = await readState.digest(f.scope, { maxItems: 20, includePreviews: false });
    expect(digest.totalUnread).toBe(0);
  });

  it("delivers a workspace attention digest to the workspace feed", async () => {
    const f = await fixture();
    const conversation = await visitorMessage(f, "I need help");
    await pool.query("UPDATE agents_platform.customer_conversations SET state='handoff_pending' WHERE id=$1", [conversation]);
    const workspace = await schedules.create(f.scope, randomUUID(), {
      name: "Team attention",
      scope: "workspace",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "workspace_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app", "email"] },
      maxOccurrencesPerDay: 20,
    });
    const occurrence = await runtime.occur(workspace.id, 1, new Date());
    expect(occurrence.status).toBe("completed");
    expect(occurrence.notification_id).toBeTruthy();
    const member = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "member@example.test", displayName: "Member" });
    await pool.query("INSERT INTO agents_platform.memberships(organization_id,account_id,role) VALUES($1,$2,'member')", [f.org.id, member.id]);
    const list = await notifications.list({ accountId: member.id, organizationId: f.org.id });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ audienceKind: "workspace", title: "1 conversation needs attention" });
    expect(list[0].data.conversations[0]).toMatchObject({ id: conversation });
    const adminList = await notifications.list(f.scope);
    expect(adminList.find((item) => item.audienceKind === "member")).toMatchObject({ channelsRequested: ["email"], state: "pending" });
    await notifications.acknowledge({ accountId: member.id, organizationId: f.org.id }, list[0].id);
    expect((await notifications.list({ accountId: member.id, organizationId: f.org.id }))[0].acknowledgedByMe).toBe(true);
  });

  it("previews a digest without creating an occurrence or notification", async () => {
    const f = await fixture();
    await visitorMessage(f, "Hello");
    const preview = await runtime.dryRun(f.schedule.id) as { supported: boolean; taskKind: string; result: { totalUnread: number; conversations: unknown[] }; wouldNotify: boolean };
    expect(preview).toMatchObject({ supported: true, taskKind: "unread_digest", wouldNotify: true });
    expect(preview.result.totalUnread).toBe(1);
    expect(preview.result.conversations).toHaveLength(1);
    expect(await notifications.list(f.scope)).toHaveLength(0);
    expect((await pool.query("SELECT count(*) FROM agents_platform.schedule_occurrences WHERE schedule_id=$1", [f.schedule.id])).rows[0].count).toBe("0");
  });

  it("blocks a removed owner and a deleted agent version", async () => {
    const removed = await fixture();
    await pool.query("UPDATE agents_platform.memberships SET revoked_at=now() WHERE organization_id=$1 AND account_id=$2", [removed.org.id, removed.account.id]);
    expect(await runtime.occur(removed.schedule.id, 1, new Date())).toBeNull();
    expect((await pool.query("SELECT state,auto_paused_reason FROM agents_platform.schedules WHERE id=$1", [removed.schedule.id])).rows[0]).toEqual({ state: "paused", auto_paused_reason: "member_removed" });
    const deleted = await fixture();
    await pool.query("UPDATE agents_platform.agents SET deleted_at=now() WHERE id=$1", [deleted.agent.id]);
    expect(await runtime.occur(deleted.schedule.id, 1, new Date())).toMatchObject({ status: "blocked_authority", error_code: "SCHEDULE_VERSION_DENIED" });
    expect((await pool.query("SELECT state,auto_paused_reason FROM agents_platform.schedules WHERE id=$1", [deleted.schedule.id])).rows[0]).toEqual({ state: "paused", auto_paused_reason: "version_unavailable" });
  });

  it("pauses a workspace schedule when its admin loses the role", async () => {
    const f = await fixture();
    const workspace = await schedules.create(f.scope, randomUUID(), {
      name: "Team attention",
      scope: "workspace",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "workspace_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 20,
    });
    await pool.query("UPDATE agents_platform.memberships SET role='member' WHERE organization_id=$1 AND account_id=$2", [f.org.id, f.account.id]);
    expect(await runtime.occur(workspace.id, 1, new Date())).toMatchObject({ status: "blocked_authority", error_code: "SCHEDULE_AUTHORITY_DENIED" });
    expect((await pool.query("SELECT state,auto_paused_reason FROM agents_platform.schedules WHERE id=$1", [workspace.id])).rows[0]).toEqual({ state: "paused", auto_paused_reason: "authority_lost" });
  });

  it("fences an old revision and does not run an expired schedule", async () => {
    const f = await fixture();
    expect(await runtime.occur(f.schedule.id, 999, new Date())).toBeNull();
    const expiring = await schedules.create(f.scope, randomUUID(), {
      name: "Expiring",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 20,
      expiresAt: new Date(Date.now() + 100).toISOString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await runtime.occur(expiring.id, 1, new Date())).toBeNull();
  });

  it("pauses after five consecutive digest failures and sends one incident and one terminal notice", async () => {
    const f = await fixture();
    let fail = true;
    const original = readState.digest.bind(readState);
    const flaky = Object.create(readState) as ReadState;
    flaky.digest = (async (...args: Parameters<ReadState["digest"]>) => {
      if (fail) throw new PlatformError("DIGEST_UNAVAILABLE", 503, "Digest unavailable");
      return original(...args);
    }) as ReadState["digest"];
    const flakyRuntime = new ScheduleRuntime(pool, flaky, notifications);
    const start = Date.now();
    for (let index = 0; index < 5; index++) {
      const occurrence = await flakyRuntime.occur(f.schedule.id, 1, new Date(start + index * 60_000));
      expect(occurrence).toMatchObject({ status: "failed", error_code: "DIGEST_UNAVAILABLE" });
    }
    expect((await pool.query("SELECT state,auto_paused_reason,failure_streak FROM agents_platform.schedules WHERE id=$1", [f.schedule.id])).rows[0])
      .toEqual({ state: "paused", auto_paused_reason: "repeated_failures", failure_streak: 5 });
    const failures = (await notifications.list(f.scope)).filter((item) => item.kind === "schedule_failure");
    expect(failures.map((item) => item.title).sort()).toEqual(["Schedule needs attention", "Schedule paused after repeated failures"]);
    expect(await flakyRuntime.occur(f.schedule.id, 1, new Date(start + 600_000))).toBeNull();
  });

  it("resets the failure streak on the next completed run", async () => {
    const f = await fixture();
    let fail = true;
    const original = readState.digest.bind(readState);
    const flaky = Object.create(readState) as ReadState;
    flaky.digest = (async (...args: Parameters<ReadState["digest"]>) => {
      if (fail) throw new PlatformError("DIGEST_UNAVAILABLE", 503, "Digest unavailable");
      return original(...args);
    }) as ReadState["digest"];
    const flakyRuntime = new ScheduleRuntime(pool, flaky, notifications);
    const start = Date.now();
    expect((await flakyRuntime.occur(f.schedule.id, 1, new Date(start))).status).toBe("failed");
    expect((await pool.query("SELECT failure_streak,failure_incident_key FROM agents_platform.schedules WHERE id=$1", [f.schedule.id])).rows[0])
      .toMatchObject({ failure_streak: 1 });
    fail = false;
    await visitorMessage(f, "Unread after recovery");
    expect((await flakyRuntime.occur(f.schedule.id, 1, new Date(start + 60_000))).status).toBe("completed");
    expect((await pool.query("SELECT state,failure_streak,failure_incident_key FROM agents_platform.schedules WHERE id=$1", [f.schedule.id])).rows[0])
      .toEqual({ state: "active", failure_streak: 0, failure_incident_key: null });
  });

  it("retries a transient digest failure and does not retry an authority failure", async () => {
    const f = await fixture();
    await visitorMessage(f, "Retry me");
    let calls = 0;
    const original = readState.digest.bind(readState);
    const flaky = Object.create(readState) as ReadState;
    flaky.digest = (async (...args: Parameters<ReadState["digest"]>) => {
      calls++;
      if (calls <= 2) throw new PlatformError("DIGEST_TEMPORARY", 503, "Temporarily unavailable");
      return original(...args);
    }) as ReadState["digest"];
    const retrying = new ScheduleRuntime(pool, flaky, notifications);
    const occurrence = await retrying.occur(f.schedule.id, 1, new Date());
    expect(occurrence.status).toBe("completed");
    expect(calls).toBe(3);

    const f2 = await fixture();
    let deniedCalls = 0;
    const denied = Object.create(readState) as ReadState;
    denied.digest = (async () => { deniedCalls++; throw new PlatformError("DIGEST_DENIED", 403, "Denied"); }) as ReadState["digest"];
    const failed = await new ScheduleRuntime(pool, denied, notifications).occur(f2.schedule.id, 1, new Date());
    expect(failed).toMatchObject({ status: "failed", error_code: "DIGEST_DENIED", result: { failureClass: "authority", attempts: 1 } });
    expect(deniedCalls).toBe(1);
  });

  it("does not count a daily-limit block as a failure", async () => {
    const f = await fixture();
    const limited = await schedules.create(f.scope, randomUUID(), {
      name: "Limited",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 20 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 1,
    });
    const start = Date.now();
    expect((await runtime.occur(limited.id, 1, new Date(start))).status).toBe("completed");
    expect((await runtime.occur(limited.id, 1, new Date(start + 60_000))).status).toBe("blocked_limit");
    expect((await pool.query("SELECT failure_streak FROM agents_platform.schedules WHERE id=$1", [limited.id])).rows[0].failure_streak).toBe(0);
  });

  async function promptSchedule(f: Awaited<ReturnType<typeof fixture>>, name = "Agent task") {
    return schedules.create(f.scope, randomUUID(), {
      name,
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "agent_prompt", instruction: "Summarize the day" },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 20,
    });
  }

  it("settles an accepted agent task and resets the failure streak", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const prompt = await promptSchedule(f);
    await pool.query("UPDATE agents_platform.schedules SET failure_streak=3,failure_incident_key='old' WHERE id=$1", [prompt.id]);
    const occurrence = await runtime.occur(prompt.id, 1, new Date());
    expect(occurrence.status).toBe("accepted");
    await pool.query("UPDATE agents_platform.tasks SET state='completed',output='done' WHERE id=$1", [occurrence.task_id]);
    expect(await runtime.reconcileOutcomes()).toBe(1);
    const row = (await pool.query("SELECT status,completed_at,error_code,result FROM agents_platform.schedule_occurrences WHERE id=$1", [occurrence.id])).rows[0];
    expect(row).toMatchObject({ status: "completed", error_code: null, result: { taskId: occurrence.task_id, taskState: "completed" } });
    expect(row.completed_at).toBeTruthy();
    expect((await pool.query("SELECT failure_streak,failure_incident_key FROM agents_platform.schedules WHERE id=$1", [prompt.id])).rows[0])
      .toEqual({ failure_streak: 0, failure_incident_key: null });
    expect(await runtime.reconcileOutcomes()).toBe(0);
  });

  it("blocks and pauses after the pinned model grant is revoked", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const prompt = await promptSchedule(f, "Revoked model grant");
    const routes = (await pool.query("SELECT routes FROM agents_platform.schedule_model_routes WHERE schedule_id=$1 AND revision=1", [prompt.id])).rows[0].routes;
    await pool.query("UPDATE agents_platform.model_provider_use_grants SET state='revoked' WHERE id=$1", [routes.primary.binding.useGrantId]);
    const start = Date.now();
    for (let index = 0; index < 5; index++) {
      expect(await runtime.occur(prompt.id, 1, new Date(start + index * 60_000)))
        .toMatchObject({ status: "blocked_authority", error_code: "MODEL_CONNECTION_CHANGED" });
    }
    expect((await pool.query("SELECT state,auto_paused_reason,failure_streak FROM agents_platform.schedules WHERE id=$1", [prompt.id])).rows[0])
      .toEqual({ state: "paused", auto_paused_reason: "repeated_failures", failure_streak: 5 });
  });

  it("skips an overlapping run until the accepted task settles", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const prompt = await promptSchedule(f, "Overlap task");
    const start = Date.now();
    const first = await runtime.occur(prompt.id, 1, new Date(start));
    expect(first.status).toBe("accepted");
    expect((await runtime.occur(prompt.id, 1, new Date(start + 60_000))).status).toBe("skipped_overlap");
    await pool.query("UPDATE agents_platform.tasks SET state='completed' WHERE id=$1", [first.task_id]);
    await runtime.reconcileOutcomes();
    expect((await runtime.occur(prompt.id, 1, new Date(start + 120_000))).status).toBe("accepted");
  });

  it("covers every task kind through preview, dry run and occurrence", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    await visitorMessage(f, "Contract message");
    const kinds = [
      { task: { kind: "unread_digest", maxItems: 20 }, scope: "member" as const, expected: "completed" },
      { task: { kind: "workspace_digest", maxItems: 20 }, scope: "workspace" as const, expected: "completed" },
      { task: { kind: "agent_prompt", instruction: "Contract run" }, scope: "member" as const, expected: "accepted" },
    ];
    for (const [index, item] of kinds.entries()) {
      const schedule = await schedules.create(f.scope, randomUUID(), {
        name: `Contract ${item.task.kind}`, scope: item.scope, agentId: f.agent.id, versionId: f.version.id,
        task: item.task, rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
        delivery: { channels: ["in_app"] }, maxOccurrencesPerDay: 20,
      });
      expect((await schedules.preview(f.scope, schedule.id)).nextRuns).toHaveLength(3);
      const dryRun = await runtime.dryRun(schedule.id) as { supported: boolean };
      expect(dryRun.supported).toBe(item.task.kind !== "agent_prompt");
      const occurrence = await runtime.occur(schedule.id, 1, new Date(Date.now() + index * 60_000));
      expect(occurrence.status).toBe(item.expected);
      const definition = taskKindDefinition(item.task.kind);
      expect(definition.schema.safeParse(item.task).success).toBe(true);
      expect(definition.output.safeParse(occurrence.result).success).toBe(true);
      expect(definition.authority).toMatchObject({ model: item.task.kind === "agent_prompt" });
      expect(definition.noOp({ noChange: true })).toBe(item.task.kind !== "agent_prompt");
      expect(definition.render({ name: schedule.name, organizationId: f.org.id,
        result: item.task.kind === "agent_prompt" ? { taskId: occurrence.task_id! } : { totalUnread: 1, truncated: false, conversations: [] } }).link)
        .toMatch(item.task.kind === "agent_prompt" ? /\/tasks$/ : /\/inbox$/);
    }
  });

  it("records a stale catch-up skip and schedules the next future run", async () => {
    const f = await fixture();
    const stale = await runtime.skipStale(f.schedule.id, 1, new Date(Date.now() - 48 * 3_600_000));
    expect(stale).toMatchObject({ status: "skipped_stale", error_code: "SCHEDULE_CATCH_UP_STALE" });
    expect((await pool.query("SELECT state,failure_streak,next_occurrence_at FROM agents_platform.schedules WHERE id=$1", [f.schedule.id])).rows[0])
      .toMatchObject({ state: "active", failure_streak: 0 });
    expect((await pool.query("SELECT next_occurrence_at FROM agents_platform.schedules WHERE id=$1", [f.schedule.id])).rows[0].next_occurrence_at.getTime())
      .toBeGreaterThan(Date.now());
  });

  it("records coalesced occurrences", async () => {
    const f = await fixture();
    expect((await runtime.occur(f.schedule.id, 1, new Date(), 2)).coalesced_count).toBe(2);
  });

  it("completes a one-shot schedule after its task settles", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const once = await schedules.create(f.scope, randomUUID(), {
      name: "One shot",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "agent_prompt", instruction: "Run once" },
      rule: { kind: "once", at: new Date(Date.now() + 60_000).toISOString() },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 1,
    });
    const occurrence = await runtime.occur(once.id, 1, new Date());
    expect(occurrence.status).toBe("accepted");
    await pool.query("UPDATE agents_platform.tasks SET state='completed' WHERE id=$1", [occurrence.task_id]);
    await runtime.reconcileOutcomes();
    expect((await pool.query("SELECT state,next_occurrence_at FROM agents_platform.schedules WHERE id=$1", [once.id])).rows[0])
      .toEqual({ state: "completed", next_occurrence_at: null });
    expect((await pool.query("SELECT status FROM agents_platform.schedule_occurrences WHERE id=$1", [occurrence.id])).rows[0].status).toBe("completed");
  });

  it("counts settled task failures toward auto-pause", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const prompt = await promptSchedule(f, "Failing agent task");
    const start = Date.now();
    for (let index = 0; index < 5; index++) {
      const occurrence = await runtime.occur(prompt.id, 1, new Date(start + index * 60_000));
      expect(occurrence.status).toBe("accepted");
      await pool.query("UPDATE agents_platform.tasks SET state='failed',error_code='MODEL_FAILED' WHERE id=$1", [occurrence.task_id]);
      expect(await runtime.reconcileOutcomes()).toBe(1);
    }
    expect((await pool.query("SELECT state,auto_paused_reason,failure_streak FROM agents_platform.schedules WHERE id=$1", [prompt.id])).rows[0])
      .toEqual({ state: "paused", auto_paused_reason: "repeated_failures", failure_streak: 5 });
    const failures = (await notifications.list(f.scope)).filter((item) => item.kind === "schedule_failure");
    expect(failures.map((item) => item.title).sort()).toEqual(["Schedule needs attention", "Schedule paused after repeated failures"]);
    expect(await runtime.occur(prompt.id, 1, new Date(start + 600_000))).toBeNull();
    expect(await runtime.reconcileOutcomes()).toBe(0);
  });

  it("records waiting review and pauses after three pending reviews", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const prompt = await promptSchedule(f, "Review task");
    const previousPolicy = process.env.AGENTS_SCHEDULING_POLICY_JSON;
    process.env.AGENTS_SCHEDULING_POLICY_JSON = JSON.stringify({ maxConcurrentRoots: 5 });
    const start = Date.now(), tasks: string[] = [];
    try {
      for (let index = 0; index < 3; index++) {
        const occurrence = await runtime.occur(prompt.id, 1, new Date(start + index * 60_000));
        expect(occurrence.status).toBe("accepted");
        tasks.push(occurrence.task_id);
        await pool.query("UPDATE agents_platform.tasks SET state='waiting_review' WHERE id=$1", [occurrence.task_id]);
        await runtime.reconcileOutcomes();
      }
    } finally {
      if (previousPolicy === undefined) delete process.env.AGENTS_SCHEDULING_POLICY_JSON;
      else process.env.AGENTS_SCHEDULING_POLICY_JSON = previousPolicy;
    }
    expect((await pool.query("SELECT status FROM agents_platform.schedule_occurrences WHERE schedule_id=$1 ORDER BY scheduled_at", [prompt.id])).rows.map((row) => row.status))
      .toEqual(["waiting_review", "waiting_review", "waiting_review"]);
    expect((await pool.query("SELECT state,auto_paused_reason FROM agents_platform.schedules WHERE id=$1", [prompt.id])).rows[0])
      .toEqual({ state: "paused", auto_paused_reason: "pending_reviews" });
    expect((await notifications.list(f.scope)).filter((item) => item.kind === "schedule_review").map((item) => item.title))
      .toEqual(["Schedule paused for review"]);
    await pool.query("UPDATE agents_platform.tasks SET state='completed' WHERE id=$1", [tasks[0]]);
    expect(await runtime.reconcileOutcomes()).toBe(1);
    expect((await pool.query("SELECT status FROM agents_platform.schedule_occurrences WHERE task_id=$1", [tasks[0]])).rows[0].status).toBe("completed");
    expect((await pool.query("SELECT state FROM agents_platform.schedules WHERE id=$1", [prompt.id])).rows[0].state).toBe("paused");
  });

  it("pauses for review when pending reviews exhaust concurrency", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const prompt = await promptSchedule(f, "Concurrent review task");
    const previousPolicy = process.env.AGENTS_SCHEDULING_POLICY_JSON;
    delete process.env.AGENTS_SCHEDULING_POLICY_JSON;
    const start = Date.now();
    try {
      for (let index = 0; index < 2; index++) {
        const occurrence = await runtime.occur(prompt.id, 1, new Date(start + index * 60_000));
        expect(occurrence.status).toBe("accepted");
        await pool.query("UPDATE agents_platform.tasks SET state='waiting_review' WHERE id=$1", [occurrence.task_id]);
        await runtime.reconcileOutcomes();
      }
      const blocked = await runtime.occur(prompt.id, 1, new Date(start + 120_000));
      expect(blocked).toMatchObject({ status: "blocked_limit", error_code: "CONCURRENCY_LIMIT" });
      expect((await pool.query("SELECT state,auto_paused_reason,failure_streak FROM agents_platform.schedules WHERE id=$1", [prompt.id])).rows[0])
        .toEqual({ state: "paused", auto_paused_reason: "pending_reviews", failure_streak: 0 });
    } finally {
      if (previousPolicy === undefined) delete process.env.AGENTS_SCHEDULING_POLICY_JSON;
      else process.env.AGENTS_SCHEDULING_POLICY_JSON = previousPolicy;
    }
  });

  it("orders, truncates and excludes conversations already read", async () => {
    const f = await fixture();
    const first = await visitorMessage(f, "First", new Date(Date.now() + 1_000).toISOString());
    const second = await visitorMessage(f, "Second", new Date(Date.now() + 2_000).toISOString());
    const third = await visitorMessage(f, "Third", new Date(Date.now() + 3_000).toISOString());
    const limited = await schedules.create(f.scope, randomUUID(), {
      name: "Limited digest",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 2 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 20,
    });
    expect((await runtime.occur(limited.id, 1, new Date())).status).toBe("completed");
    const notification = (await notifications.list(f.scope)).find((item) => item.sourceId === limited.id)!;
    const data = notification.data as { conversations: Array<{ id: string }>; totalUnread: number; truncated: boolean };
    expect(data).toMatchObject({ totalUnread: 3, truncated: true });
    expect(data.conversations.map((conversation) => conversation.id)).toEqual([third, second]);
    await readState.markRead(f.scope, third, 1);
    expect((await runtime.occur(limited.id, 1, new Date(Date.now() + 60_000))).status).toBe("completed");
    const next = (await notifications.list(f.scope)).find((item) => item.sourceId === limited.id && item.id !== notification.id)!;
    const nextData = next.data as { conversations: Array<{ id: string }>; totalUnread: number; truncated: boolean };
    expect(nextData).toMatchObject({ totalUnread: 2, truncated: false });
    expect(nextData.conversations.map((conversation) => conversation.id)).toEqual([second, first]);
  });

  it("applies the digest window", async () => {
    const f = await fixture();
    const old = await visitorMessage(f, "Old message", new Date(Date.now() - 48 * 3_600_000).toISOString());
    await visitorMessage(f, "New message");
    const windowed = await schedules.create(f.scope, randomUUID(), {
      name: "Recent digest",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "unread_digest", maxItems: 20, windowHours: 24 },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 20,
    });
    expect((await runtime.occur(windowed.id, 1, new Date())).status).toBe("completed");
    const notification = (await notifications.list(f.scope)).find((item) => item.sourceId === windowed.id)!;
    const data = notification.data as { conversations: Array<{ id: string }> };
    expect(data.conversations).toHaveLength(1);
    expect(data.conversations[0]!.id).not.toBe(old);
  });

  it("admits an agent prompt under the schedule principal", async () => {
    const f = await fixture();
    await connectFixtureModel(pool, f.account.id, f.org.id);
    const prompt = await schedules.create(f.scope, randomUUID(), {
      name: "Scheduled summary",
      scope: "member",
      agentId: f.agent.id,
      versionId: f.version.id,
      task: { kind: "agent_prompt", instruction: "Prepare the scheduled summary." },
      rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      delivery: { channels: ["in_app"] },
      maxOccurrencesPerDay: 20,
    });
    const occurrence = await runtime.occur(prompt.id, 1, new Date());
    expect(occurrence.status).toBe("accepted");
    expect(occurrence.task_id).toBeTruthy();
    const task = (await pool.query("SELECT principal,caller_client_id,version_id FROM agents_platform.tasks WHERE id=$1", [occurrence.task_id])).rows[0];
    expect(task.principal).toEqual({ kind: "schedule", id: prompt.id, ownerAccountId: f.account.id });
    expect(task.caller_client_id).toBe("agents-schedule");
    expect(task.version_id).toBe(f.version.id);
  });
});
