import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { PlatformError } from "../../contracts/contracts";
import { transaction } from "../../infrastructure/database";

export type NotificationChannel = "in_app" | "email" | "whatsapp" | "telegram";
export interface NotificationScope { accountId: string; organizationId: string }
export interface CreateNotification {
  organizationId: string;
  audienceKind: "member" | "workspace";
  recipientAccountId?: string | null;
  kind: string;
  sourceKind: string;
  sourceId: string;
  title: string;
  body: string;
  data: unknown;
  channels: NotificationChannel[];
  acknowledgementWindowHours: number;
  idempotencyKey: string;
}

const denied = () => new PlatformError("NOTIFICATION_ACCESS_DENIED", 403, "Notification access is unavailable");
const missing = () => new PlatformError("NOTIFICATION_NOT_FOUND", 404, "Notification not found");
const timestamp = (value: unknown) => (value instanceof Date ? value.toISOString() : value ?? null);

function dto(row: Record<string, any>) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    audienceKind: row.audience_kind,
    recipientAccountId: row.recipient_account_id,
    kind: row.kind,
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    title: row.title,
    body: row.body,
    data: row.data,
    state: row.state,
    channelsRequested: row.channels_requested,
    expiresAt: timestamp(row.expires_at),
    acknowledgedAt: timestamp(row.acknowledged_at),
    createdAt: timestamp(row.created_at),
  };
}

export class NotificationService {
  constructor(readonly pool: Pool) {}

  private async membership(db: Pool | PoolClient, scope: NotificationScope) {
    const row = await db.query("SELECT 1 FROM agents_platform.memberships WHERE organization_id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE", [scope.organizationId, scope.accountId]);
    if (!row.rowCount) throw denied();
  }

  async createInTransaction(db: PoolClient, input: CreateNotification) {
    if (!input.channels.length) throw new PlatformError("NOTIFICATION_CHANNEL_REQUIRED", 400, "Choose a delivery channel");
    const baseChannels: NotificationChannel[] = input.audienceKind === "workspace" ? ["in_app"] : input.channels;
    const inserted = (await db.query(`INSERT INTO agents_platform.notifications
      (id,organization_id,audience_kind,recipient_account_id,kind,source_kind,source_id,title,body,data,state,channels_requested,expires_at,idempotency_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12,$13)
      ON CONFLICT(idempotency_key) DO NOTHING RETURNING *`,
      [randomUUID(), input.organizationId, input.audienceKind, input.recipientAccountId ?? null, input.kind, input.sourceKind,
        input.sourceId, input.title, input.body, input.data, JSON.stringify(baseChannels),
        new Date(Date.now() + input.acknowledgementWindowHours * 3_600_000), input.idempotencyKey])).rows[0];
    let row = inserted;
    if (!inserted) {
      row = (await db.query("SELECT * FROM agents_platform.notifications WHERE idempotency_key=$1", [input.idempotencyKey])).rows[0];
    } else {
      let delivered = false;
      for (const channel of baseChannels) {
        const destination = input.recipientAccountId ?? `workspace:${input.organizationId}`;
        const state = channel === "in_app" ? "delivered" : "pending";
        await db.query(`INSERT INTO agents_platform.notification_attempts(id,notification_id,channel,destination_id,state,settled_at)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(notification_id,channel,destination_id) DO NOTHING`,
          [randomUUID(), inserted.id, channel, destination, state, channel === "in_app" ? new Date() : null]);
        if (channel === "in_app") delivered = true;
      }
      if (delivered) await db.query("UPDATE agents_platform.notifications SET state='delivered',updated_at=now() WHERE id=$1", [inserted.id]);
      row = (await db.query("SELECT * FROM agents_platform.notifications WHERE id=$1", [inserted.id])).rows[0];
    }
    if (input.audienceKind === "workspace") {
      const extra = input.channels.filter((channel) => channel !== "in_app");
      if (extra.length) {
        const admins = (await db.query("SELECT account_id FROM agents_platform.memberships WHERE organization_id=$1 AND role='owner' AND revoked_at IS NULL", [input.organizationId])).rows;
        for (const admin of admins) {
          await this.createInTransaction(db, { ...input, audienceKind: "member", recipientAccountId: admin.account_id,
            channels: extra, idempotencyKey: `${input.idempotencyKey}:admin:${admin.account_id}` });
        }
      }
    }
    return dto(row);
  }

  async create(input: CreateNotification) {
    return transaction(this.pool, (db) => this.createInTransaction(db, input));
  }

  async list(scope: NotificationScope) {
    await this.membership(this.pool, scope);
    const rows = (await this.pool.query(`SELECT n.*, EXISTS(SELECT 1 FROM agents_platform.workspace_notification_acknowledgements a
        WHERE a.notification_id=n.id AND a.account_id=$2) AS acknowledged_by_me
      FROM agents_platform.notifications n
      WHERE n.organization_id=$1 AND (n.recipient_account_id=$2 OR (n.audience_kind='workspace'
        AND EXISTS(SELECT 1 FROM agents_platform.memberships m WHERE m.organization_id=n.organization_id AND m.account_id=$2 AND m.revoked_at IS NULL)))
      ORDER BY n.created_at DESC,n.id DESC LIMIT 50`, [scope.organizationId, scope.accountId])).rows;
    return rows.map((row) => ({ ...dto(row), acknowledgedByMe: Boolean(row.acknowledged_by_me) }));
  }

  async acknowledge(scope: NotificationScope, id: string) {
    return transaction(this.pool, async (db) => {
      await this.membership(db, scope);
      const row = (await db.query("SELECT * FROM agents_platform.notifications WHERE id=$1 AND organization_id=$2 FOR UPDATE", [id, scope.organizationId])).rows[0];
      if (!row) throw missing();
      if (row.audience_kind === "member" && row.recipient_account_id !== scope.accountId) throw denied();
      if (row.audience_kind === "workspace") {
        await db.query(`INSERT INTO agents_platform.workspace_notification_acknowledgements(notification_id,account_id,acknowledged_at)
          VALUES($1,$2,now()) ON CONFLICT(notification_id,account_id) DO NOTHING`, [id, scope.accountId]);
      }
      await db.query("UPDATE agents_platform.notifications SET state='acknowledged',acknowledged_at=now(),updated_at=now() WHERE id=$1", [id]);
      return dto((await db.query("SELECT * FROM agents_platform.notifications WHERE id=$1", [id])).rows[0]);
    });
  }

  async expireDue(limit = 100) {
    return (await this.pool.query(`UPDATE agents_platform.notifications SET state='expired',updated_at=now()
      WHERE id IN (SELECT id FROM agents_platform.notifications WHERE state IN ('pending','delivered') AND expires_at<=now()
        ORDER BY expires_at LIMIT $1) RETURNING id`, [limit])).rowCount;
  }
}
