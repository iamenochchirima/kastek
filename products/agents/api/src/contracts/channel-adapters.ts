import { z } from "zod";

export const channelKindSchema = z.enum(["website", "whatsapp", "telegram", "facebook", "instagram"]);
export type ChannelKind = z.infer<typeof channelKindSchema>;
export type MessagingChannelKind = Exclude<ChannelKind, "website">;
const externalId = z.string().min(1).max(512).refine(value => !/[\u0000-\u001f\u007f]/.test(value));
export const channelAttachmentSchema = z.strictObject({
  kind: z.enum(["image", "audio", "video", "document"]),
  providerType: z.string().max(64).optional(),
  providerMediaId: externalId.optional(), url: z.url().optional(),
  mimeType: z.string().max(128).optional(), fileName: z.string().max(256).optional(),
});
export type ChannelAttachment = z.infer<typeof channelAttachmentSchema>;
export const channelWebhookEventSchema = z.strictObject({
  kind: z.enum(["message", "receipt", "interaction"]),
  assetId: externalId, eventId: externalId,
  externalConversationId: externalId, senderId: externalId,
  privateChat: z.boolean().optional(), senderLabel: externalId.optional(),
  occurredAt: z.iso.datetime().nullable(), providerMessageId: externalId.nullable(),
  text: z.string().max(32768).optional(), attachments: z.array(channelAttachmentSchema).max(16).default([]),
  replyToProviderMessageId: externalId.optional(), echo: z.boolean().default(false),
  status: z.enum(["accepted", "sent", "delivered", "read", "failed"]).optional(),
  receiptWatermark: z.string().max(128).optional(),
  errorCode: z.string().max(128).optional(), interaction: z.string().max(4096).optional(),
  callbackQueryId: externalId.optional(),
});
export type ChannelWebhookEvent = z.infer<typeof channelWebhookEventSchema>;
/** Public post/media comments are not private conversations and never enter the Inbox task path. */
export const channelCommentEventSchema = z.strictObject({
  provider: z.enum(["facebook", "instagram"]),
  assetId: externalId, eventId: externalId,
  providerCommentId: externalId, providerPostId: externalId,
  parentProviderCommentId: externalId.optional(),
  authorProviderId: externalId, authorName: z.string().max(256).optional(),
  body: z.string().max(32768), permalink: z.string().max(2048).optional(),
  occurredAt: z.iso.datetime().nullable(),
  change: z.enum(["created", "edited", "deleted"]).default("created"),
});
export type ChannelCommentEvent = z.infer<typeof channelCommentEventSchema>;
export interface ChannelCommentSendRequest { assetId: string; commentId: string; text: string }
export interface ChannelWebhookRequest {
  rawBody: Uint8Array;
  headers: Readonly<Record<string, string | undefined>>;
  secrets: { appSecret?: string; webhookSecret?: string; verifyToken?: string };
}
export interface ChannelSendRequest {
  assetId: string; recipientId: string; text: string;
  attachments?: ChannelAttachment[]; replyToProviderMessageId?: string;
  template?: { name: string; language: string; components?: unknown[] };
  buttons?: {title:string;payload:string}[];
  toolReview?: {id:string;taskId:string;requestDigest:string};
  enquiryReview?: {id:string;taskId:string;requestDigest:string};
}
export const channelButtonsSchema=z.array(z.strictObject({title:z.string().min(1).max(20).refine(value=>!/[\x00-\x1f\x7f]/.test(value)),payload:z.string().min(1).max(64).refine(value=>Buffer.byteLength(value)<=64&&!/[\x00-\x1f\x7f]/.test(value))})).min(1).max(2);
/** Private invocation data. Product code supplies an authorized bounded fetch and current credentials. */
export interface ChannelProviderContext {
  credential: string; fetch: typeof globalThis.fetch; signal?: AbortSignal;
  mode?: "meta" | "instagram_login"; apiVersion?: string; pageId?: string;
  /** Server-authorized provider policy effect; never accepted from a customer or Inbox request. */
  messageTag?: "HUMAN_AGENT";
}
export interface ChannelSendResult { providerMessageId: string | null; status: "accepted" | "unknown" }
export interface ChannelProviderAdapter {
  readonly kind: MessagingChannelKind;
  verifyWebhook(request: ChannelWebhookRequest): void;
  verifyChallenge?(query: Readonly<Record<string, string | undefined>>, verifyToken: string): string;
  normalize(payload: unknown, context?: { assetId: string }): ChannelWebhookEvent[];
  normalizeComments?(payload: unknown): ChannelCommentEvent[];
  /** Reviewed public comment reply. The caller supplies the exact comment and text. */
  sendComment?(request: ChannelCommentSendRequest, context: ChannelProviderContext): Promise<ChannelSendResult>;
  send(request: ChannelSendRequest, context: ChannelProviderContext): Promise<ChannelSendResult>;
}
export class ChannelAdapterError extends Error {
  constructor(readonly code: string, readonly outcome: "rejected" | "unknown", readonly status = 502,
    readonly retryAfterMs?: number) { super(code); this.name = "ChannelAdapterError"; }
}
