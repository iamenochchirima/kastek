import type { Pool } from "pg";
import type { MemberChannels } from "../assistant/member-channels";
import { notificationEvent } from "./observability";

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
    const row = (await this.pool.query(`UPDATE agents_platform.notification_attempts a SET state=$2,error_code=$3,
      provider_message_id=coalesce($4,a.provider_message_id),
      settled_at=CASE WHEN $2 IN ('delivered','failed','uncertain') THEN now() ELSE a.settled_at END
      FROM agents_platform.notifications n WHERE a.id=$1 AND n.id=a.notification_id
      RETURNING a.notification_id,a.channel,n.organization_id`,
      [id, state, errorCode ?? null, providerId ?? null])).rows[0];
    if (row) notificationEvent(state === "sent" ? "notification.attempted" : `notification.${state}`, {
      notificationId: row.notification_id, organizationId: row.organization_id, channel: row.channel, state, errorCode: errorCode ?? null,
    });
  }

  private async settle(notificationId: string) {
    await this.pool.query(`UPDATE agents_platform.notifications SET state=CASE
      WHEN EXISTS(SELECT 1 FROM agents_platform.notification_attempts WHERE notification_id=$1 AND state='delivered') THEN 'delivered'
      WHEN EXISTS(SELECT 1 FROM agents_platform.notification_attempts WHERE notification_id=$1 AND state='uncertain') THEN 'uncertain'
      WHEN NOT EXISTS(SELECT 1 FROM agents_platform.notification_attempts WHERE notification_id=$1 AND state IN ('pending','sent')) THEN 'failed'
      ELSE state END, updated_at=now()
      WHERE id=$1 AND state IN ('pending','delivered')`, [notificationId]);
  }

  private absoluteLink(link: string) {
    return link.startsWith("http") ? link : `${process.env.AGENTS_PUBLIC_URL ?? ""}${link}`;
  }

  async reconcilePrivateChannels(limit = 100): Promise<number> {
    const rows = (await this.pool.query(`SELECT a.id,a.notification_id,a.channel,n.organization_id,
        count(o.id)::int AS segments,
        count(*) FILTER (WHERE o.state IN ('delivered','read'))::int AS delivered,
        count(*) FILTER (WHERE o.state IN ('failed','suppressed'))::int AS failed,
        count(*) FILTER (WHERE o.state='unknown')::int AS uncertain,
        count(*) FILTER (WHERE o.state IN ('pending','sending'))::int AS pending
      FROM agents_platform.notification_attempts a
      JOIN agents_platform.notifications n ON n.id=a.notification_id
      LEFT JOIN agents_platform.channel_outbound o ON o.organization_id=n.organization_id
        AND o.member_notice_key='notification:'||a.notification_id::text||':'||a.channel
      WHERE a.channel IN ('whatsapp','telegram') AND a.state='sent'
      GROUP BY a.id,a.notification_id,a.channel,n.organization_id
      LIMIT $1`, [limit])).rows;
    for (const row of rows) {
      if (Number(row.pending) > 0) continue;
      let failed = false;
      if (Number(row.uncertain) > 0) await this.attempt(row.id, "uncertain", "CHANNEL_OUTCOME_UNCERTAIN");
      else if (Number(row.segments) === 0) { await this.attempt(row.id, "failed", "CHANNEL_DELIVERY_MISSING"); failed = true; }
      else if (Number(row.failed) > 0) { await this.attempt(row.id, "failed", Number(row.delivered) > 0 ? "CHANNEL_DELIVERY_PARTIAL" : "CHANNEL_DELIVERY_FAILED"); failed = true; }
      else if (Number(row.delivered) === Number(row.segments)) await this.attempt(row.id, "delivered");
      if (failed) {
        const requested: string[] = Array.isArray(row.channels_requested) ? row.channels_requested : [];
        const rank = requested.indexOf(row.channel);
        const attempts = (await this.pool.query("SELECT id,channel,state,error_code FROM agents_platform.notification_attempts WHERE notification_id=$1", [row.notification_id])).rows;
        for (const later of attempts) {
          if (later.channel !== "in_app" && later.state === "failed" && later.error_code === "NOTIFICATION_FALLBACK_NOT_USED" && requested.indexOf(later.channel) > rank) {
            await this.pool.query("UPDATE agents_platform.notification_attempts SET state='pending',error_code=NULL,settled_at=NULL WHERE id=$1", [later.id]);
          }
        }
      }
      await this.settle(row.notification_id);
    }
    return rows.length;
  }

  private async deliverOne(notification: Record<string, any>, attempt: Record<string, any>): Promise<"delivered" | "sent" | "failed" | "uncertain"> {
    try {
      if (attempt.channel === "email") {
        if (notification.audience_kind !== "member" || !notification.recipient_account_id) { await this.attempt(attempt.id, "failed", "WORKSPACE_EMAIL_UNAVAILABLE"); return "failed"; }
        if (!this.email) { await this.attempt(attempt.id, "failed", "EMAIL_UNAVAILABLE"); return "failed"; }
        const account = (await this.pool.query("SELECT email FROM agents_platform.accounts WHERE id=$1", [notification.recipient_account_id])).rows[0];
        if (!account?.email) { await this.attempt(attempt.id, "failed", "EMAIL_UNAVAILABLE"); return "failed"; }
        const text = notification.link ? `${notification.body}\n\n${this.absoluteLink(notification.link)}` : notification.body;
        const result = await this.email.send({ to: account.email, subject: notification.title, text,
          idempotencyKey: key(`${notification.idempotency_key}_${attempt.channel}`) }, async () => this.attempt(attempt.id, "sent"));
        if (result.state === "accepted") { await this.attempt(attempt.id, "delivered", null, result.providerId); return "delivered"; }
        if (result.state === "rejected") { await this.attempt(attempt.id, "failed", "EMAIL_REJECTED"); return "failed"; }
        await this.attempt(attempt.id, "uncertain", "EMAIL_UNCERTAIN");
        return "uncertain";
      }
      if (notification.audience_kind !== "member" || !notification.recipient_account_id) { await this.attempt(attempt.id, "failed", "WORKSPACE_CHANNEL_UNAVAILABLE"); return "failed"; }
      if (!this.members) { await this.attempt(attempt.id, "failed", "CHANNEL_UNAVAILABLE"); return "failed"; }
      const absolute = notification.link ? this.absoluteLink(notification.link) : undefined;
      const result = await this.members.notify({ organizationId: notification.organization_id, accountId: notification.recipient_account_id,
        channel: attempt.channel, key: `notification:${notification.id}:${attempt.channel}`, title: notification.title,
        body: `${notification.title}\n${notification.body}${absolute ? `\n${absolute}` : ""}`, link: absolute, kind: notification.kind });
      if (result.delivered) { await this.attempt(attempt.id, "sent"); return "sent"; }
      await this.attempt(attempt.id, "failed", result.reason === "approved_template_required" ? "WHATSAPP_TEMPLATE_REQUIRED" : "LINK_UNAVAILABLE");
      return "failed";
    } catch {
      await this.attempt(attempt.id, "uncertain", "DELIVERY_UNCERTAIN");
      return "uncertain";
    }
  }

  async deliverPending(limit = 20): Promise<number> {
    await this.reconcilePrivateChannels(limit);
    const notifications = (await this.pool.query(`SELECT n.*,n.data->>'link' AS link FROM agents_platform.notifications n
      WHERE n.state IN ('pending','delivered') AND EXISTS(SELECT 1 FROM agents_platform.notification_attempts a
        WHERE a.notification_id=n.id AND a.state='pending' AND a.channel IN ('email','whatsapp','telegram'))
      ORDER BY n.created_at,n.id LIMIT $1`, [limit])).rows;
    let processed = 0;
    for (const notification of notifications) {
      const attempts = (await this.pool.query("SELECT * FROM agents_platform.notification_attempts WHERE notification_id=$1", [notification.id])).rows;
      const requested: string[] = Array.isArray(notification.channels_requested) ? notification.channels_requested : [];
      const rank = (channel: string) => { const index = requested.indexOf(channel); return index < 0 ? requested.length : index; };
      if (attempts.some((attempt) => attempt.channel !== "in_app" && attempt.state === "sent")) continue;
      const pending = attempts.filter((attempt) => attempt.channel !== "in_app" && attempt.state === "pending")
        .sort((left, right) => rank(left.channel) - rank(right.channel));
      let settled = attempts.some((attempt) => attempt.channel !== "in_app" && ["delivered", "uncertain"].includes(attempt.state));
      for (const attempt of pending) {
        if (settled) { await this.attempt(attempt.id, "failed", "NOTIFICATION_FALLBACK_NOT_USED"); continue; }
        processed++;
        const outcome = await this.deliverOne(notification, attempt);
        if (outcome === "sent") { settled = true; break; }
        if (outcome !== "failed") settled = true;
      }
      await this.settle(notification.id);
    }
    return processed;
  }
}
