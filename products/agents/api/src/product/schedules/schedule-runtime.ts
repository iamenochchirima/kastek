import { createHash, randomUUID } from "node:crypto";
import * as restate from "@restatedev/restate-sdk";
import type { Pool, PoolClient } from "pg";
import {
  PlatformError,
  agentConfigurationSchema,
  connectedToolAuthorityIds,
  executionGrantSchema,
  sourceAuthorityIds,
  type AgentConfiguration,
} from "../../contracts/contracts";
import { restateServiceName } from "../../contracts/restate-names";
import { contextGrantCeiling } from "../../execution/models/settings";
import { transaction } from "../../infrastructure/database";
import { operationsForConfiguration } from "../../platform/access";
import { PlatformStore } from "../agents/store";
import type { ReadState } from "../inbox/read-state";
import type { NotificationChannel, NotificationService } from "../notifications/notifications";
import { scheduleEvent } from "./observability";
import { localDayWindow, nextOccurrence, occurrenceKey } from "./rules";
import { storedScheduleSchema, type StoredSchedule } from "./schedules";

export const SCHEDULE_WORKFLOW = "AgentsScheduleV1";
export interface ScheduleSnapshot extends StoredSchedule { activatedAt: number }

const missing = () => new PlatformError("SCHEDULE_NOT_FOUND", 404, "Schedule not found");

function deliveryChannels(delivery: StoredSchedule["delivery"]): NotificationChannel[] {
  const order = delivery.fallbackOrder?.length ? delivery.fallbackOrder : delivery.channels;
  const selected = new Set<NotificationChannel>(delivery.channels);
  const ordered = order.filter((channel) => selected.has(channel));
  for (const channel of delivery.channels) if (!ordered.includes(channel)) ordered.push(channel);
  return ordered;
}

export class ScheduleRuntime {
  constructor(readonly pool: Pool, readonly readState: ReadState, readonly notifications: NotificationService, readonly assertAvailable?: (configuration: AgentConfiguration) => Promise<void>) {}

  async snapshot(id: string, revision: number): Promise<ScheduleSnapshot | null> {
    const row = (await this.pool.query(`SELECT s.state,r.configuration,r.created_at AS activated_at
      FROM agents_platform.schedules s JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
      WHERE s.id=$1 AND s.revision=$2`, [id, revision])).rows[0];
    if (!row || row.state !== "active") return null;
    const configuration = storedScheduleSchema.parse(row.configuration);
    if (Date.parse(configuration.expiresAt) <= Date.now()) return null;
    return { ...configuration, activatedAt: new Date(row.activated_at).getTime() };
  }

  async dryRun(id: string) {
    const row = (await this.pool.query(`SELECT s.organization_id,s.owner_kind,s.owner_account_id,r.configuration
      FROM agents_platform.schedules s JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
      WHERE s.id=$1`, [id])).rows[0];
    if (!row) throw missing();
    const configuration = storedScheduleSchema.parse(row.configuration);
    if (configuration.task.kind === "unread_digest") {
      const accountId = row.owner_kind === "member" ? String(row.owner_account_id) : configuration.authority.creatorAccountId;
      const result = await this.readState.digest({ accountId, organizationId: row.organization_id }, {
        channels: configuration.task.channels, maxItems: configuration.task.maxItems, includePreviews: true,
      });
      return { supported: true, taskKind: configuration.task.kind, result, wouldNotify: result.totalUnread > 0 };
    }
    if (configuration.task.kind === "workspace_digest") {
      const result = await this.readState.workspaceDigest(row.organization_id, {
        states: configuration.task.states, maxItems: configuration.task.maxItems,
      });
      return { supported: true, taskKind: configuration.task.kind, result, wouldNotify: result.totalUnread > 0 };
    }
    return { supported: false, taskKind: configuration.task.kind, result: null, wouldNotify: false };
  }

  async occur(id: string, revision: number, scheduledAt: Date) {
    return transaction(this.pool, async (db) => {
      const organization = (await db.query("SELECT organization_id FROM agents_platform.schedules WHERE id=$1", [id])).rows[0];
      if (!organization) throw missing();
      await db.query("SELECT id FROM agents_platform.organizations WHERE id=$1 FOR UPDATE", [organization.organization_id]);
      const row = (await db.query(`SELECT s.*,r.configuration,r.agent_id,r.version_id FROM agents_platform.schedules s
        JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
        WHERE s.id=$1 FOR UPDATE OF s`, [id])).rows[0];
      if (!row) throw missing();
      const configuration = storedScheduleSchema.parse(row.configuration);
      const key = occurrenceKey(revision, scheduledAt.getTime());
      const prior = (await db.query("SELECT * FROM agents_platform.schedule_occurrences WHERE schedule_id=$1 AND occurrence_key=$2", [id, key])).rows[0];
      if (prior) return prior;
      if (row.state !== "active" || row.revision !== revision) return null;
      if (Date.parse(configuration.expiresAt) <= Date.now()) return null;

      const ownerAccountId = row.owner_kind === "member" ? String(row.owner_account_id) : configuration.authority.creatorAccountId;
      const ownerAllowed = row.owner_kind === "member"
        ? Boolean((await db.query("SELECT 1 FROM agents_platform.memberships WHERE organization_id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE", [row.organization_id, ownerAccountId])).rowCount)
        : Boolean((await db.query("SELECT 1 FROM agents_platform.memberships WHERE organization_id=$1 AND account_id=$2 AND revoked_at IS NULL AND role='owner' FOR SHARE", [row.organization_id, ownerAccountId])).rowCount);
      if (!ownerAllowed) {
        if (row.owner_kind === "workspace") await this.autoPause(db, id, "authority_lost");
        return this.record(db, { id, revision, key, scheduledAt, status: "blocked_authority", errorCode: "SCHEDULE_AUTHORITY_DENIED", configuration });
      }

      const version = (await db.query(`SELECT v.configuration FROM agents_platform.agent_versions v
        JOIN agents_platform.agents a ON a.id=v.agent_id AND a.organization_id=v.organization_id AND a.deleted_at IS NULL
        WHERE v.organization_id=$1 AND v.id=$2 FOR SHARE OF v,a`, [row.organization_id, row.version_id])).rows[0];
      if (!version) {
        await this.autoPause(db, id, "version_unavailable");
        return this.record(db, { id, revision, key, scheduledAt, status: "blocked_authority", errorCode: "SCHEDULE_VERSION_DENIED", configuration });
      }
      const agentConfiguration = agentConfigurationSchema.parse(version.configuration);
      if (!agentConfiguration.capabilities.schedules?.enabled || !agentConfiguration.capabilities.schedules.taskKinds.includes(configuration.task.kind)) {
        await this.autoPause(db, id, "capability_disabled");
        return this.record(db, { id, revision, key, scheduledAt, status: "blocked_authority", errorCode: "SCHEDULE_CAPABILITY_DISABLED", configuration });
      }
      if (agentConfiguration.memory.enabled) return this.record(db, { id, revision, key, scheduledAt, status: "blocked_authority", errorCode: "SCHEDULE_MEMORY_DENIED", configuration });
      try { await this.assertAvailable?.(agentConfiguration); }
      catch (error) { if (error instanceof PlatformError) return this.record(db, { id, revision, key, scheduledAt, status: "blocked_authority", errorCode: error.code, configuration }); throw error; }

      const overlap = await db.query(`SELECT 1 FROM agents_platform.schedule_occurrences o
        LEFT JOIN agents_platform.tasks t ON t.id=o.task_id
        WHERE o.schedule_id=$1 AND (o.status IN ('pending','running') OR t.state IN
          ('accepted','running','waiting_children','waiting_authority','waiting_review','reconciling','cancel_requested')) LIMIT 1`, [id]);
      if (overlap.rowCount) return this.record(db, { id, revision, key, scheduledAt, status: "skipped_overlap", errorCode: "SCHEDULE_OVERLAP", configuration });

      const zone = configuration.rule.kind === "daily" || configuration.rule.kind === "weekly" ? configuration.rule.timeZone : "UTC";
      const window = localDayWindow(zone, scheduledAt.getTime());
      const daily = (await db.query(`SELECT count(*)::int AS count FROM agents_platform.schedule_occurrences
        WHERE schedule_id=$1 AND created_at >= $2 AND created_at < $3 AND status IN ('pending','running','completed')`,
        [id, new Date(window.startMs), new Date(window.endMs)])).rows[0].count;
      if (daily >= (configuration.maxOccurrencesPerDay ?? 1)) return this.record(db, { id, revision, key, scheduledAt, status: "blocked_limit", errorCode: "SCHEDULE_DAILY_LIMIT", configuration });

      if (configuration.task.kind === "unread_digest" || configuration.task.kind === "workspace_digest") {
        await db.query("SAVEPOINT schedule_digest");
        try {
          const task = configuration.task;
          const outcome = task.kind === "unread_digest"
            ? await this.unreadDigest(db, { id, revision, scheduledAt, organizationId: row.organization_id, ownerKind: row.owner_kind, ownerAccountId, configuration, task })
            : await this.workspaceDigest(db, { id, revision, scheduledAt, organizationId: row.organization_id, configuration, task });
          await db.query("RELEASE SAVEPOINT schedule_digest");
          return this.record(db, { id, revision, key, scheduledAt, configuration, ...outcome });
        } catch (error) {
          await db.query("ROLLBACK TO SAVEPOINT schedule_digest");
          if (error instanceof PlatformError) return this.record(db, { id, revision, key, scheduledAt, status: "failed", errorCode: error.code, configuration });
          throw error;
        }
      }

      if (configuration.task.kind === "agent_prompt") {
        const authority = {
          product: "agents" as const,
          organizationId: row.organization_id,
          resourceId: id,
          callerClientId: "agents-schedule",
          principal: { kind: "schedule" as const, id, ownerAccountId },
        };
        await db.query("SAVEPOINT schedule_admission");
        try {
          const grant = executionGrantSchema.parse({
            id: randomUUID(), ...authority, versionId: row.version_id,
            operations: operationsForConfiguration(agentConfiguration),
            sourceRevisionIds: sourceAuthorityIds(agentConfiguration),
            connectedToolBindingIds: connectedToolAuthorityIds(agentConfiguration),
            maxInputBytes: agentConfiguration.model.maxInputBytes,
            maxOutputTokens: Math.max(agentConfiguration.model.maxOutputTokens, 8192),
            maxContextTokens: contextGrantCeiling(agentConfiguration),
            expiresAt: new Date(Math.min(Date.parse(configuration.expiresAt), Date.now() + 86_400_000)).toISOString(),
            revokedAt: null,
          });
          await db.query(`INSERT INTO agents_platform.execution_grants
            (id,product,organization_id,resource_id,caller_client_id,principal,version_id,operations,max_input_bytes,max_output_tokens,max_context_tokens,root_token_limit,expires_at,source_revision_ids,connected_tool_binding_ids)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [grant.id, grant.product, grant.organizationId, grant.resourceId, grant.callerClientId, grant.principal, grant.versionId,
              JSON.stringify(grant.operations), grant.maxInputBytes, grant.maxOutputTokens, grant.maxContextTokens, grant.rootTokenLimit,
              grant.expiresAt, grant.sourceRevisionIds, grant.connectedToolBindingIds]);
          const previous = (await db.query(`SELECT status,error_code FROM agents_platform.schedule_occurrences
            WHERE schedule_id=$1 AND scheduled_at<$2 ORDER BY scheduled_at DESC,id DESC LIMIT 1`, [id, scheduledAt])).rows[0];
          const accepted = await new PlatformStore(this.pool).admitTaskInTransaction(db, {
            authority,
            grantId: grant.id,
            versionId: row.version_id,
            requestKey: key,
            input: `${configuration.task.instruction}\n\nSchedule: ${configuration.name}\nTask: agent_prompt\nPrevious run: ${previous ? `${previous.status}${previous.error_code ? ` (${previous.error_code})` : ""}` : "none"}\nScheduled run at ${scheduledAt.toISOString()}.\nReturn the deliverable as the final answer; do not ask a question.`,
          });
          await db.query("RELEASE SAVEPOINT schedule_admission");
          return this.record(db, { id, revision, key, scheduledAt, status: "accepted", configuration, taskId: accepted.task.id, result: { taskId: accepted.task.id } });
        } catch (error) {
          await db.query("ROLLBACK TO SAVEPOINT schedule_admission");
          if (error instanceof PlatformError) return this.record(db, { id, revision, key, scheduledAt, status: "blocked_authority", errorCode: error.code, configuration });
          throw error;
        }
      }

      return this.record(db, { id, revision, key, scheduledAt, status: "blocked_authority", errorCode: "SCHEDULE_TASK_UNAVAILABLE", configuration });
    });
  }

  private async unreadDigest(db: PoolClient, input: {
    id: string; revision: number; scheduledAt: Date; organizationId: string; ownerKind: string; ownerAccountId: string;
    configuration: StoredSchedule; task: Extract<StoredSchedule["task"], { kind: "unread_digest" }>;
  }) {
    const digest = await this.readState.digest({ accountId: input.ownerAccountId, organizationId: input.organizationId }, {
      channels: input.task.channels,
      maxItems: input.task.maxItems,
      includePreviews: input.task.includePreviews,
    });
    if (digest.totalUnread === 0) return { status: "completed" as const, result: { noChange: true } };
    const preference = (await db.query("SELECT channels FROM agents_platform.member_notification_preferences WHERE organization_id=$1 AND account_id=$2", [input.organizationId, input.ownerAccountId])).rows[0];
    const allowed = new Set<string>(preference?.channels ?? ["in_app", "email"]);
    const preferred = deliveryChannels(input.configuration.delivery).filter((channel) => channel === "in_app" || allowed.has(channel));
    const notification = await this.notifications.createInTransaction(db, {
      organizationId: input.organizationId,
      audienceKind: input.ownerKind === "member" ? "member" : "workspace",
      recipientAccountId: input.ownerKind === "member" ? input.ownerAccountId : null,
      kind: "schedule_digest",
      sourceKind: "schedule_occurrence",
      sourceId: input.id,
      title: digest.totalUnread === 1 ? "1 unread conversation" : `${digest.totalUnread} unread conversations`,
      body: digest.truncated ? `Showing ${digest.conversations.length} of ${digest.totalUnread}. Open the inbox to review.` : "Open the inbox to review.",
      data: digest,
      channels: preferred.length ? preferred : ["in_app"],
      acknowledgementWindowHours: input.configuration.delivery.acknowledgementWindowHours,
      idempotencyKey: `schedule:${input.id}:${input.revision}:${input.scheduledAt.getTime()}`,
    });
    return { status: "completed" as const, notificationId: notification.id,
      result: { totalUnread: digest.totalUnread, truncated: digest.truncated, query: { channels: input.task.channels ?? null, maxItems: input.task.maxItems, includePreviews: input.task.includePreviews }, digest: createHash("sha256").update(JSON.stringify(digest)).digest("hex") } };
  }

  private async workspaceDigest(db: PoolClient, input: {
    id: string; revision: number; scheduledAt: Date; organizationId: string;
    configuration: StoredSchedule; task: Extract<StoredSchedule["task"], { kind: "workspace_digest" }>;
  }) {
    const digest = await this.readState.workspaceDigest(input.organizationId, {
      states: input.task.states,
      maxItems: input.task.maxItems,
    });
    if (digest.totalUnread === 0) return { status: "completed" as const, result: { noChange: true } };
    const notification = await this.notifications.createInTransaction(db, {
      organizationId: input.organizationId,
      audienceKind: "workspace",
      recipientAccountId: null,
      kind: "schedule_digest",
      sourceKind: "schedule_occurrence",
      sourceId: input.id,
      title: digest.totalUnread === 1 ? "1 conversation needs attention" : `${digest.totalUnread} conversations need attention`,
      body: "Open the inbox to review.",
      data: digest,
      channels: deliveryChannels(input.configuration.delivery),
      acknowledgementWindowHours: input.configuration.delivery.acknowledgementWindowHours,
      idempotencyKey: `schedule:${input.id}:${input.revision}:${input.scheduledAt.getTime()}`,
    });
    return { status: "completed" as const, notificationId: notification.id,
      result: { totalUnread: digest.totalUnread, truncated: digest.truncated, query: { states: input.task.states ?? null, maxItems: input.task.maxItems }, digest: createHash("sha256").update(JSON.stringify(digest)).digest("hex") } };
  }

  private async autoPause(db: PoolClient, id: string, reason: string) {
    const row = (await db.query(`UPDATE agents_platform.schedules SET state='paused',auto_paused_reason=$2,next_occurrence_at=NULL,updated_at=now()
      WHERE id=$1 AND state='active' RETURNING organization_id,revision`, [id, reason])).rows[0];
    if (row) scheduleEvent("schedule.auto_paused", { scheduleId: id, organizationId: row.organization_id, revision: row.revision, reason });
  }

  private async record(db: PoolClient, input: {
    id: string;
    revision: number;
    key: string;
    scheduledAt: Date;
    status: string;
    errorCode?: string;
    configuration: StoredSchedule;
    taskId?: string;
    notificationId?: string;
    result?: unknown;
  }) {
    const next = nextOccurrence(input.configuration.rule, input.scheduledAt.getTime());
    const once = input.configuration.rule.kind === "once";
    const state = once && ["completed", "blocked_authority", "blocked_limit"].includes(input.status) ? "completed" : undefined;
    const inserted = (await db.query(`INSERT INTO agents_platform.schedule_occurrences
      (id,schedule_id,revision,occurrence_key,scheduled_at,status,task_id,notification_id,result,error_code,started_at,completed_at)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now())
      ON CONFLICT(schedule_id,occurrence_key) DO NOTHING RETURNING *`,
      [input.id, input.revision, input.key, input.scheduledAt, input.status, input.taskId ?? null, input.notificationId ?? null, input.result ?? null, input.errorCode ?? null])).rows[0];
    const event = input.status === "completed" ? "occurrence.completed" : input.status === "failed" ? "occurrence.failed"
      : input.status === "accepted" ? "occurrence.accepted" : input.status.startsWith("blocked") ? "occurrence.blocked" : "occurrence.skipped";
    scheduleEvent(event, { scheduleId: input.id, revision: input.revision, status: input.status,
      errorCode: input.errorCode ?? null, notificationId: input.notificationId ?? null, taskId: input.taskId ?? null });
    if (!inserted) return (await db.query("SELECT * FROM agents_platform.schedule_occurrences WHERE schedule_id=$1 AND occurrence_key=$2", [input.id, input.key])).rows[0];

    const failure = input.status === "failed" || input.status === "blocked_authority";
    const success = input.status === "completed" || input.status === "accepted";
    const current = (await db.query("SELECT organization_id,owner_kind,owner_account_id,state,failure_streak,failure_incident_key FROM agents_platform.schedules WHERE id=$1 FOR UPDATE", [input.id])).rows[0];
    const streak = success ? 0 : failure ? Number(current?.failure_streak ?? 0) + 1 : Number(current?.failure_streak ?? 0);
    const paused = failure && streak >= 5;
    const day = new Date(input.scheduledAt).toISOString().slice(0, 10);
    const incidentKey = failure ? `${input.id}:${input.revision}:${day}` : current?.failure_incident_key ?? null;

    if (paused) scheduleEvent("schedule.auto_paused", { scheduleId: input.id, organizationId: current?.organization_id, revision: input.revision, reason: "repeated_failures" });
    if (state || paused) {
      await db.query("UPDATE agents_platform.schedules SET state=$2,auto_paused_reason=$3,last_occurrence_at=$4,next_occurrence_at=NULL,failure_streak=$5,failure_incident_key=$6,updated_at=now() WHERE id=$1",
        [input.id, paused ? "paused" : state, paused ? "repeated_failures" : null, input.scheduledAt, streak, success ? null : incidentKey]);
    } else {
      const inactive = current?.state !== "active";
      await db.query("UPDATE agents_platform.schedules SET last_occurrence_at=$2,next_occurrence_at=$3,failure_streak=$4,failure_incident_key=$5,updated_at=now() WHERE id=$1",
        [input.id, input.scheduledAt, inactive || next === null ? null : new Date(next), streak, success ? null : incidentKey]);
    }

    if (failure && current) {
      const ownerAccountId = current.owner_kind === "member" ? current.owner_account_id : input.configuration.authority.creatorAccountId;
      const dailyNotice = !paused && current.failure_incident_key !== incidentKey;
      if (paused || dailyNotice) {
        await this.notifications.createInTransaction(db, {
          organizationId: current.organization_id,
          audienceKind: current.owner_kind === "member" ? "member" : "workspace",
          recipientAccountId: current.owner_kind === "member" ? ownerAccountId : null,
          kind: "schedule_failure",
          sourceKind: "schedule_occurrence",
          sourceId: input.id,
          title: paused ? "Schedule paused after repeated failures" : "Schedule needs attention",
          body: paused ? `${input.configuration.name}: check the schedule and resume it.` : `${input.configuration.name}: a run did not complete.`,
          data: { scheduleId: input.id, occurrenceId: inserted.id, errorCode: input.errorCode ?? null },
          channels: ["in_app"],
          acknowledgementWindowHours: 72,
          idempotencyKey: paused ? `schedule:${input.id}:${input.revision}:failure:terminal` : `schedule:${input.id}:${input.revision}:failure:${day}`,
        });
      }
    }
    return inserted;
  }
}

export function createScheduleWorkflow(runtime: ScheduleRuntime) {
  return restate.workflow({
    name: restateServiceName(SCHEDULE_WORKFLOW),
    handlers: {
      run: async (ctx: restate.WorkflowContext, input: { id: string; revision: number }) => {
        for (let tick = 0; tick < 44_000; tick++) {
          const snapshot = await ctx.run(`snapshot:${tick}`, () => runtime.snapshot(input.id, input.revision));
          if (!snapshot) return;
          const now = Date.now();
          const at = nextOccurrence(snapshot.rule, Math.max(now, snapshot.activatedAt), snapshot.activatedAt);
          if (at === null || at >= Date.parse(snapshot.expiresAt)) return;
          if (at > now) await ctx.sleep(at - now);
          const result = await ctx.run(`occurrence:${tick}`, () => runtime.occur(input.id, input.revision, new Date(at)));
          if (!result) return;
          if (snapshot.rule.kind === "once") return;
        }
      },
    },
  });
}

export async function expireSchedules(pool: Pool): Promise<number> {
  const rows = (await pool.query(`UPDATE agents_platform.schedules s SET state='expired',next_occurrence_at=NULL,updated_at=now()
    FROM agents_platform.schedule_revisions r
    WHERE r.schedule_id=s.id AND r.revision=s.revision AND s.state IN ('active','paused')
      AND (r.configuration->>'expiresAt')::timestamptz <= now()
    RETURNING s.id,s.organization_id,s.revision`)).rows;
  for (const row of rows) scheduleEvent("schedule.expired", { scheduleId: row.id, organizationId: row.organization_id, revision: row.revision });
  return rows.length;
}

export async function dispatchScheduleTimersOnce(pool: Pool, ingressUrl: string, request: typeof fetch = fetch): Promise<void> {
  const rows = (await pool.query(`SELECT o.* FROM agents_platform.schedule_timer_outbox o
    WHERE dispatched_at IS NULL ORDER BY schedule_id,revision LIMIT 20`)).rows;
  for (const row of rows) {
    const response = await request(`${ingressUrl.replace(/\/$/, "")}/restate/send/${restateServiceName(SCHEDULE_WORKFLOW)}/${row.schedule_id}:${row.revision}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: row.schedule_id, revision: row.revision }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("SCHEDULE_DISPATCH_FAILED");
    const output = (await response.json()) as { invocationId?: string };
    if (!output.invocationId?.startsWith("inv_")) throw new Error("SCHEDULE_DISPATCH_FAILED");
    await pool.query("UPDATE agents_platform.schedule_timer_outbox SET dispatched_at=now() WHERE schedule_id=$1 AND revision=$2", [row.schedule_id, row.revision]);
  }
}

export function startScheduleDispatcher(pool: Pool, runtime: ScheduleRuntime, ingressUrl: string, onError: (code: string) => void) {
  let stopped = false, timer: NodeJS.Timeout | undefined, wake: (() => void) | undefined;
  const done = (async () => {
    while (!stopped) {
      try {
        await dispatchScheduleTimersOnce(pool, ingressUrl);
        await expireSchedules(pool);
        await runtime.notifications.expireDue();
      } catch {
        onError("SCHEDULE_PUBLISHER_FAILED");
      }
      if (!stopped) await new Promise<void>((resolve) => { wake = resolve; timer = setTimeout(resolve, 1000); });
    }
  })();
  return {
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      wake?.();
      await done;
    },
  };
}
