import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ActionScope } from "../../contracts/connections";
import type { ChannelComments } from "./channel-comments";

export function registerChannelCommentRoutes(app: FastifyInstance, options: {
  comments: ChannelComments;
  resolveScope(request: FastifyRequest): Promise<ActionScope>;
}): void {
  const base = "/api/organizations/:organizationId/agents/:agentId/comments";
  const params = (request: FastifyRequest) => z.object({ agentId: z.uuid(), commentId: z.uuid() }).parse(request.params);
  app.get(base, async request => {
    const { agentId } = z.object({ agentId: z.uuid() }).parse(request.params);
    const query = z.object({
      provider: z.enum(["facebook", "instagram"]).optional(),
      state: z.enum(["received", "drafting", "awaiting_review", "replied", "failed", "unknown", "hidden", "deleted"]).optional(),
      postId: z.string().min(1).max(512).optional(),
      cursor: z.uuid().optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }).parse(request.query);
    return options.comments.list(await options.resolveScope(request), agentId, query);
  });
  app.get(`${base}/:commentId`, async request => {
    const { agentId, commentId } = params(request);
    return { comment: await options.comments.get(await options.resolveScope(request), agentId, commentId) };
  });
  app.get(`${base}/policy`, async request => {
    const { agentId } = z.object({ agentId: z.uuid() }).parse(request.params);
    return { policy: await options.comments.getPolicy(await options.resolveScope(request), agentId) };
  });
  app.put(`${base}/policy`, async request => {
    const { agentId } = z.object({ agentId: z.uuid() }).parse(request.params);
    const scope = await options.resolveScope(request);
    const policy = await options.comments.updatePolicy(scope, agentId, request.body);
    request.log.info({ event: "agents.social_comment.policy_updated", organizationId: scope.organizationId,
      agentId, mode: policy.mode, revision: policy.revision }, "Comment reply policy updated");
    return { policy };
  });
  app.post(`${base}/:commentId/draft`, async request => {
    const { agentId, commentId } = params(request);
    const scope = await options.resolveScope(request);
    const reply = await options.comments.draftReply(scope, agentId, commentId);
    request.log.info({ event: "agents.social_comment.drafted", organizationId: scope.organizationId, agentId, commentId, replyId: reply.id }, "Comment draft created");
    return { reply };
  });
  app.post(`${base}/:commentId/replies`, async request => {
    const { agentId, commentId } = params(request);
    const scope = await options.resolveScope(request);
    try {
      const reply = await options.comments.reply(scope, agentId, commentId, request.body);
      request.log.info({ event: "agents.social_comment.replied", organizationId: scope.organizationId, agentId, commentId,
        replyId: reply.id, outcome: reply.state }, "Comment reply recorded");
      return { reply };
    } catch (error) {
      request.log.warn({ event: "agents.social_comment.reply_failed", organizationId: scope.organizationId, agentId, commentId,
        error_code: error instanceof Error && "code" in error ? String((error as { code?: unknown }).code) : "unknown" }, "Comment reply failed");
      throw error;
    }
  });
}
