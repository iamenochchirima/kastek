import type { Pool } from "pg";
import type { MemberChannels } from "../assistant/member-channels";

export interface EmailSender {
  send(input: { to: string; subject: string; text: string; idempotencyKey: string }, beforeAttempt?: () => Promise<void>): Promise<
    { state: "accepted"; providerId: string } | { state: "rejected"; status: number } | { state: "unknown" }
  >;
}

const key = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);

/** Delivers queued email and private-channel notifications. Provider acceptance is not proven delivery. */
export class NotificationDelivery {
  constructor(readonly pool: Pool, readonly email?: EmailSender, readonly members?: Pick<MemberChannels, "notify">) {}

  private async attempt(id: string, state: "sent" | "delivered" | "failed" | "uncertain", errorCode?: string | null, providerId?: string | null) {
    await this.pool.query(`UPDATE agents_platform.notification_attempts SET state=$2,error_code=$3,
      provider_message_id=coalesce($4,provider_message_id),
      settled_at=CASE WHEN $2 IN ('delivered','failed','uncertain') THEN now() ELSE settled_at END WHERE id=$1`,
      [id, state, errorCode ?? null, providerId ?? null]);
  }

  private async settle(notificationId: string) {
    await this.pool.query(`UPDATE agents_platform.notifications SET state=CASE
      WHEN EXISTS(SELECT 1 FROM agents_platform.notification_attempts WHERE notification_id=$1 AND state IN ('delivered','sent')) THEN 'delivered'
      WHEN NOT EXISTS(SELECT 1 FROM agents_platform.notification_attempts WHERE notification_id=$1 AND state IN ('pending','sent')) THEN 'failed'
      ELSE state END, updated_at=now()
      WHERE id=$1 AND state IN ('pending','delivered')`, [notificationId]);
  }

  async deliverPending(limit = 20): Promise<number> {
    const rows = (await this.pool.query(`SELECT a.*,n.title,n.body,n.recipient_account_id,n.organization_id,n.idempotency_key,n.audience_kind
      FROM agents_platform.notification_attempts a JOIN agents_platform.notifications n ON n.id=a.notification_id
      WHERE a.state='pending' AND a.channel IN ('email','whatsapp','telegram') AND n.state IN ('pending','delivered')
      ORDER BY a.attempted_at,a.id LIMIT $1`, [limit])).rows;
    for (const row of rows) {
      try {
        if (row.channel === "email") {
          if (row.audience_kind !== "member" || !row.recipient_account_id) { await this.attempt(row.id, "failed", "WORKSPACE_EMAIL_UNAVAILABLE"); continue; }
          if (!this.email) { await this.attempt(row.id, "failed", "EMAIL_UNAVAILABLE"); continue; }
          const account = (await this.pool.query("SELECT email FROM agents_platform.accounts WHERE id=$1", [row.recipient_account_id])).rows[0];
          if (!account?.email) { await this.attempt(row.id, "failed", "EMAIL_UNAVAILABLE"); continue; }
          const result = await this.email.send({ to: account.email, subject: row.title, text: row.body,
            idempotencyKey: key(`${row.idempotency_key}_${row.channel}`) }, async () => this.attempt(row.id, "sent"));
          if (result.state === "accepted") await this.attempt(row.id, "delivered", null, result.providerId);
          else if (result.state === "rejected") await this.attempt(row.id, "failed", "EMAIL_REJECTED");
          else await this.attempt(row.id, "uncertain", "EMAIL_UNCERTAIN");
        } else {
          if (row.audience_kind !== "member" || !row.recipient_account_id) { await this.attempt(row.id, "failed", "WORKSPACE_CHANNEL_UNAVAILABLE"); continue; }
          if (!this.members) { await this.attempt(row.id, "failed", "CHANNEL_UNAVAILABLE"); continue; }
          const result = await this.members.notify({ organizationId: row.organization_id, accountId: row.recipient_account_id,
            channel: row.channel, key: `notification:${row.notification_id}:${row.channel}`, body: `${row.title}\n${row.body}` });
          if (result.delivered) await this.attempt(row.id, "sent");
          else await this.attempt(row.id, "failed", "LINK_UNAVAILABLE");
        }
        await this.settle(row.notification_id);
      } catch {
        await this.attempt(row.id, "uncertain", "DELIVERY_UNCERTAIN");
        await this.settle(row.notification_id);
      }
    }
    return rows.length;
  }
}
