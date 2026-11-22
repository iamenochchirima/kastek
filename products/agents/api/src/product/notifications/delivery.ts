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
      WHEN EXISTS(SELECT 1 FROM agents_platform.notification_attempts WHERE notification_id=$1 AND state='uncertain') THEN 'uncertain'
      WHEN NOT EXISTS(SELECT 1 FROM agents_platform.notification_attempts WHERE notification_id=$1 AND state IN ('pending','sent')) THEN 'failed'
      ELSE state END, updated_at=now()
      WHERE id=$1 AND state IN ('pending','delivered')`, [notificationId]);
  }

  private async deliverOne(notification: Record<string, any>, attempt: Record<string, any>): Promise<"delivered" | "failed" | "uncertain"> {
    try {
      if (attempt.channel === "email") {
        if (notification.audience_kind !== "member" || !notification.recipient_account_id) { await this.attempt(attempt.id, "failed", "WORKSPACE_EMAIL_UNAVAILABLE"); return "failed"; }
        if (!this.email) { await this.attempt(attempt.id, "failed", "EMAIL_UNAVAILABLE"); return "failed"; }
        const account = (await this.pool.query("SELECT email FROM agents_platform.accounts WHERE id=$1", [notification.recipient_account_id])).rows[0];
        if (!account?.email) { await this.attempt(attempt.id, "failed", "EMAIL_UNAVAILABLE"); return "failed"; }
        const result = await this.email.send({ to: account.email, subject: notification.title, text: notification.body,
          idempotencyKey: key(`${notification.idempotency_key}_${attempt.channel}`) }, async () => this.attempt(attempt.id, "sent"));
        if (result.state === "accepted") { await this.attempt(attempt.id, "delivered", null, result.providerId); return "delivered"; }
        if (result.state === "rejected") { await this.attempt(attempt.id, "failed", "EMAIL_REJECTED"); return "failed"; }
        await this.attempt(attempt.id, "uncertain", "EMAIL_UNCERTAIN");
        return "uncertain";
      }
      if (notification.audience_kind !== "member" || !notification.recipient_account_id) { await this.attempt(attempt.id, "failed", "WORKSPACE_CHANNEL_UNAVAILABLE"); return "failed"; }
      if (!this.members) { await this.attempt(attempt.id, "failed", "CHANNEL_UNAVAILABLE"); return "failed"; }
      const result = await this.members.notify({ organizationId: notification.organization_id, accountId: notification.recipient_account_id,
        channel: attempt.channel, key: `notification:${notification.id}:${attempt.channel}`, body: `${notification.title}\n${notification.body}` });
      if (result.delivered) { await this.attempt(attempt.id, "sent"); return "delivered"; }
      await this.attempt(attempt.id, "failed", "LINK_UNAVAILABLE");
      return "failed";
    } catch {
      await this.attempt(attempt.id, "uncertain", "DELIVERY_UNCERTAIN");
      return "uncertain";
    }
  }

  async deliverPending(limit = 20): Promise<number> {
    const notifications = (await this.pool.query(`SELECT n.* FROM agents_platform.notifications n
      WHERE n.state IN ('pending','delivered') AND EXISTS(SELECT 1 FROM agents_platform.notification_attempts a
        WHERE a.notification_id=n.id AND a.state='pending' AND a.channel IN ('email','whatsapp','telegram'))
      ORDER BY n.created_at,n.id LIMIT $1`, [limit])).rows;
    let processed = 0;
    for (const notification of notifications) {
      const attempts = (await this.pool.query("SELECT * FROM agents_platform.notification_attempts WHERE notification_id=$1", [notification.id])).rows;
      const requested: string[] = Array.isArray(notification.channels_requested) ? notification.channels_requested : [];
      const rank = (channel: string) => { const index = requested.indexOf(channel); return index < 0 ? requested.length : index; };
      const pending = attempts.filter((attempt) => attempt.channel !== "in_app" && attempt.state === "pending")
        .sort((left, right) => rank(left.channel) - rank(right.channel));
      let settled = attempts.some((attempt) => attempt.channel !== "in_app" && ["delivered", "sent", "uncertain"].includes(attempt.state));
      for (const attempt of pending) {
        if (settled) { await this.attempt(attempt.id, "failed", "NOTIFICATION_FALLBACK_NOT_USED"); continue; }
        processed++;
        const outcome = await this.deliverOne(notification, attempt);
        if (outcome !== "failed") settled = true;
      }
      await this.settle(notification.id);
    }
    return processed;
  }
}
