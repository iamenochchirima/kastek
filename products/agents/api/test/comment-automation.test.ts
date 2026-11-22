import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { ChannelStore } from "../src/product/channels/channel-store";
import { ChannelComments } from "../src/product/channels/channel-comments";
import { ConnectionVault } from "../src/infrastructure/vault";
import type { ChannelCommentEvent } from "../src/contracts/channel-adapters";
import { classifyComment, defaultCommentPolicy } from "../src/product/channels/comment-automation";
import { dropClosedTestDatabase } from "./support/database-cleanup";

describe("comment reply policy classification", () => {
  const policy = { ...defaultCommentPolicy("org", "agent", "owner"), mode: "auto" as const };
  it("allows only configured intents and always escalates sensitive topics", () => {
    expect(classifyComment({ body: "What are your opening hours?", parentProviderCommentId: null }, policy))
      .toMatchObject({ decision: "auto", intent: "hours" });
    expect(classifyComment({ body: "Where are you located?", parentProviderCommentId: null }, policy))
      .toMatchObject({ decision: "auto", intent: "location" });
    expect(classifyComment({ body: "Do you deliver to Soweto?", parentProviderCommentId: null }, policy))
      .toMatchObject({ decision: "auto", intent: "delivery" });
    expect(classifyComment({ body: "I want a refund", parentProviderCommentId: null }, policy))
      .toMatchObject({ decision: "review", reason: "sensitive_topic" });
    expect(classifyComment({ body: "What is your favourite colour?", parentProviderCommentId: null }, policy))
      .toMatchObject({ decision: "review", reason: "intent_not_allowed" });
    expect(classifyComment({ body: "See https://spam.example", parentProviderCommentId: null }, policy))
      .toMatchObject({ decision: "review", reason: "link_in_comment" });
    expect(classifyComment({ body: "Opening hours?", parentProviderCommentId: null },
      { ...policy, blockedTopics: ["opening hours"] })).toMatchObject({ decision: "review", reason: "blocked_topic" });
  });
});

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("comment auto-reply worker", () => {
  const database = `agents_comment_automation_${randomUUID().replaceAll("-", "")}`;
  let admin: Pool, pool: Pool, platform: PlatformStore, channels: ChannelStore;
  let senderCalls = 0, sentBody = "", drafterBody = "We are open 9 to 5.";
  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl }); await admin.query(`CREATE DATABASE "${database}"`);
    const isolated = new URL(databaseUrl!); isolated.pathname = `/${database}`; pool = new Pool({ connectionString: isolated.href });
    await setupPlatformSchema(pool); platform = new PlatformStore(pool);
    channels = new ChannelStore(pool, new ConnectionVault("fixture", { fixture: randomBytes(32).toString("base64") }));
  });
  afterAll(async () => { await pool?.end(); if (admin) { await dropClosedTestDatabase(admin, database); await admin.end(); } });

  async function fixture() {
    const account = await platform.ensureAccount({ issuer: "https://automation.test", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const organization = await platform.createOrganization(account.id, "Automation");
    const scope = { accountId: account.id, organizationId: organization.id };
    const created = await platform.createConfiguredAgent({ ...scope, name: "Support", offering: "faq" });
    const assetId = `asset-${randomUUID()}`;
    const connection = await channels.create(scope, { kind: "facebook", name: "Page", mode: "meta", assetId, state: "active",
      credentials: { accessToken: "fixture" } });
    await channels.bind(scope, connection.id, { expectedRevision: connection.revision, agentId: created.agent.id });
    const comments = new ChannelComments(pool, channels, async input => { senderCalls++; sentBody = input.body; return { providerMessageId: `reply-${senderCalls}`, status: "accepted" }; },
      async () => drafterBody);
    return { scope, agent: created.agent, connection, assetId, comments };
  }
  function event(f: Awaited<ReturnType<typeof fixture>>, body = "What are your opening hours?", commentId = "comment-1"): ChannelCommentEvent {
    return { provider: "facebook", assetId: f.assetId, eventId: `event-${randomUUID()}`, providerCommentId: commentId,
      providerPostId: "post-1", authorProviderId: "customer", authorName: "Nomsa", body,
      occurredAt: "2026-11-22T10:00:00.000Z", change: "created" };
  }
  async function policy(f: Awaited<ReturnType<typeof fixture>>, value: Partial<{ mode: "draft" | "shadow" | "auto"; max: number }> = {}) {
    return f.comments.updatePolicy(f.scope, f.agent.id, { mode: value.mode ?? "auto",
      allowedIntents: ["hours", "location", "delivery"], blockedTopics: [], maxAutoRepliesPerHour: value.max ?? 5 });
  }

  it("auto-sends an allowed comment once and records the automatic origin", async () => {
    const f = await fixture(); await policy(f);
    senderCalls = 0; drafterBody = "We are open 9 to 5.";
    expect(await f.comments.ingest("facebook", [event(f)])).toBe(1);
    await f.comments.drainAutoReplies(2);
    expect(senderCalls).toBe(1); expect(sentBody).toBe("We are open 9 to 5.");
    const detail = (await f.comments.list(f.scope, f.agent.id, {})).comments[0]!;
    expect(detail.state).toBe("replied");
    const full = await f.comments.get(f.scope, f.agent.id, detail.id);
    expect(full.replies).toEqual([expect.objectContaining({ state: "sent", origin: "auto", body: "We are open 9 to 5." })]);
    await f.comments.drainAutoReplies(2); expect(senderCalls).toBe(1);
  });

  it("shadow mode records the reply without sending", async () => {
    const f = await fixture(); await policy(f, { mode: "shadow" });
    senderCalls = 0; drafterBody = "We are open 9 to 5.";
    await f.comments.ingest("facebook", [event(f)]);
    await f.comments.drainAutoReplies(2);
    expect(senderCalls).toBe(0);
    const [summary] = (await f.comments.list(f.scope, f.agent.id, {})).comments;
    expect(summary!.state).toBe("awaiting_review");
    const full = await f.comments.get(f.scope, f.agent.id, summary!.id);
    expect(full.replies).toEqual([expect.objectContaining({ state: "draft", origin: "shadow", body: "We are open 9 to 5." })]);
  });

  it("sensitive and blocked comments draft for review, and rate limits stop automatic sends", async () => {
    const f = await fixture(); await policy(f, { max: 1 });
    senderCalls = 0;
    await f.comments.ingest("facebook", [event(f, "What are your opening hours?", "comment-1")]);
    await f.comments.ingest("facebook", [event(f, "Where are you located?", "comment-2")]);
    await f.comments.ingest("facebook", [event(f, "I want a refund", "comment-3")]);
    await f.comments.drainAutoReplies(5);
    expect(senderCalls).toBe(1);
    const rows = (await f.comments.list(f.scope, f.agent.id, {})).comments;
    const states = new Map(rows.map(row => [row.providerCommentId, row.state]));
    expect(states.get("comment-1")).toBe("replied");
    expect(states.get("comment-2")).toBe("awaiting_review");
    expect(states.get("comment-3")).toBe("awaiting_review");
  });
});
