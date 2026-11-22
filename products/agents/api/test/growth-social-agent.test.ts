import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { importPKCS8, SignJWT } from "jose";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { ChannelStore } from "../src/product/channels/channel-store";
import { ChannelComments } from "../src/product/channels/channel-comments";
import { registerGrowthChannelAdminRoutes } from "../src/product/integrations/growth-channels";
import { ConnectionVault } from "../src/infrastructure/vault";
import { requestDigest } from "../src/contracts/contracts";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("Growth social agent administration", () => {
  const database = `agents_growth_social_${randomUUID().replaceAll("-", "")}`;
  const issuer = "https://growth.social.test", actorIssuer = `${issuer}/identity`;
  const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privatePem = keyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicPem = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
  let admin: Pool, pool: Pool, platform: PlatformStore, channels: ChannelStore, app: ReturnType<typeof Fastify>;
  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl }); await admin.query(`CREATE DATABASE "${database}"`);
    const isolated = new URL(databaseUrl!); isolated.pathname = `/${database}`; pool = new Pool({ connectionString: isolated.href });
    await setupPlatformSchema(pool); platform = new PlatformStore(pool);
    channels = new ChannelStore(pool, new ConnectionVault("fixture", { fixture: randomBytes(32).toString("base64") }));
    app = Fastify();
    app.setErrorHandler((error, _request, reply) => {
      const value = error as Error & { statusCode?: number; code?: string };
      reply.code(value.statusCode ?? 400).send({ error: { code: value.code, message: value.message } });
    });
    registerGrowthChannelAdminRoutes(app, { pool, trust: { issuer, actorIssuer, keys: { "growth-v1": publicPem } },
      store: channels, comments: new ChannelComments(pool, channels, async () => ({ providerMessageId: null, status: "unknown" })) });
  });
  afterAll(async () => { await app?.close(); await pool?.end(); if (admin) { await dropClosedTestDatabase(admin, database); await admin.end(); } });

  async function token(body: unknown) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ product: "growth", requestDigest: requestDigest(body) })
      .setProtectedHeader({ alg: "RS256", kid: "growth-v1" }).setIssuer(issuer).setAudience("agents-product-api")
      .setSubject("growth-api").setIssuedAt(now).setExpirationTime(now + 60).setJti(randomUUID())
      .sign(await importPKCS8(privatePem, "RS256"));
  }
  async function post(body: Record<string, unknown>) {
    return app.inject({ method: "POST", url: "/internal/v1/products/growth/channels",
      headers: { authorization: `Bearer ${await token(body)}` }, payload: body });
  }
  async function fixture() {
    const owner = await platform.ensureAccount({ issuer: "https://social.admin.test", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const organization = await platform.createOrganization(owner.id, "Social");
    await pool.query("INSERT INTO agents_platform.product_execution_tenants(product,tenant_id,organization_id,client_id,issuer) VALUES('growth',$1,$2,'growth-api',$3)",
      ["growth-social-tenant", organization.id, issuer]);
    return { owner, organization };
  }
  const base = {
    version: "1", actor: { issuer: actorIssuer, subject: "growth-user-1" }, growthOrganizationId: "growth-social-tenant",
  };

  it("creates a real customer agent and binds the Growth-managed social connection", async () => {
    await fixture();
    const body = { ...base, requestId: randomUUID(), operation: "social.create", provider: "facebook",
      connectionId: "growth-connection-1", providerAssetId: "page-1", providerMode: "meta",
      name: "Sandwich Baron support", connectionName: "Sandwich Baron Page",
      instructions: "Help customers with orders and delivery.",
      scope: "both", permissionRevision: "permission-1",
      grantId: randomUUID(), intentId: randomUUID(), growthRequestId: randomUUID(), exchangeRequestId: randomUUID() };
    const response = await post(body);
    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result.connection).toMatchObject({ kind: "facebook", mode: "growth_managed", assetId: "page-1", state: "active" });
    expect(result.deployment).toMatchObject({ agentId: result.targetAgentId, state: "active" });
    const agent = (await pool.query("SELECT name,offering FROM agents_platform.agents WHERE id=$1", [result.targetAgentId])).rows[0];
    expect(agent).toEqual({ name: "Sandwich Baron support", offering: "customer-service" });
    expect((await pool.query("SELECT state,agent_id FROM agents_platform.growth_channel_grants WHERE id=$1", [body.grantId])).rows[0])
      .toEqual({ state: "active", agent_id: result.targetAgentId });
    expect((await channels.resolveDeployment("facebook", "page-1"))?.deployment.agentId).toBe(result.targetAgentId);

    const listed = await post({ ...base, requestId: randomUUID(), operation: "social.list" });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().agents).toEqual([expect.objectContaining({ agentId: result.targetAgentId, name: "Sandwich Baron support",
      provider: "facebook", providerAssetId: "page-1", state: "active", grantId: body.grantId })]);
  });
});
