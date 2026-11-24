import type { Pool, PoolClient } from "pg";
import { PlatformError } from "../../contracts/contracts";
import type { ChannelKind } from "../../contracts/channel-adapters";
import { transaction } from "../../infrastructure/database";

export interface ReadScope { accountId: string; organizationId: string }
export interface DigestParams { channels?: ChannelKind[]; maxItems: number; includePreviews: boolean; since?: Date }
export interface DigestConversation {
  id: string;
  channel: ChannelKind;
  displayName: string;
  unreadCount: number;
  lastMessageAt: string;
  preview: string | null;
  link: string;
}
export interface DigestResult {
  conversations: DigestConversation[];
  totalUnread: number;
  truncated: boolean;
  generatedAt: string;
}

const identityJoin = `LEFT JOIN LATERAL (
  SELECT CASE WHEN count(DISTINCT contact.id)=1 THEN max(NULLIF(trim(contact.name),'')) END AS customer_name
  FROM agents_platform.customer_record_enquiries record
  JOIN agents_platform.customer_contacts contact ON contact.organization_id=record.organization_id AND contact.id=record.contact_id
  WHERE record.organization_id=c.organization_id AND record.customer_conversation_id=c.id
) identity ON true`;

const trialExclusions = `NOT EXISTS(SELECT 1 FROM agents_platform.evaluation_trial_channels e WHERE e.session_id=c.session_id)
  AND NOT EXISTS(SELECT 1 FROM agents_platform.evaluation_trial_messaging_channels e WHERE e.deployment_id=c.channel_deployment_id)`;

export class ReadState {
  constructor(readonly pool: Pool) {}

  private async membership(db: Pool | PoolClient, scope: ReadScope) {
    const row = await db.query("SELECT 1 FROM agents_platform.memberships WHERE organization_id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE", [scope.organizationId, scope.accountId]);
    if (!row.rowCount) throw new PlatformError("INBOX_ACCESS_DENIED", 403, "Inbox access is unavailable");
  }

  async markRead(scope: ReadScope, conversationId: string, throughSequence: number) {
    return transaction(this.pool, async (db) => {
      await this.membership(db, scope);
      const conversation = (await db.query("SELECT next_sequence FROM agents_platform.customer_conversations WHERE id=$1 AND organization_id=$2 FOR SHARE", [conversationId, scope.organizationId])).rows[0];
      if (!conversation) throw new PlatformError("CONVERSATION_NOT_FOUND", 404, "Conversation not found");
      const sequence = Math.max(0, Math.min(Math.trunc(throughSequence), Number(conversation.next_sequence) - 1));
      const row = (await db.query(`INSERT INTO agents_platform.conversation_read_cursors
        (organization_id,conversation_id,account_id,last_seen_sequence,last_seen_at) VALUES($1,$2,$3,$4,now())
        ON CONFLICT(conversation_id,account_id) DO UPDATE SET
          last_seen_sequence=GREATEST(agents_platform.conversation_read_cursors.last_seen_sequence,EXCLUDED.last_seen_sequence),
          last_seen_at=now()
        RETURNING last_seen_sequence,last_seen_at`,
        [scope.organizationId, conversationId, scope.accountId, sequence])).rows[0];
      return { conversationId, lastSeenSequence: Number(row.last_seen_sequence), lastSeenAt: row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : row.last_seen_at };
    });
  }

  async markAllRead(scope: ReadScope) {
    await this.membership(this.pool, scope);
    const result = await this.pool.query(`INSERT INTO agents_platform.conversation_read_cursors
      (organization_id,conversation_id,account_id,last_seen_sequence,last_seen_at)
      SELECT c.organization_id,c.id,$2,GREATEST(c.next_sequence-1,0),now()
      FROM agents_platform.customer_conversations c
      WHERE c.organization_id=$1 AND ${trialExclusions}
      ON CONFLICT(conversation_id,account_id) DO UPDATE SET
        last_seen_sequence=GREATEST(agents_platform.conversation_read_cursors.last_seen_sequence,EXCLUDED.last_seen_sequence),
        last_seen_at=now()`, [scope.organizationId, scope.accountId]);
    return { updated: result.rowCount ?? 0 };
  }

  async unreadCount(scope: ReadScope) {
    await this.membership(this.pool, scope);
    const row = (await this.pool.query(`SELECT count(*)::int AS count
      FROM agents_platform.customer_messages m
      JOIN agents_platform.customer_conversations c ON c.id=m.conversation_id
      LEFT JOIN agents_platform.conversation_read_cursors cursor ON cursor.conversation_id=c.id AND cursor.account_id=$2
      LEFT JOIN agents_platform.membership_read_epochs epoch ON epoch.organization_id=c.organization_id AND epoch.account_id=$2
      WHERE c.organization_id=$1 AND m.author_kind='visitor'
        AND m.sequence > COALESCE(cursor.last_seen_sequence,0)
        AND m.created_at > COALESCE(epoch.read_epoch_at,'epoch'::timestamptz)
        AND ${trialExclusions}`, [scope.organizationId, scope.accountId])).rows[0];
    return { unread: Number(row.count) };
  }

  async workspaceDigest(organizationId: string, params: { states?: Array<"automation_active" | "handoff_pending" | "human_owned">; maxItems: number; since?: Date }): Promise<DigestResult> {
    const states = params.states?.length ? params.states : ["handoff_pending", "human_owned"];
    const rows = (await this.pool.query(`SELECT c.id,c.channel_kind,c.reference_number,identity.customer_name,
        count(m.id)::int AS unread_count,max(m.created_at) AS last_message_at,
        (array_agg(m.body ORDER BY m.sequence DESC))[1] AS last_body
      FROM agents_platform.customer_conversations c
      JOIN agents_platform.customer_messages m ON m.conversation_id=c.id
      ${identityJoin}
      WHERE c.organization_id=$1 AND c.state=ANY($2)
        AND m.author_kind='visitor' AND ($4::timestamptz IS NULL OR m.created_at >= $4) AND ${trialExclusions}
      GROUP BY c.id,c.channel_kind,c.reference_number,identity.customer_name
      ORDER BY max(m.created_at) DESC LIMIT $3`, [organizationId, states, params.maxItems + 1, params.since ?? null])).rows;
    const total = (await this.pool.query(`SELECT count(*)::int AS count FROM agents_platform.customer_conversations c
      WHERE c.organization_id=$1 AND c.state=ANY($2) AND EXISTS(SELECT 1 FROM agents_platform.customer_messages m WHERE m.conversation_id=c.id AND m.author_kind='visitor' AND ($3::timestamptz IS NULL OR m.created_at >= $3))`, [organizationId, states, params.since ?? null])).rows[0];
    const truncated = rows.length > params.maxItems;
    return {
      conversations: rows.slice(0, params.maxItems).map((row) => ({
        id: row.id,
        channel: row.channel_kind as ChannelKind,
        displayName: row.customer_name?.trim() || `Chat #${row.reference_number ?? "new"}`,
        unreadCount: Number(row.unread_count),
        lastMessageAt: row.last_message_at instanceof Date ? row.last_message_at.toISOString() : row.last_message_at,
        preview: null,
        link: `/app/${organizationId}/inbox?conversation=${row.id}`,
      })),
      totalUnread: Number(total.count),
      truncated,
      generatedAt: new Date().toISOString(),
    };
  }

  async digest(scope: ReadScope, params: DigestParams): Promise<DigestResult> {
    await this.membership(this.pool, scope);
    const limit = params.maxItems + 1;
    const rows = (await this.pool.query(`SELECT c.id,c.channel_kind,c.reference_number,identity.customer_name,
        count(m.id)::int AS unread_count,max(m.created_at) AS last_message_at,
        (array_agg(m.body ORDER BY m.sequence DESC))[1] AS last_body
      FROM agents_platform.customer_conversations c
      JOIN agents_platform.customer_messages m ON m.conversation_id=c.id
      LEFT JOIN agents_platform.conversation_read_cursors cursor ON cursor.conversation_id=c.id AND cursor.account_id=$2
      LEFT JOIN agents_platform.membership_read_epochs epoch ON epoch.organization_id=c.organization_id AND epoch.account_id=$2
      ${identityJoin}
      WHERE c.organization_id=$1 AND m.author_kind='visitor'
        AND m.sequence > COALESCE(cursor.last_seen_sequence,0)
        AND m.created_at > COALESCE(epoch.read_epoch_at,'epoch'::timestamptz)
        AND ($3::text[] IS NULL OR c.channel_kind=ANY($3))
        AND ($5::timestamptz IS NULL OR m.created_at >= $5)
        AND ${trialExclusions}
      GROUP BY c.id,c.channel_kind,c.reference_number,identity.customer_name
      ORDER BY max(m.created_at) DESC
      LIMIT $4`, [scope.organizationId, scope.accountId, params.channels?.length ? params.channels : null, limit, params.since ?? null])).rows;
    const total = (await this.pool.query(`SELECT count(*)::int AS count
      FROM agents_platform.customer_messages m
      JOIN agents_platform.customer_conversations c ON c.id=m.conversation_id
      LEFT JOIN agents_platform.conversation_read_cursors cursor ON cursor.conversation_id=c.id AND cursor.account_id=$2
      LEFT JOIN agents_platform.membership_read_epochs epoch ON epoch.organization_id=c.organization_id AND epoch.account_id=$2
      WHERE c.organization_id=$1 AND m.author_kind='visitor'
        AND m.sequence > COALESCE(cursor.last_seen_sequence,0)
        AND m.created_at > COALESCE(epoch.read_epoch_at,'epoch'::timestamptz)
        AND ($3::text[] IS NULL OR c.channel_kind=ANY($3))
        AND ($4::timestamptz IS NULL OR m.created_at >= $4)
        AND ${trialExclusions}`, [scope.organizationId, scope.accountId, params.channels?.length ? params.channels : null, params.since ?? null])).rows[0];
    const truncated = rows.length > params.maxItems;
    return {
      conversations: rows.slice(0, params.maxItems).map((row) => ({
        id: row.id,
        channel: row.channel_kind as ChannelKind,
        displayName: row.customer_name?.trim() || `Chat #${row.reference_number ?? "new"}`,
        unreadCount: Number(row.unread_count),
        lastMessageAt: row.last_message_at instanceof Date ? row.last_message_at.toISOString() : row.last_message_at,
        preview: params.includePreviews && row.last_body ? String(row.last_body).slice(0, 200) : null,
        link: `/app/${scope.organizationId}/inbox?conversation=${row.id}`,
      })),
      totalUnread: Number(total.count),
      truncated,
      generatedAt: new Date().toISOString(),
    };
  }
}
