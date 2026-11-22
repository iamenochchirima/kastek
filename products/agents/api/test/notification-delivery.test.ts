import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultBusinessConfiguration } from "../src/contracts/contracts";
import { setupPlatformSchema } from "../src/composition/setup";
import { PlatformStore } from "../src/product/agents/store";
import { NotificationDelivery } from "../src/product/notifications/delivery";
import { NotificationService } from "../src/product/notifications/notifications";
import { MemberChannels } from "../src/product/assistant/member-channels";
import { dropClosedTestDatabase } from "./support/database-cleanup";

const databaseUrl = process.env.AGENTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("notification delivery", () => {
  let admin: Pool, pool: Pool, store: PlatformStore, notifications: NotificationService;
  const name = `agents_notification_delivery_${randomUUID().replaceAll("-", "")}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    pool = new Pool({ connectionString: url.href });
    await setupPlatformSchema(pool);
    store = new PlatformStore(pool);
    notifications = new NotificationService(pool);
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await dropClosedTestDatabase(admin, name);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM agents_platform.notification_attempts");
    await pool.query("DELETE FROM agents_platform.notifications");
  });

  async function fixture() {
    const account = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "owner@example.test", displayName: "Owner" });
    const org = await store.createOrganization(account.id, "Notifications");
    return { account, org };
  }

  async function whatsappLink(f: Awaited<ReturnType<typeof fixture>>, inboundAt = new Date()) {
    const connection = randomUUID();
    await pool.query(`INSERT INTO agents_platform.channel_connections(id,organization_id,created_by,kind,name,asset_id,mode,state,revision,credential_revision)
      VALUES($1,$2,$3,'whatsapp','WhatsApp',$4,'cloud_api','active',1,0)`, [connection, f.org.id, f.account.id, `fixture-${connection}`]);
    const link = randomUUID();
    await pool.query(`INSERT INTO agents_platform.member_channel_links(id,organization_id,account_id,connection_id,connection_revision,credential_revision,state,expires_at,sender_id,chat_id,latest_inbound_at)
      VALUES($1,$2,$3,$4,1,0,'active',now()+interval '1 day','sender','chat',$5)`, [link, f.org.id, f.account.id, connection, inboundAt]);
    return { connection, link };
  }

  function input(f: Awaited<ReturnType<typeof fixture>>, channels: Array<"in_app" | "email" | "whatsapp" | "telegram">) {
    return {
      organizationId: f.org.id,
      audienceKind: "member" as const,
      recipientAccountId: f.account.id,
      kind: "schedule_digest",
      sourceKind: "test",
      sourceId: randomUUID(),
      title: "Unread messages",
      body: "Open the inbox.",
      data: {},
      channels,
      acknowledgementWindowHours: 72,
      idempotencyKey: randomUUID(),
    };
  }

  it("stores preferences and filters workspace email fan-out", async () => {
    const f = await fixture();
    const scope = { accountId: f.account.id, organizationId: f.org.id };
    expect(await notifications.getPreferences(scope)).toMatchObject({ channels: ["in_app", "email"] });
    await notifications.putPreferences(scope, { channels: ["in_app"], fallbackOrder: ["in_app"], timeZone: "UTC" });
    expect(await notifications.getPreferences(scope)).toMatchObject({ channels: ["in_app"] });
    await notifications.create({ ...input(f, ["in_app", "email"]), audienceKind: "workspace", recipientAccountId: null });
    const withoutEmail = await notifications.list(scope);
    expect(withoutEmail.some((item) => item.audienceKind === "member" && item.channelsRequested.includes("email"))).toBe(false);
    await notifications.putPreferences(scope, { channels: ["in_app", "email"], fallbackOrder: ["in_app", "email"], timeZone: "UTC" });
    await notifications.create({ ...input(f, ["in_app", "email"]), audienceKind: "workspace", recipientAccountId: null });
    const withEmail = await notifications.list(scope);
    expect(withEmail.some((item) => item.audienceKind === "member" && item.channelsRequested.includes("email"))).toBe(true);
  });

  it("delivers email after the in-app notice and settles the notification", async () => {
    const f = await fixture();
    const sender = { send: vi.fn(async () => ({ state: "accepted" as const, providerId: "provider-1" })) };
    const notification = await notifications.create(input(f, ["in_app", "email"]));
    const delivery = new NotificationDelivery(pool, sender);
    expect(await delivery.deliverPending()).toBe(1);
    expect(sender.send).toHaveBeenCalledOnce();
    const attempts = (await pool.query("SELECT channel,state,provider_message_id FROM agents_platform.notification_attempts WHERE notification_id=$1 ORDER BY channel", [notification.id])).rows;
    expect(attempts).toEqual([
      { channel: "email", state: "delivered", provider_message_id: "provider-1" },
      { channel: "in_app", state: "delivered", provider_message_id: null },
    ]);
    expect((await pool.query("SELECT state FROM agents_platform.notifications WHERE id=$1", [notification.id])).rows[0].state).toBe("delivered");
  });

  it("queues a private-channel notice and waits for the outbound result", async () => {
    const f = await fixture();
    const { connection, link } = await whatsappLink(f);
    const members = { notify: vi.fn(async () => ({ delivered: true as const, linkId: link, channel: "whatsapp" })) };
    const notification = await notifications.create({ ...input(f, ["whatsapp"]), data: { link: `/app/${f.org.id}/inbox` } });
    const delivery = new NotificationDelivery(pool, undefined, members);
    expect(await delivery.deliverPending()).toBe(1);
    expect(members.notify).toHaveBeenCalledOnce();
    expect(members.notify.mock.calls[0]![0].body).toContain(`/app/${f.org.id}/inbox`);
    const attempt = (await pool.query("SELECT state FROM agents_platform.notification_attempts WHERE notification_id=$1 AND channel='whatsapp'", [notification.id])).rows[0];
    expect(attempt.state).toBe("sent");
    expect((await pool.query("SELECT state FROM agents_platform.notifications WHERE id=$1", [notification.id])).rows[0].state).toBe("pending");
    await pool.query(`INSERT INTO agents_platform.channel_outbound(id,organization_id,connection_id,member_link_id,member_notice_key,segment,ownership_generation,connection_revision,credential_revision,request,digest,state)
      VALUES($1,$2,$3,$4,$5,0,1,1,0,'{}',$6,'delivered')`,
      [randomUUID(), f.org.id, connection, link, `notification:${notification.id}:whatsapp`, "a".repeat(64)]);
    expect(await delivery.reconcilePrivateChannels()).toBe(1);
    expect((await pool.query("SELECT state FROM agents_platform.notification_attempts WHERE notification_id=$1 AND channel='whatsapp'", [notification.id])).rows[0].state).toBe("delivered");
    expect((await pool.query("SELECT state FROM agents_platform.notifications WHERE id=$1", [notification.id])).rows[0].state).toBe("delivered");
  });

  it("expires unacknowledged notifications", async () => {
    const f = await fixture();
    const notification = await notifications.create(input(f, ["in_app"]));
    await pool.query("UPDATE agents_platform.notifications SET expires_at=now()-interval '1 second' WHERE id=$1", [notification.id]);
    expect(await notifications.expireDue()).toBeGreaterThanOrEqual(1);
    expect((await pool.query("SELECT state FROM agents_platform.notifications WHERE id=$1", [notification.id])).rows[0].state).toBe("expired");
  });

  it("keeps in-app delivery when the email attempt fails", async () => {
    const f = await fixture();
    const sender = { send: vi.fn(async () => ({ state: "rejected" as const, status: 422 })) };
    const notification = await notifications.create(input(f, ["in_app", "email"]));
    const delivery = new NotificationDelivery(pool, sender);
    await delivery.deliverPending();
    const attempts = (await pool.query("SELECT channel,state FROM agents_platform.notification_attempts WHERE notification_id=$1 ORDER BY channel", [notification.id])).rows;
    expect(attempts).toEqual([{ channel: "email", state: "failed" }, { channel: "in_app", state: "delivered" }]);
    expect((await pool.query("SELECT state FROM agents_platform.notifications WHERE id=$1", [notification.id])).rows[0].state).toBe("delivered");
  });

  it("falls back to the next channel only after a failure", async () => {
    const f = await fixture();
    const sender = { send: vi.fn(async () => ({ state: "rejected" as const, status: 422 })) };
    const members = { notify: vi.fn(async () => ({ delivered: true as const, linkId: "link-1", channel: "whatsapp" })) };
    const notification = await notifications.create(input(f, ["email", "whatsapp"]));
    const delivery = new NotificationDelivery(pool, sender, members);
    expect(await delivery.deliverPending()).toBe(2);
    expect(sender.send).toHaveBeenCalledOnce();
    expect(members.notify).toHaveBeenCalledOnce();
    expect(members.notify.mock.calls[0]![0]).toMatchObject({ body: "Unread messages\nOpen the inbox." });
    const attempts = (await pool.query("SELECT channel,state,error_code FROM agents_platform.notification_attempts WHERE notification_id=$1 ORDER BY channel", [notification.id])).rows;
    expect(attempts).toEqual([
      { channel: "email", state: "failed", error_code: "EMAIL_REJECTED" },
      { channel: "whatsapp", state: "sent", error_code: null },
    ]);
  });

  it("falls back when a private-channel link is unavailable", async () => {
    const f = await fixture();
    const sender = { send: vi.fn(async () => ({ state: "accepted" as const, providerId: "provider-1" })) };
    const members = { notify: vi.fn(async () => ({ delivered: false as const, reason: "link_unavailable" as const })) };
    const notification = await notifications.create(input(f, ["whatsapp", "email"]));
    const delivery = new NotificationDelivery(pool, sender, members);
    expect(await delivery.deliverPending()).toBe(2);
    expect(members.notify).toHaveBeenCalledOnce();
    expect(sender.send).toHaveBeenCalledOnce();
    const attempts = (await pool.query("SELECT channel,state,error_code FROM agents_platform.notification_attempts WHERE notification_id=$1 ORDER BY channel", [notification.id])).rows;
    expect(attempts).toEqual([
      { channel: "email", state: "delivered", error_code: null },
      { channel: "whatsapp", state: "failed", error_code: "LINK_UNAVAILABLE" },
    ]);
  });

  it("uses an approved member template outside the WhatsApp window", async () => {
    const f = await fixture();
    const { connection, link } = await whatsappLink(f, new Date(Date.now() - 48 * 3_600_000));
    const previous = process.env.AGENTS_MEMBER_ASSISTANT_ORGANIZATIONS;
    process.env.AGENTS_MEMBER_ASSISTANT_ORGANIZATIONS = "*";
    try {
      const members = new MemberChannels(pool), scope = { organizationId: f.org.id, accountId: f.account.id };
      expect(await members.notify({ ...scope, channel: "whatsapp", key: "notification:missing:whatsapp", body: "Open the inbox.",
        title: "1 unread conversation", link: "https://app.test/app/inbox", kind: "schedule_digest" }))
        .toEqual({ delivered: false, reason: "approved_template_required" });
      await notifications.putMemberNotificationTemplate(scope, { connectionId: connection, kind: "schedule_digest",
        name: "schedule_digest_v1", language: "en", parameters: ["title", "link"] });
      const result = await members.notify({ ...scope, channel: "whatsapp", key: "notification:template:whatsapp",
        body: "Open the inbox.", title: "1 unread conversation", link: "https://app.test/app/inbox", kind: "schedule_digest" });
      expect(result.delivered).toBe(true);
      const row = (await pool.query("SELECT * FROM agents_platform.channel_outbound WHERE member_link_id=$1 AND member_notice_key=$2", [link, "notification:template:whatsapp"])).rows[0];
      expect(row.request).toMatchObject({ text: "", template: { name: "schedule_digest_v1", language: "en",
        components: [{ type: "body", parameters: [{ type: "text", text: "1 unread conversation" }, { type: "text", text: "https://app.test/app/inbox" }] }] } });
      const client = await pool.connect();
      try { await client.query("BEGIN"); await expect(members.outboundAuthority(client, row)).resolves.toBeTruthy(); await client.query("ROLLBACK"); }
      finally { client.release(); }
      const member = await store.ensureAccount({ issuer: "https://fixture.example", subject: randomUUID(), email: "member@example.test", displayName: "Member" });
      await pool.query("INSERT INTO agents_platform.memberships(organization_id,account_id,role) VALUES($1,$2,'member')", [f.org.id, member.id]);
      await expect(notifications.putMemberNotificationTemplate({ organizationId: f.org.id, accountId: member.id }, { connectionId: connection,
        kind: "schedule_digest", name: "schedule_digest_v1", language: "en", parameters: ["title", "link"] }))
        .rejects.toMatchObject({ code: "NOTIFICATION_ACCESS_DENIED" });
    } finally {
      if (previous === undefined) delete process.env.AGENTS_MEMBER_ASSISTANT_ORGANIZATIONS;
      else process.env.AGENTS_MEMBER_ASSISTANT_ORGANIZATIONS = previous;
    }
  });

  it("falls back after an asynchronous private-channel failure", async () => {
    const f = await fixture();
    const { connection, link } = await whatsappLink(f);
    const members = { notify: vi.fn(async () => ({ delivered: true as const, linkId: link, channel: "whatsapp" })) };
    const sender = { send: vi.fn(async () => ({ state: "accepted" as const, providerId: "provider-1" })) };
    const notification = await notifications.create(input(f, ["whatsapp", "email"]));
    const delivery = new NotificationDelivery(pool, sender, members);
    expect(await delivery.deliverPending()).toBe(1);
    expect(members.notify).toHaveBeenCalledOnce();
    expect(sender.send).not.toHaveBeenCalled();
    expect((await pool.query("SELECT state FROM agents_platform.notification_attempts WHERE notification_id=$1 AND channel='email'", [notification.id])).rows[0].state).toBe("pending");
    await pool.query(`INSERT INTO agents_platform.channel_outbound(id,organization_id,connection_id,member_link_id,member_notice_key,segment,ownership_generation,connection_revision,credential_revision,request,digest,state)
      VALUES($1,$2,$3,$4,$5,0,1,1,0,'{}',$6,'failed')`,
      [randomUUID(), f.org.id, connection, link, `notification:${notification.id}:whatsapp`, "b".repeat(64)]);
    expect(await delivery.reconcilePrivateChannels()).toBe(1);
    expect((await pool.query("SELECT state FROM agents_platform.notification_attempts WHERE notification_id=$1 AND channel='whatsapp'", [notification.id])).rows[0].state).toBe("failed");
    expect(await delivery.deliverPending()).toBe(1);
    expect(sender.send).toHaveBeenCalledOnce();
    expect((await pool.query("SELECT state FROM agents_platform.notifications WHERE id=$1", [notification.id])).rows[0].state).toBe("delivered");
  });

  it("stops at the first delivered channel", async () => {
    const f = await fixture();
    const sender = { send: vi.fn(async () => ({ state: "accepted" as const, providerId: "provider-1" })) };
    const members = { notify: vi.fn(async () => ({ delivered: true as const, linkId: "link-1", channel: "whatsapp" })) };
    const notification = await notifications.create(input(f, ["email", "whatsapp"]));
    const delivery = new NotificationDelivery(pool, sender, members);
    expect(await delivery.deliverPending()).toBe(1);
    expect(members.notify).not.toHaveBeenCalled();
    const skipped = (await pool.query("SELECT state,error_code FROM agents_platform.notification_attempts WHERE notification_id=$1 AND channel='whatsapp'", [notification.id])).rows[0];
    expect(skipped).toEqual({ state: "failed", error_code: "NOTIFICATION_FALLBACK_NOT_USED" });
  });

  it("stops escalation when a channel outcome is uncertain", async () => {
    const f = await fixture();
    const sender = { send: vi.fn(async () => ({ state: "unknown" as const })) };
    const members = { notify: vi.fn(async () => ({ delivered: true as const, linkId: "link-1", channel: "whatsapp" })) };
    const notification = await notifications.create(input(f, ["email", "whatsapp"]));
    const delivery = new NotificationDelivery(pool, sender, members);
    expect(await delivery.deliverPending()).toBe(1);
    expect(members.notify).not.toHaveBeenCalled();
    const attempts = (await pool.query("SELECT channel,state FROM agents_platform.notification_attempts WHERE notification_id=$1 ORDER BY channel", [notification.id])).rows;
    expect(attempts).toEqual([
      { channel: "email", state: "uncertain" },
      { channel: "whatsapp", state: "failed" },
    ]);
  });

  it("records a rejected email as failed and leaves no pending attempt", async () => {
    const f = await fixture();
    const sender = { send: vi.fn(async () => ({ state: "rejected" as const, status: 422 })) };
    const notification = await notifications.create(input(f, ["email"]));
    const delivery = new NotificationDelivery(pool, sender);
    await delivery.deliverPending();
    const attempt = (await pool.query("SELECT state,error_code FROM agents_platform.notification_attempts WHERE notification_id=$1", [notification.id])).rows[0];
    expect(attempt).toMatchObject({ state: "failed", error_code: "EMAIL_REJECTED" });
    expect((await pool.query("SELECT state FROM agents_platform.notifications WHERE id=$1", [notification.id])).rows[0].state).toBe("failed");
  });
});
