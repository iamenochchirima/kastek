import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { PlatformError } from "../../contracts/contracts";
import { notificationEvent } from "./observability";
import { transaction } from "../../infrastructure/database";

export type NotificationChannel = "in_app" | "email" | "whatsapp" | "telegram";
const channelSchema = z.enum(["in_app", "email", "whatsapp", "telegram"]);
export const notificationPreferencesSchema = z.strictObject({
  channels: z.array(channelSchema).min(1).max(4).default(["in_app", "email"]),
  fallbackOrder: z.array(channelSchema).min(1).max(4).optional(),
  quietHours: z.strictObject({ start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timeZone: z.string().min(1).max(128) }).nullable().optional(),
  timeZone: z.string().min(1).max(128).default("UTC"),
});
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

  private async membership(db: Pool | PoolClient, scope: NotificationScope, ownerOnly = false) {
    const row = await db.query(`SELECT 1 FROM agents_platform.memberships WHERE organization_id=$1 AND account_id=$2
      AND revoked_at IS NULL AND ($3::boolean=false OR role='owner') FOR SHARE`, [scope.organizationId, scope.accountId, ownerOnly]);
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
    if (inserted) notificationEvent("notification.created", { notificationId: inserted.id, organizationId: input.organizationId,
      audienceKind: input.audienceKind, kind: input.kind, channels: baseChannels });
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
          const channels = await this.resolveChannels(db, input.organizationId, admin.account_id, extra);
          if (!channels.length) continue;
          await this.createInTransaction(db, { ...input, audienceKind: "member", recipientAccountId: admin.account_id,
            channels, idempotencyKey: `${input.idempotencyKey}:admin:${admin.account_id}` });
        }
      }
    }
    return dto(row);
  }

  async create(input: CreateNotification) {
    return transaction(this.pool, (db) => this.createInTransaction(db, input));
  }

  async getPreferences(scope: NotificationScope) {
    await this.membership(this.pool, scope);
    const row = (await this.pool.query("SELECT channels,fallback_order,quiet_hours,timezone FROM agents_platform.member_notification_preferences WHERE organization_id=$1 AND account_id=$2", [scope.organizationId, scope.accountId])).rows[0];
    return row ? { channels: row.channels, fallbackOrder: row.fallback_order, quietHours: row.quiet_hours, timeZone: row.timezone } : { channels: ["in_app", "email"], fallbackOrder: ["in_app", "email"], quietHours: null, timeZone: "UTC" };
  }

  async putPreferences(scope: NotificationScope, input: unknown) {
    const parsed = notificationPreferencesSchema.parse(input);
    const channels = [...new Set(parsed.channels)];
    if (channels.length !== parsed.channels.length) throw new PlatformError("NOTIFICATION_PREFERENCE_INVALID", 400, "Choose each channel once");
    if (channels.includes("email")) {
      const account = (await this.pool.query("SELECT email FROM agents_platform.accounts WHERE id=$1", [scope.accountId])).rows[0];
      if (!account?.email) throw new PlatformError("NOTIFICATION_DESTINATION_UNAVAILABLE", 409, "Add an email address first");
    }
    for (const channel of ["whatsapp", "telegram"] as const) {
      if (!channels.includes(channel)) continue;
      const linked = await this.pool.query(`SELECT 1 FROM agents_platform.member_channel_links l JOIN agents_platform.channel_connections c ON c.id=l.connection_id AND c.organization_id=l.organization_id
        WHERE l.organization_id=$1 AND l.account_id=$2 AND l.state='active' AND c.kind=$3 AND c.state='active' LIMIT 1`, [scope.organizationId, scope.accountId, channel]);
      if (!linked.rowCount) throw new PlatformError("NOTIFICATION_DESTINATION_UNAVAILABLE", 409, `Link ${channel} first`);
    }
    await this.pool.query(`INSERT INTO agents_platform.member_notification_preferences(organization_id,account_id,channels,fallback_order,quiet_hours,timezone,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,now()) ON CONFLICT(organization_id,account_id) DO UPDATE SET channels=EXCLUDED.channels,fallback_order=EXCLUDED.fallback_order,quiet_hours=EXCLUDED.quiet_hours,timezone=EXCLUDED.timezone,updated_at=now()`,
      [scope.organizationId, scope.accountId, JSON.stringify(channels), JSON.stringify(parsed.fallbackOrder ?? channels), parsed.quietHours ?? null, parsed.timeZone]);
    return this.getPreferences(scope);
  }

  async getWorkspaceDefaults(scope: NotificationScope) {
    await this.membership(this.pool, scope, true);
    const row = (await this.pool.query("SELECT channels,fallback_order FROM agents_platform.workspace_notification_defaults WHERE organization_id=$1", [scope.organizationId])).rows[0];
    return row ? { channels: row.channels, fallbackOrder: row.fallback_order } : { channels: ["in_app", "email"], fallbackOrder: ["in_app", "email"] };
  }

  async putWorkspaceDefaults(scope: NotificationScope, input: unknown) {
    await this.membership(this.pool, scope, true);
    const parsed = notificationPreferencesSchema.parse(input);
    const channels = [...new Set(parsed.channels)];
    if (channels.length !== parsed.channels.length) throw new PlatformError("NOTIFICATION_PREFERENCE_INVALID", 400, "Choose each channel once");
    await this.pool.query(`INSERT INTO agents_platform.workspace_notification_defaults(organization_id,channels,fallback_order,updated_at)
      VALUES($1,$2,$3,now()) ON CONFLICT(organization_id) DO UPDATE SET channels=EXCLUDED.channels,fallback_order=EXCLUDED.fallback_order,updated_at=now()`,
      [scope.organizationId, JSON.stringify(channels), JSON.stringify(parsed.fallbackOrder ?? channels)]);
    return this.getWorkspaceDefaults(scope);
  }

  /** Most specific configured preference decides which external channels are allowed. */
  async resolveChannels(db: Pool | PoolClient, organizationId: string, accountId: string, requested: NotificationChannel[]) {
    const preference = (await db.query("SELECT channels FROM agents_platform.member_notification_preferences WHERE organization_id=$1 AND account_id=$2", [organizationId, accountId])).rows[0];
    const workspace = preference ? null : (await db.query("SELECT channels FROM agents_platform.workspace_notification_defaults WHERE organization_id=$1", [organizationId])).rows[0];
    const allowed = new Set<string>(preference?.channels ?? workspace?.channels ?? ["in_app", "email"]);
    return requested.filter((channel) => channel === "in_app" || allowed.has(channel));
  }

  async getMemberNotificationTemplates(scope: NotificationScope) {
    await this.membership(this.pool, scope);
    return (await this.pool.query(`SELECT connection_id AS "connectionId",kind,name,language,parameters,updated_at AS "updatedAt"
      FROM agents_platform.member_notification_templates WHERE organization_id=$1 ORDER BY connection_id,kind`, [scope.organizationId])).rows;
  }

  async putMemberNotificationTemplate(scope: NotificationScope, input: unknown) {
    await this.membership(this.pool, scope, true);
    const parsed = z.strictObject({
      connectionId: z.uuid(),
      kind: z.enum(["schedule_digest", "schedule_failure", "schedule_review"]),
      name: z.string().regex(/^[a-z0-9_]{1,512}$/),
      language: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
      parameters: z.array(z.enum(["title", "body", "link"])).max(3).default(["title", "link"]),
    }).parse(input);
    const connection = (await this.pool.query(`SELECT 1 FROM agents_platform.channel_connections
      WHERE organization_id=$1 AND id=$2 AND kind='whatsapp' AND state='active'`, [scope.organizationId, parsed.connectionId])).rowCount;
    if (!connection) throw new PlatformError("NOTIFICATION_DESTINATION_UNAVAILABLE", 409, "Connect WhatsApp first");
    await this.pool.query(`INSERT INTO agents_platform.member_notification_templates(organization_id,connection_id,kind,name,language,parameters,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,now()) ON CONFLICT(organization_id,connection_id,kind)
      DO UPDATE SET name=EXCLUDED.name,language=EXCLUDED.language,parameters=EXCLUDED.parameters,updated_at=now()`,
      [scope.organizationId, parsed.connectionId, parsed.kind, parsed.name, parsed.language, JSON.stringify(parsed.parameters)]);
    return this.getMemberNotificationTemplates(scope);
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
      notificationEvent("notification.acknowledged", { notificationId: id, organizationId: scope.organizationId, audienceKind: row.audience_kind, accountId: scope.accountId });
      return dto((await db.query("SELECT * FROM agents_platform.notifications WHERE id=$1", [id])).rows[0]);
    });
  }

  async expireDue(limit = 100) {
    const rows = (await this.pool.query(`UPDATE agents_platform.notifications SET state='expired',updated_at=now()
      WHERE id IN (SELECT id FROM agents_platform.notifications WHERE state IN ('pending','delivered') AND expires_at<=now()
        ORDER BY expires_at LIMIT $1) RETURNING id,organization_id,kind`, [limit])).rows;
    for (const row of rows) notificationEvent("notification.expired", { notificationId: row.id, organizationId: row.organization_id, kind: row.kind });
    return rows.length;
  }
}
