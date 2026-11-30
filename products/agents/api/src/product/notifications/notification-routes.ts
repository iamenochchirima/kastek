import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ReadState, ReadScope } from "../inbox/read-state";
import type { NotificationScope, NotificationService } from "./notifications";

export function registerNotificationRoutes(
  app: FastifyInstance,
  notifications: NotificationService,
  readState: ReadState,
  scope: (request: FastifyRequest) => Promise<NotificationScope & ReadScope>,
) {
  const base = "/api/organizations/:organizationId";
  const notificationId = (request: FastifyRequest) => z.uuid().parse((request.params as { notificationId: string }).notificationId);
  const conversationId = (request: FastifyRequest) => z.uuid().parse((request.params as { conversationId: string }).conversationId);

  app.get(`${base}/notifications`, async (request) => ({ notifications: await notifications.list(await scope(request)) }));

  app.get(`${base}/notification-preferences`, async (request) => notifications.getPreferences(await scope(request)));

  app.put(`${base}/notification-preferences`, async (request) => notifications.putPreferences(await scope(request), request.body));

  app.get(`${base}/notification-defaults`, async (request) => notifications.getWorkspaceDefaults(await scope(request)));

  app.put(`${base}/notification-defaults`, async (request) => notifications.putWorkspaceDefaults(await scope(request), request.body));

  app.get(`${base}/member-notification-templates`, async (request) => ({ templates: await notifications.getMemberNotificationTemplates(await scope(request)) }));

  app.put(`${base}/member-notification-templates`, async (request) => ({ templates: await notifications.putMemberNotificationTemplate(await scope(request), request.body) }));

  app.post(`${base}/notifications/:notificationId/acknowledge`, async (request) => ({
    notification: await notifications.acknowledge(await scope(request), notificationId(request)),
  }));

  app.post(`${base}/customer-conversations/read-all`, async (request) => readState.markAllRead(await scope(request)));

  app.post(`${base}/customer-conversations/:conversationId/read`, async (request) => {
    const body = z.strictObject({ throughSequence: z.number().int().min(0) }).parse(request.body);
    return readState.markRead(await scope(request), conversationId(request), body.throughSequence);
  });

  app.get(`${base}/customer-conversations/unread-count`, async (request) => readState.unreadCount(await scope(request)));
}
