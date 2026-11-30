import { createHmac, randomBytes, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { ChannelStore } from "../src/product/channels/channel-store";
import { ChannelComments } from "../src/product/channels/channel-comments";
import { registerChannelWebhooks } from "../src/product/channels/channel-webhooks";
import { metaSetupProfileDigest, type MetaSetupProfile } from "../src/product/channels/meta-setup";
import { ConnectionVault } from "../src/infrastructure/vault";
import type { ChannelDelivery } from "../src/product/channels/channel-delivery";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("public comment webhook boundary", () => {
  const database = `agents_comment_webhook_${randomUUID().replaceAll("-", "")}`;
  let admin: Pool, pool: Pool, platform: PlatformStore, channels: ChannelStore, comments: ChannelComments;
  const profile: MetaSetupProfile = {
    kind: "facebook", mode: "meta", appId: "app-1", appSecret: "private-webhook-fixture",
    webhookVerifyToken: "verify-fixture", apiVersion: "v23.0",
    redirectUri: "https://agents.fixture.test/app/connections",
    scopes: ["pages_messaging"], subscribedFields: ["messages", "feed"], discoveryPageLimit: 4,
  };
  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl }); await admin.query(`CREATE DATABASE "${database}"`);
    const isolated = new URL(databaseUrl!); isolated.pathname = `/${database}`; pool = new Pool({ connectionString: isolated.href });
    await setupPlatformSchema(pool); platform = new PlatformStore(pool);
    channels = new ChannelStore(pool, new ConnectionVault("fixture", { fixture: randomBytes(32).toString("base64") }));
    comments = new ChannelComments(pool, channels, async () => ({ providerMessageId: "reply-1", status: "accepted" }));
  });
  afterAll(async () => { await pool?.end(); if (admin) { await dropClosedTestDatabase(admin, database); await admin.end(); } });

  async function fixture() {
    const account = await platform.ensureAccount({ issuer: "https://comments.webhook.test", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const organization = await platform.createOrganization(account.id, "Comments");
    const scope = { accountId: account.id, organizationId: organization.id };
    const created = await platform.createConfiguredAgent({ ...scope, name: "Support", offering: "faq" });
    const assetId = `page-${randomUUID()}`;
    const connection = await channels.create(scope, { kind: "facebook", name: "Sandwich Baron Page", mode: "meta", assetId,
      state: "active", credentials: { accessToken: "fixture-page-token" },
      metadata: { setupProfileDigest: metaSetupProfileDigest(profile) } });
    await channels.bind(scope, connection.id, { expectedRevision: connection.revision, agentId: created.agent.id });
    return { scope, agent: created.agent, connection, assetId };
  }
  function facebookComment(assetId: string, value: Record<string, unknown> = {}) {
    return JSON.stringify({ object: "page", entry: [{ id: assetId, changes: [{ field: "feed", value: {
      item: "comment", verb: "add", comment_id: "comment-1", post_id: "post-1",
      from: { id: "customer-1", name: "Nomsa" }, message: "Do you deliver?", created_time: 1_798_000_000,
      permalink_url: "https://facebook.com/post-1", ...value,
    } }] }] });
  }
  async function app() {
    const instance = Fastify();
    instance.setErrorHandler((error, _request, reply) => {
      const value = error as Error & { statusCode?: number; code?: string };
      reply.code(value.statusCode ?? 400).send({ error: { code: value.code, message: value.message } });
    });
    await registerChannelWebhooks(instance, { channels, delivery: { persist: async () => 0 } as unknown as ChannelDelivery,
      comments, profiles: [profile], growthTrust: undefined });
    return instance;
  }
  function signature(body: string) {
    return `sha256=${createHmac("sha256", profile.appSecret).update(body).digest("hex")}`;
  }

  it("verifies the signed bytes, persists one comment and deduplicates re-delivery", async () => {
    const f = await fixture();
    const server = await app();
    try {
      const body = facebookComment(f.assetId);
      const headers = { "content-type": "application/json", "x-hub-signature-256": signature(body) };
      expect((await server.inject({ method: "POST", url: "/api/channel-webhooks/facebook/meta", payload: body, headers })).statusCode).toBe(200);
      expect((await server.inject({ method: "POST", url: "/api/channel-webhooks/facebook/meta", payload: body, headers })).statusCode).toBe(200);
      const rows = (await pool.query("SELECT provider,provider_comment_id,author_name,body,state FROM agents_platform.channel_comments WHERE agent_id=$1", [f.agent.id])).rows;
      expect(rows).toEqual([{ provider: "facebook", provider_comment_id: "comment-1", author_name: "Nomsa", body: "Do you deliver?", state: "received" }]);
      expect((await server.inject({ method: "POST", url: "/api/channel-webhooks/facebook/meta", payload: body,
        headers: { ...headers, "x-hub-signature-256": signature(`${body} `) } })).statusCode).toBe(403);
    } finally { await server.close(); }
  });
  it("applies an edited comment and disables reply after deletion", async () => {
    const f = await fixture();
    const server = await app();
    try {
      const post = (value: Record<string, unknown>) => {
        const body = facebookComment(f.assetId, value);
        return server.inject({ method: "POST", url: "/api/channel-webhooks/facebook/meta", payload: body,
          headers: { "content-type": "application/json", "x-hub-signature-256": signature(body) } });
      };
      expect((await post({})).statusCode).toBe(200);
      expect((await post({ verb: "edited", message: "Do you deliver to Soweto?" })).statusCode).toBe(200);
      let row = (await pool.query("SELECT id,body,state FROM agents_platform.channel_comments WHERE agent_id=$1", [f.agent.id])).rows[0];
      expect(row.body).toBe("Do you deliver to Soweto?");
      expect((await post({ verb: "remove" })).statusCode).toBe(200);
      row = (await pool.query("SELECT id,body,state FROM agents_platform.channel_comments WHERE agent_id=$1", [f.agent.id])).rows[0];
      expect(row.state).toBe("deleted");
      await expect(comments.reply(f.scope, f.agent.id, row.id, { body: "Hello", requestKey: randomUUID() }))
        .rejects.toMatchObject({ code: "COMMENT_DELETED" });
    } finally { await server.close(); }
  });
});
