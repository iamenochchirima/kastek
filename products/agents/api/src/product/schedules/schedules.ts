import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  PlatformError,
  agentConfigurationSchema,
  connectedToolAuthorityIds,
  executionGrantSchema,
  requestDigest,
  sourceAuthorityIds,
  type AgentConfiguration,
} from "../../contracts/contracts";
import type { VersionRecord } from "../../contracts/records";
import { requestTreeCancellation } from "../../execution/lifecycle/execution";
import { loadScheduleModelRoutes, saveScheduleModelRoutes } from "../../execution/models/schedule-routes";
import { resolveAcceptedModelRoutes } from "../../execution/models/resolution";
import { contextGrantCeiling, executionModelLayers } from "../../execution/models/settings";
import { transaction } from "../../infrastructure/database";
import { operationsForConfiguration } from "../../platform/access";
import {
  DEFAULT_EXPIRY_DAYS,
  MAX_EXPIRY_DAYS,
  MIN_INTERVAL_SECONDS,
  isTimeZone,
  nextOccurrence,
  nextOccurrences,
  occurrenceKey,
  parseLocalTime,
  type ScheduleRule,
} from "./rules";

const DAY = 86_400_000;
const digestChannelSchema = z.enum(["website", "whatsapp", "telegram", "facebook", "instagram"]);
const deliveryChannelSchema = z.enum(["in_app", "email", "whatsapp", "telegram"]);
const localTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a valid time");

export const scheduleTaskSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("agent_prompt"), version: z.literal(1).default(1), instruction: z.string().trim().min(1).max(8192) }),
  z.strictObject({
    kind: z.literal("unread_digest"),
    version: z.literal(1).default(1),
    channels: z.array(digestChannelSchema).min(1).max(5).optional(),
    maxItems: z.number().int().min(1).max(50).default(20),
    includePreviews: z.boolean().default(false),
    windowHours: z.number().int().min(1).max(168).optional(),
  }),
  z.strictObject({
    kind: z.literal("workspace_digest"),
    version: z.literal(1).default(1),
    states: z.array(z.enum(["automation_active", "handoff_pending", "human_owned"])).min(1).max(3).optional(),
    maxItems: z.number().int().min(1).max(50).default(20),
    windowHours: z.number().int().min(1).max(168).optional(),
  }),
]);

export const scheduleRuleSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("once"), at: z.iso.datetime({ offset: true }) }),
  z.strictObject({
    kind: z.literal("daily"),
    timeZone: z.string().min(1).max(128).refine(isTimeZone, "Choose a valid time zone"),
    localTime: localTimeSchema,
  }),
  z.strictObject({
    kind: z.literal("weekly"),
    timeZone: z.string().min(1).max(128).refine(isTimeZone, "Choose a valid time zone"),
    localTime: localTimeSchema,
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine((values) => new Set(values).size === values.length, "Choose each weekday once"),
  }),
  z.strictObject({
    kind: z.literal("interval"),
    anchor: z.iso.datetime({ offset: true }),
    everySeconds: z.number().int().min(MIN_INTERVAL_SECONDS).max(31_536_000),
  }),
  z.strictObject({ kind: z.literal("event") }),
]);

export const scheduleDeliverySchema = z.strictObject({
  channels: z.array(deliveryChannelSchema).min(1).max(4).default(["in_app"]),
  fallbackOrder: z.array(deliveryChannelSchema).min(1).max(4).optional(),
  acknowledgementWindowHours: z.number().int().min(1).max(720).default(72),
});

const scheduleBaseSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scope: z.enum(["member", "workspace"]).default("member"),
  agentId: z.uuid(),
  versionId: z.uuid(),
  task: scheduleTaskSchema,
  rule: scheduleRuleSchema,
  delivery: scheduleDeliverySchema.default({ channels: ["in_app"], acknowledgementWindowHours: 72 }),
  maxOccurrencesPerDay: z.number().int().min(1).max(20).optional(),
  reviewerAccountId: z.uuid().optional(),
  expiresAt: z.iso.datetime({ offset: true }),
});

export const scheduleInputSchema = scheduleBaseSchema.extend({ expiresAt: z.iso.datetime({ offset: true }).optional() });

const authoritySchema = z.strictObject({
  creatorAccountId: z.uuid(),
  agentId: z.uuid(),
  versionId: z.uuid(),
  operations: z.array(z.string()),
  sourceRevisionIds: z.array(z.uuid()),
  connectedToolBindingIds: z.array(z.uuid()),
  createdAt: z.iso.datetime({ offset: true }),
});

export const storedScheduleSchema = scheduleBaseSchema.extend({ authority: authoritySchema });
export type StoredSchedule = z.infer<typeof storedScheduleSchema>;
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;
export interface ScheduleScope { accountId: string; organizationId: string }

const deny = () => new PlatformError("SCHEDULE_ACCESS_DENIED", 403, "Schedule access is unavailable");
const missing = () => new PlatformError("SCHEDULE_NOT_FOUND", 404, "Schedule not found");
const invalid = (message: string) => new PlatformError("SCHEDULE_INVALID", 400, message);

const timestamp = (value: unknown) => (value instanceof Date ? value.toISOString() : value ?? null);

function dto(row: Record<string, any>, configuration: StoredSchedule) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    ownerKind: row.owner_kind,
    ownerAccountId: row.owner_account_id,
    createdByAccountId: row.created_by_account_id,
    createdByAgentId: row.created_by_agent_id,
    createdByTaskId: row.created_by_task_id,
    name: row.name,
    state: row.state,
    revision: row.revision,
    nextOccurrenceAt: timestamp(row.next_occurrence_at),
    lastOccurrenceAt: timestamp(row.last_occurrence_at),
    failureStreak: row.failure_streak,
    autoPausedReason: row.auto_paused_reason,
    scope: configuration.scope,
    agentId: configuration.agentId,
    versionId: configuration.versionId,
    task: configuration.task,
    rule: configuration.rule,
    delivery: configuration.delivery,
    reviewerAccountId: configuration.reviewerAccountId ?? null,
    maxOccurrencesPerDay: configuration.maxOccurrencesPerDay,
    expiresAt: configuration.expiresAt,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

export class ScheduleService {
  constructor(readonly pool: Pool, readonly assertAvailable?: (configuration: AgentConfiguration) => Promise<void>) {}

  private async member(db: Pool | PoolClient, scope: ScheduleScope, ownerOnly = false) {
    const row = await db.query(`SELECT 1 FROM agents_platform.memberships WHERE organization_id=$1 AND account_id=$2
      AND revoked_at IS NULL AND ($3::boolean=false OR role='owner') FOR SHARE`, [scope.organizationId, scope.accountId, ownerOnly]);
    if (!row.rowCount) throw deny();
  }

  private async assertEnabled(db: Pool | PoolClient, organizationId: string) {
    const row = (await db.query("SELECT schedules_enabled FROM agents_platform.organizations WHERE id=$1", [organizationId])).rows[0];
    if (!row?.schedules_enabled) throw new PlatformError("SCHEDULE_DISABLED", 403, "Schedules are disabled for this workspace");
  }

  async rateLimit(scope: ScheduleScope, limit = 60) {
    return transaction(this.pool, (db) => this.rateLimitInTransaction(db, scope, limit));
  }

  private async rateLimitInTransaction(db: PoolClient, scope: ScheduleScope, limit = 60) {
    const row = (await db.query(`INSERT INTO agents_platform.schedule_rate_limits(organization_id,account_id,minute,requests)
      VALUES($1,$2,date_trunc('minute',now()),1)
      ON CONFLICT(organization_id,account_id,minute) DO UPDATE SET requests=agents_platform.schedule_rate_limits.requests+1
      RETURNING requests`, [scope.organizationId, scope.accountId])).rows[0];
    if (Number(row.requests) === 1) await db.query("DELETE FROM agents_platform.schedule_rate_limits WHERE minute < now()-interval '1 day'");
    if (Number(row.requests) > limit) throw new PlatformError("SCHEDULE_RATE_LIMIT", 429, "Too many schedule changes. Try again shortly");
  }

  async getSettings(scope: ScheduleScope) {
    await this.member(this.pool, scope);
    const row = (await this.pool.query("SELECT schedules_enabled FROM agents_platform.organizations WHERE id=$1", [scope.organizationId])).rows[0];
    return { enabled: Boolean(row?.schedules_enabled) };
  }

  async setSettings(scope: ScheduleScope, input: unknown) {
    const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(input);
    return transaction(this.pool, async (db) => {
      await db.query("SELECT id FROM agents_platform.organizations WHERE id=$1 FOR UPDATE", [scope.organizationId]);
      await this.member(db, scope, true);
      await db.query("UPDATE agents_platform.organizations SET schedules_enabled=$2 WHERE id=$1", [scope.organizationId, enabled]);
      if (enabled) await db.query(`INSERT INTO agents_platform.schedule_timer_outbox(schedule_id,revision)
        SELECT id,revision FROM agents_platform.schedules WHERE organization_id=$1 AND state='active'
        ON CONFLICT(schedule_id,revision) DO UPDATE SET dispatched_at=NULL`, [scope.organizationId]);
      return { enabled };
    });
  }

  private async owned(db: PoolClient, scope: ScheduleScope, id: string, write = false) {
    const row = (await db.query(`SELECT s.*,r.configuration FROM agents_platform.schedules s
      JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
      WHERE s.id=$1 AND s.organization_id=$2 AND (s.owner_kind='workspace' OR s.owner_account_id=$3) FOR UPDATE OF s`,
      [id, scope.organizationId, scope.accountId])).rows[0];
    if (!row) throw missing();
    if (write && row.owner_kind === "workspace") await this.member(db, scope, true);
    if (write && row.owner_kind === "member" && row.owner_account_id !== scope.accountId) throw deny();
    return row;
  }

  private async validate(db: PoolClient, scope: ScheduleScope, input: unknown): Promise<StoredSchedule> {
    const parsed = scheduleInputSchema.parse(input);
    await this.member(db, scope, parsed.scope === "workspace");
    const now = Date.now();
    const expiresAt = parsed.expiresAt ?? new Date(now + DEFAULT_EXPIRY_DAYS * DAY).toISOString();
    const expiry = Date.parse(expiresAt);
    if (!Number.isFinite(expiry) || expiry <= now) throw new PlatformError("SCHEDULE_EXPIRY_INVALID", 400, "Choose an expiry in the future");
    if (expiry > now + MAX_EXPIRY_DAYS * DAY) throw new PlatformError("SCHEDULE_EXPIRY_INVALID", 400, "Choose an expiry within 365 days");

    const version = (await db.query<VersionRecord>(`SELECT v.* FROM agents_platform.agent_versions v
      JOIN agents_platform.agents a ON a.id=v.agent_id AND a.organization_id=v.organization_id AND a.deleted_at IS NULL
      WHERE v.organization_id=$1 AND v.id=$2 AND v.agent_id=$3 FOR SHARE OF v,a`,
      [scope.organizationId, parsed.versionId, parsed.agentId])).rows[0];
    if (!version) throw new PlatformError("SCHEDULE_VERSION_DENIED", 403, "Choose a published agent version");
    const configuration = agentConfigurationSchema.parse(version.configuration);
    await this.assertAvailable?.(configuration);
    if (configuration.executionKind !== "business") throw new PlatformError("SCHEDULE_VERSION_DENIED", 403, "Schedules require a business agent");
    if (!configuration.capabilities.schedules?.enabled) throw new PlatformError("SCHEDULE_VERSION_DENIED", 403, "Enable Schedules on this agent version");
    if (!configuration.capabilities.schedules.taskKinds.includes(parsed.task.kind)) throw new PlatformError("SCHEDULE_TASK_DENIED", 403, "This agent does not allow this schedule task");
    if (configuration.memory.enabled) throw new PlatformError("SCHEDULE_VERSION_DENIED", 403, "Schedules cannot use personal memory");

    const rule = parsed.rule;
    if (rule.kind === "event") throw invalid("Event schedules are not available");
    if (rule.kind === "once") {
      const at = Date.parse(rule.at);
      if (!Number.isFinite(at) || at <= now || at >= expiry) throw new PlatformError("SCHEDULE_INVALID", 400, "Choose a future run time before expiry");
    }
    if (rule.kind === "interval") {
      const anchor = Date.parse(rule.anchor);
      if (!Number.isFinite(anchor)) throw invalid("Choose a valid interval start");
      if (rule.everySeconds < MIN_INTERVAL_SECONDS) throw invalid("Choose an interval of at least 15 minutes");
    }
    if (rule.kind === "daily" || rule.kind === "weekly") {
      if (!isTimeZone(rule.timeZone)) throw invalid("Choose a valid time zone");
      parseLocalTime(rule.localTime);
    }
    if (parsed.task.kind === "workspace_digest" && parsed.scope !== "workspace") throw invalid("Workspace digests require a workspace schedule");
    if (parsed.task.kind === "unread_digest" && parsed.scope === "workspace") throw invalid("Unread digests require a personal schedule");

    const channels = [...new Set(parsed.delivery.channels)];
    if (channels.length !== parsed.delivery.channels.length) throw invalid("Choose each delivery channel once");
    if (channels.includes("email")) {
      const account = (await db.query("SELECT email FROM agents_platform.accounts WHERE id=$1", [scope.accountId])).rows[0];
      if (!account?.email) throw new PlatformError("SCHEDULE_DESTINATION_UNAVAILABLE", 409, "Add an email address before using email delivery");
    }
    for (const channel of ["whatsapp", "telegram"] as const) {
      if (!channels.includes(channel)) continue;
      const linked = await db.query(`SELECT 1 FROM agents_platform.member_channel_links l
        JOIN agents_platform.channel_connections c ON c.id=l.connection_id AND c.organization_id=l.organization_id
        WHERE l.organization_id=$1 AND l.account_id=$2 AND l.state='active' AND c.kind=$3 AND c.state='active' LIMIT 1`,
        [scope.organizationId, scope.accountId, channel]);
      if (!linked.rowCount) throw new PlatformError("SCHEDULE_DESTINATION_UNAVAILABLE", 409, `Link ${channel} before using it for reminders`);
    }

    const ownerCap = parsed.scope === "workspace" ? 50 : 10;
    const owned = (await db.query(`SELECT count(*)::int AS count FROM agents_platform.schedules
      WHERE organization_id=$1 AND state IN ('active','paused') AND
      (($2='workspace' AND owner_kind='workspace') OR ($2='member' AND owner_kind='member' AND owner_account_id=$3))`,
      [scope.organizationId, parsed.scope, scope.accountId])).rows[0].count;
    if (owned >= ownerCap) throw new PlatformError("SCHEDULE_LIMIT", 429, "Pause or remove a schedule before creating another");
    const organizationCount = (await db.query(`SELECT count(*)::int AS count FROM agents_platform.schedules
      WHERE organization_id=$1 AND state IN ('active','paused')`, [scope.organizationId])).rows[0].count;
    if (organizationCount >= 250) throw new PlatformError("SCHEDULE_LIMIT", 429, "This workspace has reached its schedule limit");

    const maxOccurrencesPerDay = parsed.maxOccurrencesPerDay ?? (parsed.task.kind === "agent_prompt" ? 20 : 1);
    const reviewerAccountId = parsed.reviewerAccountId ?? scope.accountId;
    if (!(await db.query("SELECT 1 FROM agents_platform.memberships WHERE organization_id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE", [scope.organizationId, reviewerAccountId])).rowCount) throw deny();
    const operations = operationsForConfiguration(configuration);
    return storedScheduleSchema.parse({
      ...parsed,
      expiresAt,
      maxOccurrencesPerDay,
      reviewerAccountId,
      authority: {
        creatorAccountId: scope.accountId,
        agentId: parsed.agentId,
        versionId: parsed.versionId,
        operations,
        sourceRevisionIds: sourceAuthorityIds(configuration),
        connectedToolBindingIds: connectedToolAuthorityIds(configuration),
        createdAt: new Date(now).toISOString(),
      },
    });
  }

  private async pinModels(db: PoolClient, scope: ScheduleScope, id: string, revision: number, configuration: StoredSchedule, priorRevision?: number) {
    let routes;
    if (priorRevision !== undefined) {
      routes = await loadScheduleModelRoutes(db, scope.organizationId, id, priorRevision, configuration.versionId);
    } else {
      const version = (await db.query<VersionRecord>("SELECT * FROM agents_platform.agent_versions WHERE organization_id=$1 AND id=$2", [scope.organizationId, configuration.versionId])).rows[0]!;
      const agent = agentConfigurationSchema.parse(version.configuration);
      const ownerAccountId = configuration.scope === "member" ? scope.accountId : configuration.authority.creatorAccountId;
      const grant = executionGrantSchema.parse({
        id: randomUUID(), product: "agents", organizationId: scope.organizationId, resourceId: id, callerClientId: "agents-schedule",
        principal: { kind: "schedule", id, ownerAccountId }, versionId: configuration.versionId,
        operations: operationsForConfiguration(agent), sourceRevisionIds: sourceAuthorityIds(agent), connectedToolBindingIds: connectedToolAuthorityIds(agent),
        maxInputBytes: agent.model.maxInputBytes, maxOutputTokens: Math.max(agent.model.maxOutputTokens, 8192), maxContextTokens: contextGrantCeiling(agent),
        expiresAt: configuration.expiresAt, revokedAt: null,
      });
      routes = await resolveAcceptedModelRoutes(db, {
        organizationId: scope.organizationId, agentId: version.agent_id, product: "agents",
        selection: agent.model.selection, generation: agent.model.generation,
        layers: executionModelLayers(agent, grant).map((layer) => layer.kind === "product" ? { ...layer, reference: `schedule-revision:${id}/${revision}` } : layer),
        requiresTools: agent.tools.length > 0 || agent.connectedToolBindingIds.length > 0 || agent.skillIds.length > 0,
      });
    }
    await saveScheduleModelRoutes(db, { scheduleId: id, revision, organizationId: scope.organizationId, versionId: configuration.versionId, routes });
  }

  async list(scope: ScheduleScope) {
    await this.member(this.pool, scope);
    const rows = (await this.pool.query(`SELECT s.*,r.configuration FROM agents_platform.schedules s
      JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
      WHERE s.organization_id=$1 AND (s.owner_kind='workspace' OR s.owner_account_id=$2)
      ORDER BY s.created_at DESC,s.id`, [scope.organizationId, scope.accountId])).rows;
    return rows.map((row) => dto(row, storedScheduleSchema.parse(row.configuration)));
  }

  async get(scope: ScheduleScope, id: string) {
    const row = (await this.pool.query(`SELECT s.*,r.configuration FROM agents_platform.schedules s
      JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
      WHERE s.id=$1 AND s.organization_id=$2 AND (s.owner_kind='workspace' OR s.owner_account_id=$3)`,
      [id, scope.organizationId, scope.accountId])).rows[0];
    if (!row) throw missing();
    return dto(row, storedScheduleSchema.parse(row.configuration));
  }

  async create(scope: ScheduleScope, operationId: string, input: unknown, origin: { agentId?: string; taskId?: string } = {}) {
    z.uuid().parse(operationId);
    return transaction(this.pool, async (db) => {
      await db.query("SELECT id FROM agents_platform.organizations WHERE id=$1 FOR UPDATE", [scope.organizationId]);
      await this.member(db, scope);
      const digest = requestDigest(input);
      const existing = (await db.query(`SELECT s.*,r.configuration FROM agents_platform.schedules s
        JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=1 WHERE s.id=$1`, [operationId])).rows[0];
      if (existing) {
        if (existing.organization_id !== scope.organizationId || existing.created_by_account_id !== scope.accountId) throw deny();
        const prior = (await db.query("SELECT digest FROM agents_platform.schedule_mutations WHERE schedule_id=$1 AND operation_id=$1", [operationId])).rows[0];
        if (prior?.digest !== digest) throw new PlatformError("IDEMPOTENCY_CONFLICT", 409, "Operation changed");
        return dto(existing, storedScheduleSchema.parse(existing.configuration));
      }
      await this.assertEnabled(db, scope.organizationId);
      await this.rateLimitInTransaction(db, scope);
      const configuration = await this.validate(db, scope, input);
      const next = nextOccurrence(configuration.rule as ScheduleRule, Date.now());
      if (next === null) throw invalid("This schedule has no future run");
      const row = (await db.query(`INSERT INTO agents_platform.schedules
        (id,organization_id,owner_kind,owner_account_id,created_by_account_id,created_by_agent_id,created_by_task_id,name,state,revision,next_occurrence_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',1,$9) RETURNING *`,
        [operationId, scope.organizationId, configuration.scope, configuration.scope === "member" ? scope.accountId : null,
          scope.accountId, origin.agentId ?? null, origin.taskId ?? null, configuration.name, new Date(next)])).rows[0];
      await db.query(`INSERT INTO agents_platform.schedule_revisions
        (schedule_id,revision,agent_id,version_id,configuration,created_by_account_id) VALUES($1,1,$2,$3,$4,$5)`,
        [operationId, configuration.agentId, configuration.versionId, configuration, scope.accountId]);
      if (configuration.task.kind === "agent_prompt") await this.pinModels(db, scope, operationId, 1, configuration);
      await db.query("INSERT INTO agents_platform.schedule_timer_outbox(schedule_id,revision) VALUES($1,1)", [operationId]);
      const result = dto(row, configuration);
      await db.query("INSERT INTO agents_platform.schedule_mutations VALUES($1,$1,$2,$3)", [operationId, digest, result]);
      return result;
    });
  }

  async change(scope: ScheduleScope, id: string, operationId: string, expectedRevision: number, kind: "edit" | "pause" | "resume" | "revoke", input?: unknown) {
    z.uuid().parse(operationId);
    const result = await transaction(this.pool, async (db) => {
      await db.query("SELECT id FROM agents_platform.organizations WHERE id=$1 FOR UPDATE", [scope.organizationId]);
      await this.rateLimitInTransaction(db, scope);
      if (kind === "edit" || kind === "resume") await this.assertEnabled(db, scope.organizationId);
      const row = await this.owned(db, scope, id, true);
      const digest = requestDigest({ kind, expectedRevision, input: input ?? null });
      const prior = (await db.query("SELECT digest,result FROM agents_platform.schedule_mutations WHERE schedule_id=$1 AND operation_id=$2", [id, operationId])).rows[0];
      if (prior) {
        if (prior.digest !== digest) throw new PlatformError("IDEMPOTENCY_CONFLICT", 409, "Operation changed");
        return prior.result;
      }
      if (row.revision !== expectedRevision) throw new PlatformError("SCHEDULE_REVISION_CONFLICT", 409, "Schedule changed. Refresh and try again");
      if (row.state === "revoked") throw deny();
      const current = storedScheduleSchema.parse(row.configuration);
      let configuration = current;
      if (kind === "edit") {
        const parsed = await this.validate(db, scope, input);
        if (parsed.scope !== current.scope) throw invalid("A schedule cannot change ownership");
        configuration = parsed;
      }
      if (kind === "resume" && Date.parse(configuration.expiresAt) <= Date.now()) throw new PlatformError("SCHEDULE_EXPIRY_INVALID", 400, "This schedule has expired");
      const revision = row.revision + 1;
      const state = kind === "pause" ? "paused" : kind === "revoke" ? "revoked" : kind === "resume" ? "active" : row.state;
      const next = state === "active" ? nextOccurrence(configuration.rule as ScheduleRule, Date.now(), Date.now()) : null;
      await db.query(`INSERT INTO agents_platform.schedule_revisions(schedule_id,revision,agent_id,version_id,configuration,created_by_account_id)
        VALUES($1,$2,$3,$4,$5,$6)`, [id, revision, configuration.agentId, configuration.versionId, configuration, scope.accountId]);
      if (configuration.task.kind === "agent_prompt") await this.pinModels(db, scope, id, revision, configuration, kind === "edit" ? undefined : row.revision);
      await db.query(`UPDATE agents_platform.schedules SET revision=$2,state=$3,name=$4,next_occurrence_at=$5,updated_at=now() WHERE id=$1`,
        [id, revision, state, configuration.name, next === null ? null : new Date(next)]);
      await db.query("INSERT INTO agents_platform.schedule_timer_outbox(schedule_id,revision) VALUES($1,$2) ON CONFLICT DO NOTHING", [id, revision]);
      if (kind === "revoke") {
        await db.query(`UPDATE agents_platform.execution_grants SET revoked_at=now() WHERE principal->>'kind'='schedule' AND principal->>'id'=$1`, [id]);
      }
      const result = dto({ ...row, revision, state, name: configuration.name, next_occurrence_at: next === null ? null : new Date(next), updated_at: new Date() }, configuration);
      await db.query("INSERT INTO agents_platform.schedule_mutations VALUES($1,$2,$3,$4)", [id, operationId, digest, result]);
      return result;
    });
    if (kind === "revoke") {
      const roots = (await this.pool.query(`SELECT task_id FROM agents_platform.schedule_occurrences o
        JOIN agents_platform.tasks t ON t.id=o.task_id WHERE o.schedule_id=$1 AND t.state IN
        ('accepted','running','waiting_children','waiting_authority','waiting_review','reconciling','cancel_requested')`, [id])).rows;
      for (const root of roots) await requestTreeCancellation(this.pool, root.task_id);
    }
    return result;
  }

  async occurrences(scope: ScheduleScope, id: string) {
    await this.get(scope, id);
    return (await this.pool.query(`SELECT * FROM agents_platform.schedule_occurrences WHERE schedule_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [id])).rows.map((row) => ({
      id: row.id,
      scheduleId: row.schedule_id,
      revision: row.revision,
      status: row.status,
      scheduledAt: row.scheduled_at,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      taskId: row.task_id,
      notificationId: row.notification_id,
      result: row.result,
      errorCode: row.error_code,
      coalescedCount: row.coalesced_count,
      createdAt: row.created_at,
    }));
  }

  async skipNext(scope: ScheduleScope, id: string, operationId: string) {
    z.uuid().parse(operationId);
    return transaction(this.pool, async (db) => {
      await db.query("SELECT id FROM agents_platform.organizations WHERE id=$1 FOR UPDATE", [scope.organizationId]);
      await this.assertEnabled(db, scope.organizationId);
      await this.rateLimitInTransaction(db, scope);
      const row = await this.owned(db, scope, id, true);
      const configuration = storedScheduleSchema.parse(row.configuration);
      const digest = requestDigest({ kind: "skip-next" });
      const prior = (await db.query("SELECT digest,result FROM agents_platform.schedule_mutations WHERE schedule_id=$1 AND operation_id=$2", [id, operationId])).rows[0];
      if (prior) {
        if (prior.digest !== digest) throw new PlatformError("IDEMPOTENCY_CONFLICT", 409, "Operation changed");
        return prior.result;
      }
      if (row.state !== "active") throw new PlatformError("SCHEDULE_INACTIVE", 409, "Only an active schedule can skip a run");
      const scheduledAt = row.next_occurrence_at ? new Date(row.next_occurrence_at) : new Date();
      await db.query(`INSERT INTO agents_platform.schedule_occurrences
        (id,schedule_id,revision,occurrence_key,scheduled_at,status,error_code,started_at,completed_at)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,'skipped_stale','SCHEDULE_SKIPPED_BY_OWNER',now(),now())
        ON CONFLICT(schedule_id,occurrence_key) DO NOTHING`,
        [id, row.revision, occurrenceKey(row.revision, scheduledAt.getTime()), scheduledAt]);
      const next = nextOccurrence(configuration.rule, scheduledAt.getTime());
      await db.query("UPDATE agents_platform.schedules SET next_occurrence_at=$2,updated_at=now() WHERE id=$1", [id, next === null ? null : new Date(next)]);
      const result = dto({ ...row, next_occurrence_at: next === null ? null : new Date(next), updated_at: new Date() }, configuration);
      await db.query("INSERT INTO agents_platform.schedule_mutations VALUES($1,$2,$3,$4)", [id, operationId, digest, result]);
      return result;
    });
  }

  async preview(scope: ScheduleScope, id: string) {
    const schedule = await this.get(scope, id);
    return { nextRuns: nextOccurrences(schedule.rule as ScheduleRule, Date.now(), 3).map((value) => new Date(value).toISOString()) };
  }

  async previewRule(scope: ScheduleScope, rule: unknown) {
    await this.member(this.pool, scope);
    const parsed = scheduleRuleSchema.parse(rule);
    return { nextRuns: nextOccurrences(parsed, Date.now(), 3).map((value) => new Date(value).toISOString()) };
  }
}
