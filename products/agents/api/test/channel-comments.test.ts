import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { ChannelStore } from "../src/product/channels/channel-store";
import { ChannelComments, type CommentReplySender } from "../src/product/channels/channel-comments";
import { ConnectionVault } from "../src/infrastructure/vault";
import { ChannelAdapterError, type ChannelCommentEvent } from "../src/contracts/channel-adapters";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("public channel comments", () => {
  const database = `agents_channel_comments_${randomUUID().replaceAll("-", "")}`;
  let admin: Pool, pool: Pool, platform: PlatformStore, channels: ChannelStore, comments: ChannelComments;
  let senderCalls = 0;
  let sender: CommentReplySender = async () => ({ providerMessageId: "reply-1", status: "accepted" });
  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl }); await admin.query(`CREATE DATABASE "${database}"`);
    const url = new URL(databaseUrl!); url.pathname = `/${database}`; pool = new Pool({ connectionString: url.href });
    await setupPlatformSchema(pool); platform = new PlatformStore(pool);
    channels = new ChannelStore(pool, new ConnectionVault("fixture", { fixture: randomBytes(32).toString("base64") }));
    comments = new ChannelComments(pool, channels, async input => { senderCalls++; return sender(input); },
      async () => "Thanks for asking — yes, we deliver.");
  });
  afterAll(async () => { await pool?.end(); if (admin) { await dropClosedTestDatabase(admin, database); await admin.end(); } });
  async function fixture(provider: "facebook" | "instagram" = "facebook") {
    const account = await platform.ensureAccount({ issuer: "https://comments.fixture.test", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const organization = await platform.createOrganization(account.id, "Comments");
    const scope = { accountId: account.id, organizationId: organization.id };
    const created = await platform.createConfiguredAgent({ ...scope, name: "Support", offering: "faq" });
    const assetId = `asset-${randomUUID()}`;
    const connection = await channels.create(scope, { kind: provider, name: "Page", mode: "meta", assetId,
      state: "active", credentials: { accessToken: "fixture-page-token" } });
    const deployment = await channels.bind(scope, connection.id, { expectedRevision: connection.revision, agentId: created.agent.id });
    return { scope, agent: created.agent, connection, deployment, assetId };
  }
  function event(f: Awaited<ReturnType<typeof fixture>>, value: Partial<ChannelCommentEvent> = {}): ChannelCommentEvent {
    return { provider: "facebook", assetId: f.assetId, eventId: `event-${randomUUID()}`, providerCommentId: "comment-1",
      providerPostId: "post-1", authorProviderId: "customer", authorName: "Nomsa", body: "Do you deliver?",
      occurredAt: "2026-11-20T10:00:00.000Z", change: "created", ...value };
  }
  it("deduplicates provider comments, applies edits and keeps deletion terminal", async () => {
    const f = await fixture();
    expect(await comments.ingest("facebook", [event(f)])).toBe(1);
    expect(await comments.ingest("facebook", [event(f)])).toBe(0);
    expect((await pool.query("SELECT count(*)::int count FROM agents_platform.channel_comments WHERE organization_id=$1", [f.scope.organizationId])).rows[0].count).toBe(1);
    await comments.ingest("facebook", [event(f, { change: "edited", body: "Do you deliver to Soweto?" })]);
    let list = await comments.list(f.scope, f.agent.id, {});
    expect(list.comments).toHaveLength(1);
    expect(list.comments[0]).toMatchObject({ body: "Do you deliver to Soweto?", state: "received", authorName: "Nomsa" });
    await comments.ingest("facebook", [event(f, { change: "deleted" })]);
    const deleted = await comments.get(f.scope, f.agent.id, list.comments[0]!.id);
    expect(deleted.state).toBe("deleted");
    await expect(comments.reply(f.scope, f.agent.id, deleted.id, { body: "Hello", requestKey: randomUUID() }))
      .rejects.toMatchObject({ code: "COMMENT_DELETED" });
  });
  it("requires comments.reply for drafting and sending, then sends exactly once per request key", async () => {
    const f = await fixture();
    await comments.ingest("facebook", [event(f)]);
    const [summary] = (await comments.list(f.scope, f.agent.id, {})).comments;
    const member = await platform.ensureAccount({ issuer: "https://comments.fixture.test", subject: randomUUID(), email: "member@example.test", displayName: "Member" });
    await pool.query("INSERT INTO agents_platform.memberships(organization_id,account_id,role) VALUES($1,$2,'member')", [f.scope.organizationId, member.id]);
    const memberScope = { accountId: member.id, organizationId: f.scope.organizationId };
    await expect(comments.draftReply(memberScope, f.agent.id, summary!.id)).rejects.toMatchObject({ code: "INSUFFICIENT_ROLE" });
    await expect(comments.reply(memberScope, f.agent.id, summary!.id, { body: "Yes", requestKey: randomUUID() })).rejects.toMatchObject({ code: "INSUFFICIENT_ROLE" });
    const draft = await comments.draftReply(f.scope, f.agent.id, summary!.id);
    expect(draft).toMatchObject({ state: "draft", body: "Thanks for asking — yes, we deliver." });
    expect((await comments.get(f.scope, f.agent.id, summary!.id)).state).toBe("awaiting_review");
    senderCalls = 0;
    const key = randomUUID();
    const sent = await comments.reply(f.scope, f.agent.id, summary!.id, { body: "Yes, we deliver to Soweto.", requestKey: key });
    expect(sent).toMatchObject({ state: "sent", providerReplyId: "reply-1" });
    expect(senderCalls).toBe(1);
    const replay = await comments.reply(f.scope, f.agent.id, summary!.id, { body: "Yes, we deliver to Soweto.", requestKey: key });
    expect(replay.id).toBe(sent.id); expect(senderCalls).toBe(1);
    const detail = await comments.get(f.scope, f.agent.id, summary!.id);
    expect(detail.state).toBe("replied");
    expect(detail.replies.some(reply => reply.state === "draft")).toBe(false);
    await expect(comments.reply(f.scope, f.agent.id, summary!.id, { body: "Second reply", requestKey: randomUUID() }))
      .rejects.toMatchObject({ code: "COMMENT_ALREADY_REPLIED" });
  });
  it("records rejected and unknown reply outcomes without retrying", async () => {
    const f = await fixture("instagram");
    await comments.ingest("instagram", [event(f, { provider: "instagram", providerCommentId: "comment-2", providerPostId: "media-1" })]);
    const [summary] = (await comments.list(f.scope, f.agent.id, {})).comments;
    senderCalls = 0;
    sender = async () => { throw new ChannelAdapterError("CHANNEL_PERMISSION_DENIED", "rejected", 403); };
    await expect(comments.reply(f.scope, f.agent.id, summary!.id, { body: "Hello", requestKey: randomUUID() }))
      .rejects.toMatchObject({ code: "CHANNEL_PERMISSION_DENIED" });
    expect(senderCalls).toBe(1);
    const failed = await comments.get(f.scope, f.agent.id, summary!.id);
    expect(failed.state).toBe("failed"); expect(failed.replies.at(-1)?.state).toBe("failed");
    sender = async () => { throw new ChannelAdapterError("CHANNEL_SEND_OUTCOME_UNKNOWN", "unknown"); };
    await expect(comments.reply(f.scope, f.agent.id, summary!.id, { body: "Hello again", requestKey: randomUUID() }))
      .rejects.toMatchObject({ code: "CHANNEL_SEND_OUTCOME_UNKNOWN" });
    const unknown = await comments.get(f.scope, f.agent.id, summary!.id);
    expect(unknown.state).toBe("unknown"); expect(unknown.replies.at(-1)?.state).toBe("unknown");
    sender = async () => ({ providerMessageId: "reply-1", status: "accepted" });
  });
  it("keeps comments scoped to the agent that owns the channel", async () => {
    const f = await fixture();
    await comments.ingest("facebook", [event(f)]);
    const other = await platform.createConfiguredAgent({ ...f.scope, name: "Other", offering: "faq" });
    expect((await comments.list(f.scope, other.agent.id, {})).comments).toEqual([]);
    const [summary] = (await comments.list(f.scope, f.agent.id, {})).comments;
    await expect(comments.get(f.scope, other.agent.id, summary!.id)).rejects.toMatchObject({ code: "COMMENT_NOT_FOUND" });
    await expect(comments.ingest("facebook", [event(f, { assetId: "unknown-asset" })])).rejects.toMatchObject({ code: "CHANNEL_DESTINATION_UNAVAILABLE" });
  });
});
