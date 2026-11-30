import { z } from "zod";

export const commentReplyModeSchema = z.enum(["draft", "shadow", "auto"]);
export type CommentReplyMode = z.infer<typeof commentReplyModeSchema>;

export const commentPolicyInputSchema = z.strictObject({
  expectedRevision: z.number().int().positive().optional(),
  mode: commentReplyModeSchema,
  allowedIntents: z.array(z.enum(["hours", "location", "delivery", "contact"])).min(0).max(4),
  blockedTopics: z.array(z.string().trim().min(1).max(80)).max(30),
  maxAutoRepliesPerHour: z.number().int().min(1).max(100),
});
export type CommentPolicyInput = z.infer<typeof commentPolicyInputSchema>;

export type CommentPolicy = CommentPolicyInput & {
  organizationId: string; agentId: string; revision: number; updatedBy: string; updatedAt: string;
};

export type CommentDecision = {
  decision: "auto" | "shadow" | "review";
  intent: "hours" | "location" | "delivery" | "contact" | null;
  reason: string;
};

const intentKeywords: Record<"hours" | "location" | "delivery" | "contact", RegExp> = {
  hours: /\b(hours?|open|opening|close|closing|trading|what time|when do you|closed)\b/i,
  location: /\b(where|address|located|location|directions|find you|parking)\b/i,
  delivery: /\b(deliver|delivery|shipping|ship|collect|pickup|pick up|drop off|deliveries)\b/i,
  contact: /\b(phone|number|email|contact|whatsapp|call you|reach you)\b/i,
};

// These topics always go to a person, even if the custom blocked list is empty.
const sensitiveTopics = /\b(refund|complaint|complain|lawyer|legal|sue|medical|doctor|hospital|diagnosis|account|password|invoice|payment failed|chargeback|cancel my|order number|tracking|allergic|allergy|abuse|threat)\b/i;
const link = /\bhttps?:\/\/|\bwww\./i;

export const defaultCommentPolicy = (organizationId: string, agentId: string, updatedBy: string): CommentPolicy => ({
  organizationId, agentId, mode: "draft", allowedIntents: ["hours", "location", "delivery"],
  blockedTopics: [], maxAutoRepliesPerHour: 5, revision: 1, updatedBy, updatedAt: new Date(0).toISOString(),
});

export function classifyComment(comment: { body: string; parentProviderCommentId: string | null }, policy: CommentPolicy): CommentDecision {
  const body = comment.body.trim();
  if (!body) return { decision: "review", intent: null, reason: "empty_comment" };
  if (body.length > 1500) return { decision: "review", intent: null, reason: "comment_too_long" };
  if (link.test(body)) return { decision: "review", intent: null, reason: "link_in_comment" };
  if (sensitiveTopics.test(body)) return { decision: "review", intent: null, reason: "sensitive_topic" };
  const blocked = policy.blockedTopics.find(topic => body.toLocaleLowerCase().includes(topic.toLocaleLowerCase()));
  if (blocked) return { decision: "review", intent: null, reason: "blocked_topic" };
  const match = (["hours", "location", "delivery", "contact"] as const).find(intent =>
    policy.allowedIntents.includes(intent) && intentKeywords[intent].test(body));
  if (!match) return { decision: "review", intent: null, reason: "intent_not_allowed" };
  if (policy.mode === "draft") return { decision: "review", intent: match, reason: "draft_mode" };
  return { decision: policy.mode, intent: match, reason: `${policy.mode}_mode` };
}
