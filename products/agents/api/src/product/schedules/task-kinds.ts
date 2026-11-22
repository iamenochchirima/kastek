import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { DigestResult, ReadState } from "../inbox/read-state";
import type { NotificationChannel, NotificationService } from "../notifications/notifications";

const digestChannelSchema = z.enum(["website", "whatsapp", "telegram", "facebook", "instagram"]);

export const agentPromptTaskSchema = z.strictObject({
  kind: z.literal("agent_prompt"), version: z.literal(1).default(1),
  instruction: z.string().trim().min(1).max(8192),
});
export const unreadDigestTaskSchema = z.strictObject({
  kind: z.literal("unread_digest"), version: z.literal(1).default(1),
  channels: z.array(digestChannelSchema).min(1).max(5).optional(),
  maxItems: z.number().int().min(1).max(50).default(20),
  includePreviews: z.boolean().default(false),
  windowHours: z.number().int().min(1).max(168).optional(),
});
export const workspaceDigestTaskSchema = z.strictObject({
  kind: z.literal("workspace_digest"), version: z.literal(1).default(1),
  states: z.array(z.enum(["automation_active", "handoff_pending", "human_owned"])).min(1).max(3).optional(),
  maxItems: z.number().int().min(1).max(50).default(20),
  windowHours: z.number().int().min(1).max(168).optional(),
});

export const scheduleTaskSchema = z.discriminatedUnion("kind", [agentPromptTaskSchema, unreadDigestTaskSchema, workspaceDigestTaskSchema]);
export type ScheduleTask = z.infer<typeof scheduleTaskSchema>;

export interface TaskSchedule {
  id: string;
  revision: number;
  scheduledAt: Date;
  organizationId: string;
  ownerKind: string;
  ownerAccountId: string;
  name: string;
  delivery: { channels: NotificationChannel[]; fallbackOrder?: NotificationChannel[]; acknowledgementWindowHours: number };
}
export interface TaskExecutionContext {
  db: PoolClient;
  task: ScheduleTask;
  schedule: TaskSchedule;
  readState: Pick<ReadState, "digest" | "workspaceDigest">;
  notifications: Pick<NotificationService, "createInTransaction" | "resolveChannels">;
}
export interface TaskOutcome {
  status: "completed" | "accepted";
  notificationId?: string;
  taskId?: string;
  result: Record<string, unknown>;
}
export interface TaskKindDefinition {
  schema: z.ZodType<ScheduleTask>;
  output: z.ZodTypeAny;
  executor: "admission" | ((context: TaskExecutionContext) => Promise<TaskOutcome>);
  render: (input: { name: string; organizationId: string; result: DigestResult | { taskId: string } }) => { title: string; body: string; link: string };
  noOp: (result: unknown) => boolean;
  authority: { model: boolean; scope: "member" | "workspace" | "either" };
}

export function deliveryChannels(delivery: TaskSchedule["delivery"]): NotificationChannel[] {
  const order = delivery.fallbackOrder?.length ? delivery.fallbackOrder : delivery.channels;
  const selected = new Set<NotificationChannel>(delivery.channels);
  const ordered = order.filter((channel) => selected.has(channel));
  for (const channel of delivery.channels) if (!ordered.includes(channel)) ordered.push(channel);
  return ordered;
}

function digestResult(digest: DigestResult, query: Record<string, unknown>) {
  return { totalUnread: digest.totalUnread, truncated: digest.truncated, query, digest: createHash("sha256").update(JSON.stringify(digest)).digest("hex") };
}

async function unreadDigest(context: TaskExecutionContext): Promise<TaskOutcome> {
  if (context.task.kind !== "unread_digest") throw new Error("TASK_KIND_MISMATCH");
  const digest = await context.readState.digest({ accountId: context.schedule.ownerAccountId, organizationId: context.schedule.organizationId }, {
    channels: context.task.channels,
    maxItems: context.task.maxItems,
    includePreviews: context.task.includePreviews,
    since: context.task.windowHours ? new Date(context.schedule.scheduledAt.getTime() - context.task.windowHours * 3_600_000) : undefined,
  });
  if (digest.totalUnread === 0) return { status: "completed", result: { noChange: true } };
  const definition = taskKindDefinitions.unread_digest;
  const rendered = definition.render({ name: context.schedule.name, organizationId: context.schedule.organizationId, result: digest });
  const preferred = await context.notifications.resolveChannels(context.db, context.schedule.organizationId, context.schedule.ownerAccountId, deliveryChannels(context.schedule.delivery));
  const notification = await context.notifications.createInTransaction(context.db, {
    organizationId: context.schedule.organizationId,
    audienceKind: context.schedule.ownerKind === "member" ? "member" : "workspace",
    recipientAccountId: context.schedule.ownerKind === "member" ? context.schedule.ownerAccountId : null,
    kind: "schedule_digest",
    sourceKind: "schedule_occurrence",
    sourceId: context.schedule.id,
    title: rendered.title,
    body: rendered.body,
    data: { ...digest, link: rendered.link },
    channels: preferred.length ? preferred : ["in_app"],
    acknowledgementWindowHours: context.schedule.delivery.acknowledgementWindowHours,
    idempotencyKey: `schedule:${context.schedule.id}:${context.schedule.revision}:${context.schedule.scheduledAt.getTime()}`,
  });
  return { status: "completed", notificationId: notification.id,
    result: digestResult(digest, { channels: context.task.channels ?? null, maxItems: context.task.maxItems, includePreviews: context.task.includePreviews, windowHours: context.task.windowHours ?? null }) };
}

async function workspaceDigest(context: TaskExecutionContext): Promise<TaskOutcome> {
  if (context.task.kind !== "workspace_digest") throw new Error("TASK_KIND_MISMATCH");
  const digest = await context.readState.workspaceDigest(context.schedule.organizationId, {
    states: context.task.states,
    maxItems: context.task.maxItems,
    since: context.task.windowHours ? new Date(context.schedule.scheduledAt.getTime() - context.task.windowHours * 3_600_000) : undefined,
  });
  if (digest.totalUnread === 0) return { status: "completed", result: { noChange: true } };
  const definition = taskKindDefinitions.workspace_digest;
  const rendered = definition.render({ name: context.schedule.name, organizationId: context.schedule.organizationId, result: digest });
  const notification = await context.notifications.createInTransaction(context.db, {
    organizationId: context.schedule.organizationId,
    audienceKind: "workspace",
    recipientAccountId: null,
    kind: "schedule_digest",
    sourceKind: "schedule_occurrence",
    sourceId: context.schedule.id,
    title: rendered.title,
    body: rendered.body,
    data: { ...digest, link: rendered.link },
    channels: deliveryChannels(context.schedule.delivery),
    acknowledgementWindowHours: context.schedule.delivery.acknowledgementWindowHours,
    idempotencyKey: `schedule:${context.schedule.id}:${context.schedule.revision}:${context.schedule.scheduledAt.getTime()}`,
  });
  return { status: "completed", notificationId: notification.id,
    result: digestResult(digest, { states: context.task.states ?? null, maxItems: context.task.maxItems, windowHours: context.task.windowHours ?? null }) };
}

export const taskKindDefinitions = {
  agent_prompt: {
    schema: agentPromptTaskSchema,
    output: z.strictObject({ taskId: z.uuid() }),
    executor: "admission" as const,
    render: ({ organizationId }: { name: string; organizationId: string }) => ({ title: "Scheduled task completed", body: "Open the task to review the result.", link: `/app/${organizationId}/tasks` }),
    noOp: () => false,
    authority: { model: true, scope: "either" as const },
  },
  unread_digest: {
    schema: unreadDigestTaskSchema,
    output: z.strictObject({
      totalUnread: z.number().int().nonnegative(), truncated: z.boolean(),
      query: z.record(z.string(), z.unknown()), digest: z.string().regex(/^[a-f0-9]{64}$/),
    }).or(z.strictObject({ noChange: z.literal(true) })),
    executor: unreadDigest,
    render: ({ organizationId, result }: { name: string; organizationId: string; result: DigestResult | { taskId: string } }) => {
      const digest = result as DigestResult;
      return {
        title: digest.totalUnread === 1 ? "1 unread conversation" : `${digest.totalUnread} unread conversations`,
        body: digest.truncated ? `Showing ${digest.conversations.length} of ${digest.totalUnread}. Open the inbox to review.` : "Open the inbox to review.",
        link: `/app/${organizationId}/inbox`,
      };
    },
    noOp: (result: unknown) => Boolean((result as { noChange?: boolean } | null)?.noChange),
    authority: { model: false, scope: "either" as const },
  },
  workspace_digest: {
    schema: workspaceDigestTaskSchema,
    output: z.strictObject({
      totalUnread: z.number().int().nonnegative(), truncated: z.boolean(),
      query: z.record(z.string(), z.unknown()), digest: z.string().regex(/^[a-f0-9]{64}$/),
    }).or(z.strictObject({ noChange: z.literal(true) })),
    executor: workspaceDigest,
    render: ({ organizationId, result }: { name: string; organizationId: string; result: DigestResult | { taskId: string } }) => {
      const digest = result as DigestResult;
      return {
        title: digest.totalUnread === 1 ? "1 conversation needs attention" : `${digest.totalUnread} conversations need attention`,
        body: "Open the inbox to review.",
        link: `/app/${organizationId}/inbox`,
      };
    },
    noOp: (result: unknown) => Boolean((result as { noChange?: boolean } | null)?.noChange),
    authority: { model: false, scope: "workspace" as const },
  },
} satisfies Record<ScheduleTask["kind"], TaskKindDefinition>;

export const taskKindDefinition = (kind: ScheduleTask["kind"]) => taskKindDefinitions[kind];
