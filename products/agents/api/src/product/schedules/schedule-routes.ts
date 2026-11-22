import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { PlatformError } from "../../contracts/contracts";
import { scheduleEvent } from "./observability";
import { ScheduleService, scheduleInputSchema, scheduleRuleSchema, type ScheduleScope } from "./schedules";
import type { ScheduleRuntime } from "./schedule-runtime";

export function registerScheduleRoutes(app: FastifyInstance, service: ScheduleService, runtime: ScheduleRuntime, scope: (request: FastifyRequest) => Promise<ScheduleScope>) {
  const base = "/api/organizations/:organizationId/schedules";
  const id = (request: FastifyRequest) => z.uuid().parse((request.params as { scheduleId: string }).scheduleId);
  const mutation = z.strictObject({ operationId: z.uuid(), expectedRevision: z.number().int().positive() });

  app.get(base, async (request) => ({ schedules: await service.list(await scope(request)) }));

  app.get(`${base}/settings`, async (request) => service.getSettings(await scope(request)));

  app.put(`${base}/settings`, async (request) => service.setSettings(await scope(request), request.body));

  app.post(`${base}/rule-preview`, async (request) => service.previewRule(await scope(request), z.strictObject({ rule: scheduleRuleSchema }).parse(request.body).rule));

  app.get(`${base}/health`, async (request) => {
    const current = await scope(request);
    const [schedules, occurrences, notifications] = await Promise.all([
      service.pool.query("SELECT active,paused,revoked,expired,auto_paused FROM agents_platform.schedule_health WHERE organization_id=$1", [current.organizationId]),
      service.pool.query("SELECT status,count FROM agents_platform.schedule_occurrence_health WHERE organization_id=$1 ORDER BY status", [current.organizationId]),
      service.pool.query("SELECT channel,state,count FROM agents_platform.notification_channel_health WHERE organization_id=$1 ORDER BY channel,state", [current.organizationId]),
    ]);
    return { schedules: schedules.rows[0] ?? { active: 0, paused: 0, revoked: 0, expired: 0, auto_paused: 0 },
      occurrences: occurrences.rows, notifications: notifications.rows };
  });

  app.post(base, async (request, reply) => {
    const body = scheduleInputSchema.extend({ operationId: z.uuid() }).parse(request.body);
    const { operationId, ...input } = body;
    const schedule = await service.create(await scope(request), operationId, input);
    scheduleEvent("schedule.created", { scheduleId: schedule.id, organizationId: schedule.organizationId, scope: schedule.scope, taskKind: schedule.task.kind, ruleKind: schedule.rule.kind });
    return reply.code(201).send({ schedule });
  });

  app.get(`${base}/:scheduleId`, async (request) => ({ schedule: await service.get(await scope(request), id(request)) }));

  app.patch(`${base}/:scheduleId`, async (request) => {
    const { operationId, expectedRevision, ...input } = scheduleInputSchema.extend(mutation.shape).parse(request.body);
    const schedule = await service.change(await scope(request), id(request), operationId, expectedRevision, "edit", input);
    scheduleEvent("schedule.updated", { scheduleId: schedule.id, organizationId: schedule.organizationId, revision: schedule.revision });
    return { schedule };
  });

  for (const kind of ["pause", "resume", "revoke"] as const) {
    app.post(`${base}/:scheduleId/${kind}`, async (request) => {
      const body = mutation.parse(request.body);
      const schedule = await service.change(await scope(request), id(request), body.operationId, body.expectedRevision, kind);
      scheduleEvent(`schedule.${kind === "revoke" ? "revoked" : kind === "pause" ? "paused" : "resumed"}`, { scheduleId: schedule.id, organizationId: schedule.organizationId, revision: schedule.revision });
      return { schedule };
    });
  }

  app.get(`${base}/:scheduleId/occurrences`, async (request) => ({ occurrences: await service.occurrences(await scope(request), id(request)) }));

  app.post(`${base}/:scheduleId/dry-run`, async (request) => {
    await service.get(await scope(request), id(request));
    return runtime.dryRun(id(request));
  });

  app.post(`${base}/:scheduleId/run-now`, async (request) => {
    const actor = await scope(request);
    const current = await service.get(actor, id(request));
    await service.rateLimit(actor);
    if (current.state !== "active") throw new PlatformError("SCHEDULE_INACTIVE", 409, "Only an active schedule can run now");
    const occurrence = await runtime.occur(current.id, current.revision, new Date());
    scheduleEvent("schedule.run_now", { scheduleId: current.id, organizationId: current.organizationId, status: occurrence?.status ?? "none" });
    return { occurrence };
  });

  app.post(`${base}/:scheduleId/skip-next`, async (request) => {
    const body = z.strictObject({ operationId: z.uuid() }).parse(request.body);
    const schedule = await service.skipNext(await scope(request), id(request), body.operationId);
    scheduleEvent("schedule.skip_next", { scheduleId: schedule.id, organizationId: schedule.organizationId, nextOccurrenceAt: schedule.nextOccurrenceAt });
    return { schedule };
  });

  app.get(`${base}/:scheduleId/preview`, async (request) => service.preview(await scope(request), id(request)));
}
