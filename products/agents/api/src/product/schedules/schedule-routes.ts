import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { PlatformError } from "../../contracts/contracts";
import { ScheduleService, scheduleInputSchema, type ScheduleScope } from "./schedules";
import type { ScheduleRuntime } from "./schedule-runtime";

export function registerScheduleRoutes(app: FastifyInstance, service: ScheduleService, runtime: ScheduleRuntime, scope: (request: FastifyRequest) => Promise<ScheduleScope>) {
  const base = "/api/organizations/:organizationId/schedules";
  const id = (request: FastifyRequest) => z.uuid().parse((request.params as { scheduleId: string }).scheduleId);
  const mutation = z.strictObject({ operationId: z.uuid(), expectedRevision: z.number().int().positive() });

  app.get(base, async (request) => ({ schedules: await service.list(await scope(request)) }));

  app.post(base, async (request, reply) => {
    const body = scheduleInputSchema.extend({ operationId: z.uuid() }).parse(request.body);
    const { operationId, ...input } = body;
    return reply.code(201).send({ schedule: await service.create(await scope(request), operationId, input) });
  });

  app.get(`${base}/:scheduleId`, async (request) => ({ schedule: await service.get(await scope(request), id(request)) }));

  app.patch(`${base}/:scheduleId`, async (request) => {
    const { operationId, expectedRevision, ...input } = scheduleInputSchema.extend(mutation.shape).parse(request.body);
    return { schedule: await service.change(await scope(request), id(request), operationId, expectedRevision, "edit", input) };
  });

  for (const kind of ["pause", "resume", "revoke"] as const) {
    app.post(`${base}/:scheduleId/${kind}`, async (request) => {
      const body = mutation.parse(request.body);
      return { schedule: await service.change(await scope(request), id(request), body.operationId, body.expectedRevision, kind) };
    });
  }

  app.get(`${base}/:scheduleId/occurrences`, async (request) => ({ occurrences: await service.occurrences(await scope(request), id(request)) }));
  app.post(`${base}/:scheduleId/run-now`, async (request) => {
    const current = await service.get(await scope(request), id(request));
    if (current.state !== "active") throw new PlatformError("SCHEDULE_INACTIVE", 409, "Only an active schedule can run now");
    return { occurrence: await runtime.occur(current.id, current.revision, new Date()) };
  });

  app.post(`${base}/:scheduleId/skip-next`, async (request) => {
    const body = z.strictObject({ operationId: z.uuid() }).parse(request.body);
    return { schedule: await service.skipNext(await scope(request), id(request), body.operationId) };
  });

  app.get(`${base}/:scheduleId/preview`, async (request) => service.preview(await scope(request), id(request)));
}
