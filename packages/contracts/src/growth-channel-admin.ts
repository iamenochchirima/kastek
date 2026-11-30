import { z } from "zod";

const bounded = (max: number) => z.string().trim().min(1).max(max);
const actor = z.strictObject({
  issuer: z.string().url().max(512),
  subject: bounded(512),
});
const base = {
  version: z.literal("1"),
  requestId: z.uuid(),
  actor,
  growthOrganizationId: bounded(128),
};
const connectionId = z.uuid();
const expectedRevision = z.number().int().positive();
const botToken = z.string().regex(/^\d+:[A-Za-z0-9_-]{1,256}$/);

export const growthChannelAdminRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    ...base,
    operation: z.literal("telegram.connect"),
    name: bounded(120),
    botToken,
  }),
  z.strictObject({
    ...base,
    operation: z.literal("telegram.health"),
    connectionId,
    expectedRevision,
  }),
  z.strictObject({
    ...base,
    operation: z.literal("telegram.rotate"),
    connectionId,
    expectedRevision,
    botToken,
  }),
  z.strictObject({
    ...base,
    operation: z.literal("telegram.disconnect"),
    connectionId,
    expectedRevision,
  }),
  z.strictObject({
    ...base,
    operation: z.literal("channel.list"),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("assistant.target"),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("channel.bind"),
    connectionId,
    expectedRevision,
  }),
  z.strictObject({
    ...base,
    operation: z.literal("channel.unbind"),
    connectionId,
  }),
  z.strictObject({
    ...base,
    operation: z.literal("growth.link"),
    provider: z.enum(["whatsapp", "facebook", "instagram"]),
    connectionId: z.string().trim().min(1).max(128),
    providerAssetId: z.string().trim().min(1).max(512),
    permissionRevision: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(120),
    providerMode: z.enum(["meta", "instagram_login"]),
    grantId: z.uuid(),
    intentId: z.uuid(),
    growthRequestId: z.uuid(),
    exchangeRequestId: z.uuid(),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("growth.unlink"),
    connectionId,
    expectedRevision: expectedRevision.optional(),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("comment.list"),
    provider: z.enum(["facebook", "instagram"]).optional(),
    state: z.enum(["received", "drafting", "awaiting_review", "replied", "failed", "unknown", "hidden", "deleted"]).optional(),
    cursor: z.uuid().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("comment.draft"),
    commentId: z.uuid(),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("comment.reply"),
    commentId: z.uuid(),
    text: z.string().trim().min(1).max(8000),
    requestKey: z.uuid(),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("social.create"),
    provider: z.enum(["facebook", "instagram"]),
    connectionId: z.string().trim().min(1).max(128),
    providerAssetId: z.string().trim().min(1).max(512),
    providerMode: z.enum(["meta", "instagram_login"]),
    name: z.string().trim().min(1).max(120),
    connectionName: z.string().trim().min(1).max(120),
    instructions: z.string().trim().min(1).max(4000),
    scope: z.enum(["comments", "messages", "both"]),
    permissionRevision: z.string().min(1).max(128),
    grantId: z.uuid(),
    intentId: z.uuid(),
    growthRequestId: z.uuid(),
    exchangeRequestId: z.uuid(),
  }),
  z.strictObject({
    ...base,
    operation: z.literal("social.list"),
  }),
]);

export type GrowthChannelAdminRequest = z.infer<
  typeof growthChannelAdminRequestSchema
>;

export const growthChannelAdminConnectionSchema = z.object({
  id: z.uuid(),
  organizationId: z.uuid(),
  kind: z.string().min(1).max(40),
  name: z.string().min(1).max(120),
  assetId: z.string().max(512).nullable(),
  mode: z.string().min(1).max(40),
  state: z.string().min(1).max(40),
  revision: z.number().int().positive(),
  credentialRevision: z.number().int().nonnegative(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string().min(20).max(40),
  updatedAt: z.string().min(20).max(40),
});

export const growthChannelAdminDeploymentSchema = z.object({
  id: z.uuid(),
  organizationId: z.uuid(),
  connectionId: z.uuid(),
  agentId: z.uuid(),
  versionId: z.uuid(),
  state: z.string().min(1).max(40),
  revision: z.number().int().positive(),
  createdAt: z.string().min(20).max(40),
  updatedAt: z.string().min(20).max(40),
});

export const growthChannelCommentReplySchema = z.object({
  id: z.uuid(),
  body: z.string().max(8000),
  state: z.enum(["draft", "pending", "sending", "sent", "failed", "unknown", "suppressed"]),
  providerReplyId: z.string().max(512).nullable(),
  createdAt: z.string().min(20).max(40),
  sentAt: z.string().min(20).max(40).nullable(),
  errorCode: z.string().max(128).nullable(),
});

export const growthChannelCommentSchema = z.object({
  id: z.uuid(),
  connectionId: z.uuid(),
  connectionName: z.string().max(256),
  agentId: z.uuid(),
  provider: z.enum(["facebook", "instagram"]),
  providerPostId: z.string().max(512),
  parentProviderCommentId: z.string().max(512).nullable(),
  authorName: z.string().max(256).nullable(),
  body: z.string().max(32768),
  permalink: z.string().max(2048).nullable(),
  occurredAt: z.string().min(20).max(40).nullable(),
  updatedAt: z.string().min(20).max(40),
  state: z.enum(["received", "drafting", "awaiting_review", "replied", "failed", "unknown", "hidden", "deleted"]),
  lastErrorCode: z.string().max(128).nullable(),
  draft: growthChannelCommentReplySchema.nullable(),
  lastReply: growthChannelCommentReplySchema.nullable(),
});

export const growthChannelSocialAgentSchema = z.object({
  agentId: z.uuid(),
  name: z.string().max(120),
  provider: z.enum(["facebook", "instagram"]),
  connectionId: z.uuid(),
  providerAssetId: z.string().max(512),
  state: z.string().max(40),
  comments: z.boolean(),
  messages: z.boolean(),
  grantId: z.uuid(),
});

export const growthChannelAdminResponseSchema = z.object({
  version: z.literal("1"),
  requestId: z.uuid(),
  operation: z.string().min(1).max(80),
  connection: growthChannelAdminConnectionSchema.optional(),
  connections: z.array(growthChannelAdminConnectionSchema).max(100).optional(),
  deployment: growthChannelAdminDeploymentSchema.optional(),
  deployments: z.array(growthChannelAdminDeploymentSchema).max(100).optional(),
  comments: z.array(growthChannelCommentSchema).max(100).optional(),
  agents: z.array(growthChannelSocialAgentSchema).max(100).optional(),
  reply: growthChannelCommentReplySchema.optional(),
  nextCursor: z.string().max(128).nullable().optional(),
  targetAgentId: z.uuid().optional(),
  status: z.string().min(1).max(40).optional(),
}).strict();

export type GrowthChannelAdminResponse = z.infer<
  typeof growthChannelAdminResponseSchema
>;

export function parseGrowthChannelAdminRequest(
  value: unknown,
): GrowthChannelAdminRequest {
  return growthChannelAdminRequestSchema.parse(value);
}

export function parseGrowthChannelAdminResponse(
  value: unknown,
): GrowthChannelAdminResponse {
  return growthChannelAdminResponseSchema.parse(value);
}
