import type { Pool } from "pg";
import { z } from "zod";
import { PlatformError } from "../contracts/contracts";
import type { Execution } from "../contracts/execution";
import { ReadState } from "../product/inbox/read-state";
import { NotificationService } from "../product/notifications/notifications";
import { ScheduleRuntime } from "../product/schedules/schedule-runtime";
import { ScheduleService, scheduleDeliverySchema, scheduleInputSchema, scheduleRuleSchema, scheduleTaskSchema } from "../product/schedules/schedules";

const createInput = scheduleInputSchema.omit({ agentId: true, versionId: true });
const scheduleId = z.strictObject({ scheduleId: z.uuid() });
const listInput = z.strictObject({ scope: z.enum(["member", "workspace"]).optional() });
const updateInput = z.looseObject({ scheduleId: z.uuid(), name: z.string().trim().min(1).max(120).optional(), task: scheduleTaskSchema.optional(),
  rule: scheduleRuleSchema.optional(), delivery: scheduleDeliverySchema.optional(), expiresAt: z.iso.datetime({ offset: true }).optional(),
  maxOccurrencesPerDay: z.number().int().min(1).max(20).optional(), reviewerAccountId: z.uuid().optional() });

async function actingAccount(pool: Pool, execution: Execution): Promise<string> {
  const principal = execution.task.principal;
  if (principal.kind === "schedule") return principal.ownerAccountId;
  if (principal.kind === "human") {
    const row = (await pool.query(`SELECT a.id FROM agents_platform.accounts a
      JOIN agents_platform.memberships m ON m.account_id=a.id AND m.organization_id=$3 AND m.revoked_at IS NULL
      WHERE a.issuer=$1 AND a.subject=$2`, [principal.issuer, principal.subject, execution.task.organization_id])).rows[0];
    if (row) return row.id;
  }
  throw new PlatformError("SCHEDULE_ACCESS_DENIED", 403, "Schedule access is unavailable");
}

export async function executeScheduleTool(pool: Pool, execution: Execution, operationId: string, name: string, input: unknown): Promise<unknown> {
  const accountId = await actingAccount(pool, execution);
  const scope = { accountId, organizationId: execution.task.organization_id };
  const service = new ScheduleService(pool);
  if (name === "schedule.list") {
    const body = listInput.parse(input);
    const schedules = await service.list(scope);
    return { schedules: body.scope ? schedules.filter((schedule) => schedule.scope === body.scope) : schedules };
  }
  if (name === "schedule.create") {
    const body = createInput.parse(input);
    return { schedule: await service.create(scope, operationId, { ...body, agentId: execution.agentId, versionId: execution.task.version_id }, { agentId: execution.agentId, taskId: execution.task.id }) };
  }
  if (name === "schedule.update") {
    const body = updateInput.parse(input);
    const current = await service.get(scope, body.scheduleId);
    return { schedule: await service.change(scope, body.scheduleId, operationId, current.revision, "edit", {
      name: body.name ?? current.name,
      scope: current.scope,
      agentId: current.agentId,
      versionId: current.versionId,
      task: body.task ?? current.task,
      rule: body.rule ?? current.rule,
      delivery: body.delivery ?? current.delivery,
      expiresAt: body.expiresAt ?? current.expiresAt,
      maxOccurrencesPerDay: body.maxOccurrencesPerDay ?? current.maxOccurrencesPerDay,
      ...(body.reviewerAccountId ?? current.reviewerAccountId ? { reviewerAccountId: body.reviewerAccountId ?? current.reviewerAccountId } : {}),
    }) };
  }
  const { scheduleId: id } = scheduleId.parse(input);
  if (name === "schedule.get") return { schedule: await service.get(scope, id) };
  if (name === "schedule.preview") return service.preview(scope, id);
  if (name === "schedule.run_now") {
    const current = await service.get(scope, id);
    await service.rateLimit(scope);
    if (current.state !== "active") throw new PlatformError("SCHEDULE_INACTIVE", 409, "Only an active schedule can run now");
    const runtime = new ScheduleRuntime(pool, new ReadState(pool), new NotificationService(pool));
    return { occurrence: await runtime.occur(current.id, current.revision, new Date()) };
  }
  if (name === "schedule.skip_next") return { schedule: await service.skipNext(scope, id, operationId) };
  if (name === "schedule.pause" || name === "schedule.resume" || name === "schedule.revoke") {
    const current = await service.get(scope, id);
    return { schedule: await service.change(scope, id, operationId, current.revision, name.slice("schedule.".length) as "pause" | "resume" | "revoke") };
  }
  throw new PlatformError("TOOL_DENIED", 403, "Schedule tool is unavailable");
}
