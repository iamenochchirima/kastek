import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { CoreContext } from "../context.js";
import { extractUser, resolveActiveOrgId } from "../identity/session.js";
import { requireAdmin, requireMember } from "../services/orgs.js";
import {
  createSocialAgent,
  draftSocialComment,
  linkAssistantChannel,
  listAssistantChannels,
  listSocialAgents,
  listSocialComments,
  replySocialComment,
  unlinkAssistantChannel,
  unlinkSocialAgent,
} from "../agents/assistant-channels.js";
import { growthAgentActor } from "../agents/security.js";

const provider = z.enum(["telegram", "whatsapp", "facebook", "instagram"]);
const linkBody = z.strictObject({
  provider,
  expectedRevision: z.number().int().positive().optional(),
});
const unlinkBody = z.strictObject({ provider });
const socialAgentBody = z.strictObject({
  provider: z.enum(["facebook", "instagram"]),
  connectionId: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  scope: z.enum(["comments", "messages", "both"]),
});
const commentQuery = z.strictObject({
  provider: z.enum(["facebook", "instagram"]).optional(),
  state: z.enum(["received", "drafting", "awaiting_review", "replied", "failed", "unknown", "hidden", "deleted"]).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

function actor(config: CoreContext["config"], user: { id: string }) {
  return growthAgentActor(config, user.id);
}

async function scope(request: FastifyRequest, core: CoreContext, manage = true) {
  const user = await extractUser(request, core);
  const orgId = await resolveActiveOrgId(request, core, user.id);
  if (manage) await requireAdmin(core.pool, orgId, user.id);
  else await requireMember(core.pool, orgId, user.id);
  return { user, orgId };
}

export function registerAssistantChannelRoutes(
  app: FastifyInstance,
  core: CoreContext,
): void {
  app.get("/api/assistant/channels", async (request) => {
    const { user, orgId } = await scope(request, core, false);
    const canManage = await requireAdmin(core.pool, orgId, user.id).then(
      () => true,
      () => false,
    );
    return {
      ...(await listAssistantChannels(core, actor(core.config, user), orgId)),
      canManage,
    };
  });

  app.get("/api/comments", async (request) => {
    const { user, orgId } = await scope(request, core, false);
    const query = commentQuery.parse(request.query ?? {});
    const canManage = await requireAdmin(core.pool, orgId, user.id).then(() => true, () => false);
    return { ...(await listSocialComments(core, actor(core.config, user), orgId, query)), canManage };
  });

  app.get("/api/social-agents", async (request) => {
    const { user, orgId } = await scope(request, core, false);
    return listSocialAgents(core, actor(core.config, user), orgId);
  });

  app.post("/api/social-agents", async (request) => {
    const { user, orgId } = await scope(request, core);
    const body = socialAgentBody.parse(request.body ?? {});
    return createSocialAgent(core, { actor: actor(core.config, user), orgId, userId: user.id, ...body });
  });

  app.delete<{ Params: { grantId: string } }>("/api/social-agents/:grantId", async (request) => {
    const { user, orgId } = await scope(request, core);
    const { grantId } = z.strictObject({ grantId: z.string().uuid() }).parse(request.params);
    return unlinkSocialAgent(core, { actor: actor(core.config, user), orgId, grantId });
  });

  app.post<{ Params: { commentId: string } }>("/api/comments/:commentId/draft", async (request) => {
    const { user, orgId } = await scope(request, core);
    const { commentId } = z.strictObject({ commentId: z.string().uuid() }).parse(request.params);
    return draftSocialComment(core, actor(core.config, user), orgId, commentId);
  });

  app.post<{ Params: { commentId: string } }>("/api/comments/:commentId/reply", async (request) => {
    const { user, orgId } = await scope(request, core);
    const { commentId } = z.strictObject({ commentId: z.string().uuid() }).parse(request.params);
    const body = z.strictObject({ text: z.string().trim().min(1).max(8000), requestKey: z.string().uuid() }).parse(request.body ?? {});
    return replySocialComment(core, actor(core.config, user), orgId, commentId, body);
  });

  app.post<{ Params: { id: string } }>(
    "/api/assistant/channels/:id/link",
    async (request) => {
      const { user, orgId } = await scope(request, core);
      const body = linkBody.parse(request.body ?? {});
      return linkAssistantChannel(core, {
        actor: actor(core.config, user),
        orgId,
        userId: user.id,
        provider: body.provider,
        connectionId: request.params.id,
        expectedRevision: body.expectedRevision,
      });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/assistant/channels/:id/link",
    async (request) => {
      const { user, orgId } = await scope(request, core);
      const body = unlinkBody.parse(request.body ?? {});
      return unlinkAssistantChannel(core, {
        actor: actor(core.config, user),
        orgId,
        provider: body.provider,
        connectionId: request.params.id,
      });
    },
  );
}
