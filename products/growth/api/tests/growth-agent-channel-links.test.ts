import assert from "node:assert/strict";
import test from "node:test";
import { readConfig } from "../src/config.js";
import { ApiError } from "../src/error.js";
import { resolveGrowthManagedChannelActor, sendGrowthAgentChannelComment } from "../src/agents/channel-links.js";
import { encryptSocialSecret } from "../src/integrations/crypto.js";
import { parseGrowthAgentChannelRequest } from "@kasitek-labs/contracts";
import type { CoreContext } from "../src/context.js";

const issuer = "https://growth.example.test/identity";

function coreForUser(userId: string | null) {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const core = {
    config: readConfig({ DATABASE_URL: "postgres://unused", GROWTH_IDENTITY_ISSUER: issuer }),
    pool: {
      async query(sql: string, values: unknown[]) {
        queries.push({ sql, values });
        return { rows: userId ? [{ id: userId }] : [] };
      },
    },
  } as unknown as CoreContext;
  return { core, queries };
}

test("Growth channel actor resolves a verified internal Growth user ID", async () => {
  const { core, queries } = coreForUser("growth-user-1");

  assert.equal(await resolveGrowthManagedChannelActor(core, { issuer, subject: "growth-user-1" }), "growth-user-1");
  assert.match(queries[0]!.sql, /FROM "User" WHERE id=\$1 AND "emailVerified" IS NOT NULL/);
  assert.deepEqual(queries[0]!.values, ["growth-user-1"]);
});

test("Growth channel actor rejects a different issuer before querying users", async () => {
  const { core, queries } = coreForUser("growth-user-1");

  await assert.rejects(
    resolveGrowthManagedChannelActor(core, { issuer: "https://untrusted.example.test/identity", subject: "growth-user-1" }),
    (error: unknown) => error instanceof ApiError && error.code === "agent_channel_access_denied",
  );
  assert.equal(queries.length, 0);
});

test("Growth channel actor rejects a missing or unverified user", async () => {
  const { core } = coreForUser(null);

  await assert.rejects(
    resolveGrowthManagedChannelActor(core, { issuer, subject: "missing-user" }),
    (error: unknown) => error instanceof ApiError && error.code === "agent_channel_access_denied",
  );
});

test("a Growth-managed comment reply command carries only reviewed public reply fields", () => {
  const request = parseGrowthAgentChannelRequest({
    version: "1",
    requestId: "11111111-1111-4111-8111-111111111111",
    actor: { issuer, subject: "growth-user-1" },
    workspaceId: "22222222-2222-4222-8222-222222222222",
    agentId: "33333333-3333-4333-8333-333333333333",
    operation: "comment.reply",
    grantId: "44444444-4444-4444-8444-444444444444",
    agentsConnectionId: "55555555-5555-4555-8555-555555555555",
    provider: "facebook",
    providerAssetId: "page-1",
    deliveryId: "66666666-6666-4666-8666-666666666666",
    commentId: "comment-1",
    text: "Yes, we deliver to Soweto.",
  });
  assert.equal(request.operation, "comment.reply");
  if (request.operation !== "comment.reply") return;
  assert.equal(request.commentId, "comment-1");
  assert.equal(request.text, "Yes, we deliver to Soweto.");
  assert.equal("message" in request, false);
});

test("a Growth-managed comment reply sends one reviewed reply through the comment edge", async () => {
  const encryptionKey = "0123456789abcdef0123456789abcdef";
  const config = readConfig({ DATABASE_URL: "postgres://unused", GROWTH_IDENTITY_ISSUER: issuer, SOCIAL_TOKEN_ENCRYPTION_KEY: encryptionKey });
  const encrypted = encryptSocialSecret(config, "page-token-fixture");
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    async query(sql: string, values: unknown[] = []) {
      statements.push({ sql, values });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes('FROM "GrowthAgentChannelSend"')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM "GrowthAgentChannelGrant"')) return { rows: [{
        id: request.grantId, orgId: "org-1", provider: "facebook", providerAssetId: "page-1",
        "agentsWorkspaceId": request.workspaceId, "agentsAgentId": request.agentId, "agentsConnectionId": request.agentsConnectionId,
        actorId: "growth-user-1", state: "active", routeOwner: "agents",
        external_status: "CONNECTED", credential_status: "ACTIVE", source_type: "SOCIAL", source_id: "social-1",
        external_asset_id: "page-1", external_metadata: { permissions: ["pages_messaging", "pages_manage_engagement"], permissionsInspected: true },
        external_updated_at: new Date(),
      }], rowCount: 1 };
      if (sql.includes('FROM "Organization"')) return { rows: [{ ownerId: "growth-user-1" }], rowCount: 1 };
      if (sql.includes('FROM "SocialChannelConnection"')) return { rows: [{
        platform: "FACEBOOK", asset: "page-1", token: encrypted, metadata: {},
      }], rowCount: 1 };
      if (sql.includes('INSERT INTO "GrowthAgentChannelSend"')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const core = {
    config,
    pool: {
      connect: async () => client,
      async query(sql: string, values: unknown[] = []) {
        statements.push({ sql, values });
        return { rows: [], rowCount: 1 };
      },
    },
  } as unknown as CoreContext;
  const request = {
    version: "1" as const, requestId: "11111111-1111-4111-8111-111111111111",
    actor: { issuer, subject: "growth-user-1" },
    workspaceId: "22222222-2222-4222-8222-222222222222",
    agentId: "33333333-3333-4333-8333-333333333333",
    operation: "comment.reply" as const,
    grantId: "44444444-4444-4444-8444-444444444444",
    agentsConnectionId: "55555555-5555-4555-8555-555555555555",
    provider: "facebook" as const, providerAssetId: "page-1",
    deliveryId: "66666666-6666-4666-8666-666666666666",
    commentId: "comment-1", text: "Yes, we deliver to Soweto.",
  };
  const originalFetch = globalThis.fetch;
  let requested: { url: string; init: RequestInit } | null = null;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requested = { url: String(url), init: init ?? {} };
    return new Response(JSON.stringify({ id: "reply-1" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await sendGrowthAgentChannelComment(core, request, "growth-user-1");
    assert.equal(result.operation, "comment.reply");
    if (result.operation !== "comment.reply") return;
    assert.equal(result.state, "accepted");
    assert.equal(result.providerMessageId, "reply-1");
    assert.equal(requested!.url, "https://graph.facebook.com/v23.0/comment-1/comments");
    assert.deepEqual(JSON.parse(String(requested!.init.body)), { message: "Yes, we deliver to Soweto." });
    assert.match(String((requested!.init.headers as Record<string, string>).Authorization), /^Bearer page-token-fixture$/);
    assert.ok(statements.some((item) => item.sql.includes('INSERT INTO "GrowthAgentChannelSend"') && item.values[0] === request.deliveryId));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
