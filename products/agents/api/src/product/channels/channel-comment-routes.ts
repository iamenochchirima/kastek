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
  app.post(`${base}/:commentId/draft`, async request => {
    const { agentId, commentId } = params(request);
    return { reply: await options.comments.draftReply(await options.resolveScope(request), agentId, commentId) };
  });
  app.post(`${base}/:commentId/replies`, async request => {
    const { agentId, commentId } = params(request);
    return { reply: await options.comments.reply(await options.resolveScope(request), agentId, commentId, request.body) };
  });
}
