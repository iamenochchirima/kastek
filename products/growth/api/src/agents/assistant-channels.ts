import { randomUUID } from "node:crypto";
import type { CoreContext } from "../context.js";
import { ApiError } from "../error.js";
import { requestGrowthChannelAdmin } from "./channel-admin-client.js";
import { growthManagedConnectionEligibility } from "./channel-links.js";
import { permissionSnapshots } from "../integrations/connection-permissions.js";
import { growthAgentDigest } from "./security.js";
import { syncTelegramProjection } from "./telegram-projection.js";

export type GrowthAgentActor = { issuer: string; subject: string };
export type ChannelAdminClient = typeof requestGrowthChannelAdmin;

export type AssistantChannelProvider = "whatsapp" | "telegram" | "facebook" | "instagram";
export type AssistantChannelView = {
  provider: AssistantChannelProvider;
  connectionId: string;
  name: string;
  identity: string | null;
  state: string;
  expectedRevision: number | null;
  linked: boolean;
  available: boolean;
  comments?: boolean;
};

type TelegramConnection = {
  id: string;
  name: string;
  state: string;
  revision: number;
  metadata: Record<string, unknown>;
};

type TelegramDeployment = { connectionId: string; agentId: string; state: string };

export type GrowthWhatsAppConnection = {
  id: string;
  displayName: string;
  externalAccountId: string | null;
  provider: string;
  sourceType: string;
  metadata: Record<string, unknown> | null;
};

export type GrowthSocialConnection = GrowthWhatsAppConnection & { handle: string | null };

export function telegramChannelViews(
  connections: TelegramConnection[],
  deployments: TelegramDeployment[],
  targetAgentId: string | null,
): AssistantChannelView[] {
  return connections.map((connection) => {
    const deployment = deployments.find(
      (item) =>
        item.connectionId === connection.id &&
        item.agentId === targetAgentId &&
        item.state === "active",
    );
    return {
      provider: "telegram" as const,
      connectionId: connection.id,
      name: connection.name,
      identity:
        typeof connection.metadata.botUsername === "string"
          ? `@${connection.metadata.botUsername}`
          : null,
      state: connection.state,
      expectedRevision: connection.revision,
      linked: Boolean(deployment),
      available: connection.state === "active",
    };
  });
}

export function whatsappChannelViews(
  connections: GrowthWhatsAppConnection[],
  linkedIds: ReadonlySet<string>,
): AssistantChannelView[] {
  return connections.map((connection) => {
    const eligibility = growthManagedConnectionEligibility(connection);
    const granted = eligibility.access.inbound && eligibility.access.outbound;
    const linked = linkedIds.has(connection.id);
    return {
      provider: "whatsapp" as const,
      connectionId: connection.id,
      name: connection.displayName,
      identity: connection.externalAccountId,
      state: !granted ? "permission_missing" : linked ? "linked" : "active",
      expectedRevision: null,
      linked,
      available: granted,
    };
  });
}

export function socialChannelViews(
  connections: GrowthSocialConnection[],
  linkedIds: ReadonlySet<string>,
): AssistantChannelView[] {
  return connections.map((connection) => {
    const eligibility = growthManagedConnectionEligibility(connection);
    const granted = eligibility.access.inbound && eligibility.access.outbound;
    const linked = linkedIds.has(connection.id);
    const provider = connection.provider === "INSTAGRAM" ? "instagram" as const : "facebook" as const;
    const comments = permissionSnapshots(connection.provider, connection.metadata ?? {}).some(
      (item) => item.definition.key === "COMMENTS_MANAGE" && item.definition.state === "GRANTED",
    );
    return {
      provider,
      connectionId: connection.id,
      name: connection.displayName,
      identity: connection.handle ?? connection.externalAccountId,
      state: !granted ? "permission_missing" : linked ? "linked" : "active",
      expectedRevision: null,
      linked,
      available: granted,
      comments,
    };
  });
}

async function targetAgent(
  core: CoreContext,
  admin: ChannelAdminClient,
  actor: GrowthAgentActor,
  orgId: string,
): Promise<string> {
  const target = await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "assistant.target",
    actor,
    growthOrganizationId: orgId,
  });
  if (!target.targetAgentId)
    throw new ApiError(
      409,
      "assistant_target_unavailable",
      "The Growth assistant is not provisioned for this workspace",
    );
  return target.targetAgentId;
}

async function growthWhatsAppRows(core: CoreContext, orgId: string): Promise<GrowthWhatsAppConnection[]> {
  return (
    await core.pool.query<GrowthWhatsAppConnection>(
      `SELECT id,"displayName","externalAccountId",provider,"sourceType",metadata
         FROM "ExternalConnection"
        WHERE "orgId"=$1 AND provider='WHATSAPP' AND status='CONNECTED' AND "credentialStatus"='ACTIVE'
        ORDER BY "displayName"`,
      [orgId],
    )
  ).rows;
}

async function growthSocialRows(core: CoreContext, orgId: string): Promise<GrowthSocialConnection[]> {
  return (
    await core.pool.query<GrowthSocialConnection>(
      `SELECT id,"displayName","externalAccountId",provider,"sourceType",metadata,handle
         FROM "ExternalConnection"
        WHERE "orgId"=$1 AND provider IN ('FACEBOOK','INSTAGRAM') AND "sourceType"='SOCIAL'
          AND status='CONNECTED' AND "credentialStatus"='ACTIVE'
        ORDER BY "displayName"`,
      [orgId],
    )
  ).rows;
}

export async function listAssistantChannels(
  core: CoreContext,
  actor: GrowthAgentActor,
  orgId: string,
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ targetAgentId: string | null; channels: AssistantChannelView[] }> {  const target = await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "assistant.target",
    actor,
    growthOrganizationId: orgId,
  });
  const targetAgentId = target.targetAgentId ?? null;
  const telegram = await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "channel.list",
    actor,
    growthOrganizationId: orgId,
  });
  await syncTelegramProjection(
    core.pool,
    orgId,
    (telegram.connections ?? []) as Parameters<typeof syncTelegramProjection>[2],
    { prune: true },
  );
  const whatsapp = await growthWhatsAppRows(core, orgId);
  const social = await growthSocialRows(core, orgId);
  const linkedIds = new Set(
    targetAgentId
      ? (
          await core.pool.query<{ connectionId: string }>(
            `SELECT "connectionId" FROM "GrowthAgentChannelGrant"
              WHERE "orgId"=$1 AND "agentsAgentId"=$2 AND state IN ('active','needs_attention')`,
            [orgId, targetAgentId],
          )
        ).rows.map((row) => row.connectionId)
      : [],
  );
  return {
    targetAgentId,
    channels: [
      ...socialChannelViews(social, linkedIds),
      ...whatsappChannelViews(whatsapp, linkedIds),
      ...telegramChannelViews(
        (telegram.connections ?? []) as TelegramConnection[],
        (telegram.deployments ?? []) as TelegramDeployment[],
        targetAgentId,
      ),
    ],
  };
}

export async function linkAssistantChannel(
  core: CoreContext,
  input: {
    actor: GrowthAgentActor;
    orgId: string;
    userId: string;
    provider: AssistantChannelProvider;
    connectionId: string;
    expectedRevision?: number;
  },
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ deployment?: unknown; grantId?: string; targetAgentId: string }> {
  const agentId = await targetAgent(core, admin, input.actor, input.orgId);
  if (input.provider === "telegram") {
    if (!input.expectedRevision)
      throw new ApiError(
        400,
        "expected_revision_required",
        "The channel revision is required",
      );
    const result = await admin(core.config, {
      version: "1",
      requestId: randomUUID(),
      operation: "channel.bind",
      actor: input.actor,
      growthOrganizationId: input.orgId,
      connectionId: input.connectionId,
      expectedRevision: input.expectedRevision,
    });
    return { deployment: result.deployment, targetAgentId: agentId };
  }

  if (input.provider === "facebook" || input.provider === "instagram") {
    const provider = input.provider;
    const connection = (
      await core.pool.query<GrowthSocialConnection>(
        `SELECT id,"displayName","externalAccountId",provider,"sourceType",metadata,handle
           FROM "ExternalConnection"
          WHERE id=$1 AND "orgId"=$2 AND provider=$3 AND "sourceType"='SOCIAL'
            AND status='CONNECTED' AND "credentialStatus"='ACTIVE'`,
        [input.connectionId, input.orgId, provider === "facebook" ? "FACEBOOK" : "INSTAGRAM"],
      )
    ).rows[0];
    if (!connection)
      throw new ApiError(404, "connection_not_found", "Social connection not found");
    const eligibility = growthManagedConnectionEligibility(connection);
    if (!eligibility.access.inbound || !eligibility.access.outbound)
      throw new ApiError(
        409,
        "agent_channel_permission_missing",
        "Confirm messaging permissions in Growth Connections",
      );
    const existing = (
      await core.pool.query<{ id: string }>(
        `SELECT id FROM "GrowthAgentChannelGrant"
          WHERE "connectionId"=$1 AND "agentsAgentId"=$2
            AND state IN ('active','needs_attention') LIMIT 1`,
        [connection.id, agentId],
      )
    ).rows[0];
    if (existing) return { grantId: existing.id, targetAgentId: agentId };
    const providerAssetId = connection.externalAccountId;
    if (!providerAssetId)
      throw new ApiError(409, "provider_asset_missing", "The social connection is missing its provider account ID");
    const providerMode = provider === "instagram" && connection.metadata?.authMethod === "instagram_login"
      ? "instagram_login" as const : "meta" as const;
    const grantId = randomUUID();
    const intentId = randomUUID();
    const growthRequestId = randomUUID();
    const exchangeRequestId = randomUUID();
    const requestDigest = growthAgentDigest({
      grantId,
      connectionId: connection.id,
      providerAssetId,
      agentId,
      permissionRevision: eligibility.permissionRevision,
    });
    const result = await admin(core.config, {
      version: "1",
      requestId: randomUUID(),
      operation: "growth.link",
      actor: input.actor,
      growthOrganizationId: input.orgId,
      provider,
      connectionId: connection.id,
      providerAssetId,
      permissionRevision: eligibility.permissionRevision,
      name: connection.displayName,
      providerMode,
      grantId,
      intentId,
      growthRequestId,
      exchangeRequestId,
    });
    if (!result.connection || !result.deployment)
      throw new ApiError(502, "agent_channel_response_invalid", "Agents returned an invalid channel result");
    try {
      await core.pool.query(
        `INSERT INTO "GrowthAgentChannelGrant"(
           id,"orgId","connectionId",provider,"providerAssetId","agentsWorkspaceId","agentsAgentId",
           "agentsConnectionId","intentId","actorId",capabilities,"permissionRevision","assistantTarget",state,"routeOwner",
           "requestId","requestDigest","expiresAt"
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,true,'active','agents',$13,$14,NULL)`,
        [
          grantId,
          input.orgId,
          connection.id,
          provider,
          providerAssetId,
          result.connection.organizationId,
          result.deployment.agentId,
          result.connection.id,
          intentId,
          input.userId,
          JSON.stringify(["messaging.inbound", "messaging.outbound"]),
          eligibility.permissionRevision,
          growthRequestId,
          requestDigest,
        ],
      );
    } catch (error) {
      await admin(core.config, {
        version: "1",
        requestId: randomUUID(),
        operation: "growth.unlink",
        actor: input.actor,
        growthOrganizationId: input.orgId,
        connectionId: result.connection.id,
      }).catch(() => undefined);
      throw error;
    }
    return { grantId, deployment: result.deployment, targetAgentId: agentId };
  }

  const connection = (
    await core.pool.query<GrowthWhatsAppConnection>(
      `SELECT id,"displayName","externalAccountId",provider,"sourceType",metadata
         FROM "ExternalConnection"
        WHERE id=$1 AND "orgId"=$2 AND provider='WHATSAPP'
          AND status='CONNECTED' AND "credentialStatus"='ACTIVE'`,
      [input.connectionId, input.orgId],
    )
  ).rows[0];
  if (!connection)
    throw new ApiError(404, "connection_not_found", "WhatsApp connection not found");
  const eligibility = growthManagedConnectionEligibility(connection);
  if (!eligibility.access.inbound || !eligibility.access.outbound)
    throw new ApiError(
      409,
      "agent_channel_permission_missing",
      "Confirm messaging permissions in Growth Connections",
    );
  const existing = (
    await core.pool.query<{ id: string }>(
      `SELECT id FROM "GrowthAgentChannelGrant"
        WHERE "connectionId"=$1 AND "agentsAgentId"=$2
          AND state IN ('active','needs_attention') LIMIT 1`,
      [connection.id, agentId],
    )
  ).rows[0];
  if (existing) return { grantId: existing.id, targetAgentId: agentId };
  const providerAssetId = connection.externalAccountId;
  if (!providerAssetId)
    throw new ApiError(
      409,
      "provider_asset_missing",
      "The WhatsApp connection is missing its phone number ID",
    );
  const grantId = randomUUID();
  const intentId = randomUUID();
  const growthRequestId = randomUUID();
  const exchangeRequestId = randomUUID();
  const requestDigest = growthAgentDigest({
    grantId,
    connectionId: connection.id,
    providerAssetId,
    agentId,
    permissionRevision: eligibility.permissionRevision,
  });
  const result = await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "growth.link",
    actor: input.actor,
    growthOrganizationId: input.orgId,
    provider: "whatsapp",
    connectionId: connection.id,
    providerAssetId,
    permissionRevision: eligibility.permissionRevision,
    name: connection.displayName,
    providerMode: "meta",
    grantId,
    intentId,
    growthRequestId,
    exchangeRequestId,
  });
  if (!result.connection || !result.deployment)
    throw new ApiError(
      502,
      "agent_channel_response_invalid",
      "Agents returned an invalid channel result",
    );
  try {
    await core.pool.query(
      `INSERT INTO "GrowthAgentChannelGrant"(
         id,"orgId","connectionId",provider,"providerAssetId","agentsWorkspaceId","agentsAgentId",
         "agentsConnectionId","intentId","actorId",capabilities,"permissionRevision","assistantTarget",state,"routeOwner",
         "requestId","requestDigest","expiresAt"
       ) VALUES($1,$2,$3,'whatsapp',$4,$5,$6,$7,$8,$9,$10::jsonb,$11,true,'active','agents',$12,$13,NULL)`,
      [
        grantId,
        input.orgId,
        connection.id,
        providerAssetId,
        result.connection.organizationId,
        result.deployment.agentId,
        result.connection.id,
        intentId,
        input.userId,
        JSON.stringify(["messaging.inbound", "messaging.outbound"]),
        eligibility.permissionRevision,
        growthRequestId,
        requestDigest,
      ],
    );
  } catch (error) {
    await admin(core.config, {
      version: "1",
      requestId: randomUUID(),
      operation: "growth.unlink",
      actor: input.actor,
      growthOrganizationId: input.orgId,
      connectionId: result.connection.id,
    }).catch(() => undefined);
    throw error;
  }
  return { grantId, deployment: result.deployment, targetAgentId: agentId };
}

export async function unlinkAssistantChannel(
  core: CoreContext,
  input: {
    actor: GrowthAgentActor;
    orgId: string;
    provider: AssistantChannelProvider;
    connectionId: string;
  },
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ status: string }> {
  const agentId = await targetAgent(core, admin, input.actor, input.orgId);
  if (input.provider === "telegram") {
    const result = await admin(core.config, {
      version: "1",
      requestId: randomUUID(),
      operation: "channel.unbind",
      actor: input.actor,
      growthOrganizationId: input.orgId,
      connectionId: input.connectionId,
    });
    return { status: result.status ?? "revoked" };
  }
  const grant = (
    await core.pool.query<{ id: string; agentsConnectionId: string }>(
      `SELECT id,"agentsConnectionId" FROM "GrowthAgentChannelGrant"
        WHERE "connectionId"=$1 AND "agentsAgentId"=$2
          AND state IN ('active','needs_attention') LIMIT 1`,
      [input.connectionId, agentId],
    )
  ).rows[0];
  if (!grant) return { status: "not_linked" };
  await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "growth.unlink",
    actor: input.actor,
    growthOrganizationId: input.orgId,
    connectionId: grant.agentsConnectionId,
  });
  await core.pool.query(
    `UPDATE "GrowthAgentChannelGrant"
        SET state='revoked',"routeOwner"='growth',"revokedAt"=now(),"expiresAt"=NULL,"updatedAt"=now()
      WHERE id=$1`,
    [grant.id],
  );
  return { status: "revoked" };
}

export type SocialCommentView = NonNullable<
  Awaited<ReturnType<ChannelAdminClient>>["comments"]
>[number];

export async function listSocialComments(
  core: CoreContext,
  actor: GrowthAgentActor,
  orgId: string,
  input: { provider?: "facebook" | "instagram"; state?: string; cursor?: string; limit?: number } = {},
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ targetAgentId: string | null; comments: SocialCommentView[]; nextCursor: string | null }> {
  const result = await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "comment.list",
    actor,
    growthOrganizationId: orgId,
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.state ? { state: input.state as never } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
    ...(input.limit ? { limit: input.limit } : {}),
  });
  return {
    targetAgentId: result.targetAgentId ?? null,
    comments: result.comments ?? [],
    nextCursor: result.nextCursor ?? null,
  };
}

export async function draftSocialComment(
  core: CoreContext,
  actor: GrowthAgentActor,
  orgId: string,
  commentId: string,
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ targetAgentId: string | null; reply: NonNullable<Awaited<ReturnType<ChannelAdminClient>>["reply"]> }> {
  const result = await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "comment.draft",
    actor,
    growthOrganizationId: orgId,
    commentId,
  });
  if (!result.reply) throw new ApiError(502, "agent_channel_response_invalid", "Agents returned an invalid comment draft");
  return { targetAgentId: result.targetAgentId ?? null, reply: result.reply };
}

export async function replySocialComment(
  core: CoreContext,
  actor: GrowthAgentActor,
  orgId: string,
  commentId: string,
  input: { text: string; requestKey: string },
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ targetAgentId: string | null; reply: NonNullable<Awaited<ReturnType<ChannelAdminClient>>["reply"]> }> {
  const result = await admin(core.config, {
    version: "1",
    requestId: randomUUID(),
    operation: "comment.reply",
    actor,
    growthOrganizationId: orgId,
    commentId,
    text: input.text,
    requestKey: input.requestKey,
  });
  if (!result.reply) throw new ApiError(502, "agent_channel_response_invalid", "Agents returned an invalid comment reply");
  return { targetAgentId: result.targetAgentId ?? null, reply: result.reply };
}

export type SocialAgentView = NonNullable<
  Awaited<ReturnType<ChannelAdminClient>>["agents"]
>[number];

export async function listSocialAgents(
  core: CoreContext,
  actor: GrowthAgentActor,
  orgId: string,
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ agents: SocialAgentView[] }> {
  const [listed, grants] = await Promise.all([
    admin(core.config, {
      version: "1", requestId: randomUUID(), operation: "social.list", actor, growthOrganizationId: orgId,
    }),
    core.pool.query<{ id: string }>(
      `SELECT id FROM "GrowthAgentChannelGrant"
        WHERE "orgId"=$1 AND "assistantTarget"=false AND state IN ('active','needs_attention')`,
      [orgId],
    ),
  ]);
  const active = new Set(grants.rows.map((row) => row.id));
  return { agents: (listed.agents ?? []).filter((agent) => active.has(agent.grantId)) };
}

export async function createSocialAgent(
  core: CoreContext,
  input: {
    actor: GrowthAgentActor;
    orgId: string;
    userId: string;
    provider: "facebook" | "instagram";
    connectionId: string;
    name: string;
    instructions: string;
    scope: "comments" | "messages" | "both";
  },
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<SocialAgentView> {
  const connection = (
    await core.pool.query<GrowthSocialConnection>(
      `SELECT id,"displayName","externalAccountId",provider,"sourceType",metadata,handle
         FROM "ExternalConnection"
        WHERE id=$1 AND "orgId"=$2 AND provider=$3 AND "sourceType"='SOCIAL'
          AND status='CONNECTED' AND "credentialStatus"='ACTIVE'`,
      [input.connectionId, input.orgId, input.provider === "facebook" ? "FACEBOOK" : "INSTAGRAM"],
    )
  ).rows[0];
  if (!connection) throw new ApiError(404, "connection_not_found", "Social connection not found");
  const eligibility = growthManagedConnectionEligibility(connection);
  const messaging = eligibility.access.inbound && eligibility.access.outbound;
  const comments = permissionSnapshots(connection.provider, connection.metadata ?? {}).some(
    (snapshot) => snapshot.definition.key === "COMMENTS_MANAGE" && snapshot.definition.state === "GRANTED",
  );
  if (input.scope !== "comments" && !messaging)
    throw new ApiError(409, "agent_channel_permission_missing", "Confirm messaging permissions in Growth Connections");
  if (input.scope !== "messages" && !comments)
    throw new ApiError(409, "agent_channel_comment_permission_missing", "Confirm comment permissions in Growth Connections");
  const providerAssetId = connection.externalAccountId;
  if (!providerAssetId)
    throw new ApiError(409, "provider_asset_missing", "The social connection is missing its provider account ID");
  const providerMode = input.provider === "instagram" && connection.metadata?.authMethod === "instagram_login"
    ? "instagram_login" as const : "meta" as const;
  const grantId = randomUUID();
  const intentId = randomUUID();
  const growthRequestId = randomUUID();
  const exchangeRequestId = randomUUID();
  const result = await admin(core.config, {
    version: "1", requestId: randomUUID(), operation: "social.create", actor: input.actor,
    growthOrganizationId: input.orgId, provider: input.provider, connectionId: connection.id,
    providerAssetId, providerMode, name: input.name, connectionName: connection.displayName,
    instructions: input.instructions, scope: input.scope,
    permissionRevision: eligibility.permissionRevision, grantId, intentId, growthRequestId, exchangeRequestId,
  });
  if (!result.connection || !result.deployment || !result.targetAgentId)
    throw new ApiError(502, "agent_channel_response_invalid", "Agents returned an invalid social agent result");
  const capabilities = [
    ...(input.scope === "comments" || input.scope === "both" ? ["comments.manage"] : []),
    ...(input.scope === "messages" || input.scope === "both" ? ["messaging.inbound", "messaging.outbound"] : []),
  ];
  try {
    await core.pool.query(
      `INSERT INTO "GrowthAgentChannelGrant"(
         id,"orgId","connectionId",provider,"providerAssetId","agentsWorkspaceId","agentsAgentId",
         "agentsConnectionId","intentId","actorId",capabilities,"permissionRevision","assistantTarget",state,"routeOwner",
         "requestId","requestDigest","expiresAt"
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,false,'active','agents',$13,$14,NULL)`,
      [grantId, input.orgId, connection.id, input.provider, providerAssetId, result.connection.organizationId,
        result.deployment.agentId, result.connection.id, intentId, input.userId, JSON.stringify(capabilities),
        eligibility.permissionRevision, growthRequestId, growthAgentDigest({ grantId, connectionId: connection.id, providerAssetId })],
    );
  } catch (error) {
    await admin(core.config, {
      version: "1", requestId: randomUUID(), operation: "growth.unlink", actor: input.actor,
      growthOrganizationId: input.orgId, connectionId: result.connection.id,
    }).catch(() => undefined);
    throw error;
  }
  return {
    agentId: result.targetAgentId, name: input.name, provider: input.provider, connectionId: result.connection.id,
    providerAssetId, state: "active", comments: input.scope !== "messages", messages: input.scope !== "comments", grantId,
  };
}

export async function unlinkSocialAgent(
  core: CoreContext,
  input: { actor: GrowthAgentActor; orgId: string; grantId: string },
  admin: ChannelAdminClient = requestGrowthChannelAdmin,
): Promise<{ status: string }> {
  const grant = (
    await core.pool.query<{ id: string; agentsConnectionId: string }>(
      `SELECT id,"agentsConnectionId" FROM "GrowthAgentChannelGrant"
        WHERE id=$1 AND "orgId"=$2 AND "assistantTarget"=false
          AND state IN ('active','needs_attention') LIMIT 1`,
      [input.grantId, input.orgId],
    )
  ).rows[0];
  if (!grant) return { status: "not_linked" };
  await admin(core.config, {
    version: "1", requestId: randomUUID(), operation: "growth.unlink", actor: input.actor,
    growthOrganizationId: input.orgId, connectionId: grant.agentsConnectionId,
  });
  await core.pool.query(
    `UPDATE "GrowthAgentChannelGrant"
        SET state='revoked',"routeOwner"='growth',"revokedAt"=now(),"expiresAt"=NULL,"updatedAt"=now()
      WHERE id=$1`,
    [grant.id],
  );
  return { status: "revoked" };
}
