import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { metrics } from "@opentelemetry/api";
import { ChannelAdapterError, type ChannelCommentEvent, type ChannelSendResult } from "../../contracts/channel-adapters";
import { PlatformError } from "../../contracts/contracts";
import type { ActionScope } from "../../contracts/connections";
import { requireActionMember } from "../../infrastructure/action-authority";
import { transaction } from "../../infrastructure/database";
import { requirePermission } from "../../platform/access";
import type { ChannelStore } from "./channel-store";
import { classifyComment, commentPolicyInputSchema, defaultCommentPolicy, type CommentPolicy, type CommentDecision } from "./comment-automation";

const meter = metrics.getMeter("kasitek.agents.social-comments");
const receivedCounter = meter.createCounter("agents.social_comment.received");
const draftedCounter = meter.createCounter("agents.social_comment.drafted");
const repliedCounter = meter.createCounter("agents.social_comment.replied");
const failedCounter = meter.createCounter("agents.social_comment.reply_failed");

type Row = Record<string, any>;

export type CommentReplySender = (input: { connection: Row; comment: Row; body: string; replyId: string }) => Promise<ChannelSendResult>;
export type CommentDrafter = (input: { scope: ActionScope; agentId: string; connection: Row; comment: CommentDto }) => Promise<string>;

export type CommentReplyDto = {
  id: string; body: string; state: "draft" | "pending" | "sending" | "sent" | "failed" | "unknown" | "suppressed";
  origin: "human" | "agent" | "auto" | "shadow";
  providerReplyId: string | null; createdBy: string | null; reviewedBy: string | null; createdAt: string; sentAt: string | null; errorCode: string | null;
};
export type CommentDto = {
  id: string; organizationId: string; connectionId: string; connectionName: string; agentId: string;
  provider: "facebook" | "instagram"; providerCommentId: string; providerPostId: string;
  parentProviderCommentId: string | null; authorProviderId: string; authorName: string | null;
  body: string; permalink: string | null; occurredAt: string | null; updatedAt: string;
  state: "received" | "drafting" | "awaiting_review" | "replied" | "failed" | "unknown" | "hidden" | "deleted";
  lastErrorCode: string | null; replies: CommentReplyDto[];
};
export type CommentSummary = Omit<CommentDto, "replies"> & { draft: CommentReplyDto | null; lastReply: CommentReplyDto | null };

function replyDto(row: Row): CommentReplyDto {
  return { id: row.id, body: row.body, state: row.state, origin: row.origin ?? "human", providerReplyId: row.provider_reply_id,
    createdBy: row.created_by ?? null, reviewedBy: row.reviewed_by,
    createdAt: row.created_at?.toISOString?.() ?? String(row.created_at),
    sentAt: row.sent_at?.toISOString?.() ?? (row.sent_at ?? null), errorCode: row.error_code };
}
function commentBase(row: Row): Omit<CommentDto, "replies"> {
  return { id: row.id, organizationId: row.organization_id, connectionId: row.connection_id,
    connectionName: row.connection_name ?? row.name ?? "", agentId: row.agent_id,
    provider: row.provider, providerCommentId: row.provider_comment_id, providerPostId: row.provider_post_id,
    parentProviderCommentId: row.parent_provider_comment_id, authorProviderId: row.author_provider_id,
    authorName: row.author_name, body: row.body, permalink: row.permalink,
    occurredAt: row.provider_created_at?.toISOString?.() ?? (row.provider_created_at ?? null),
    updatedAt: row.updated_at?.toISOString?.() ?? String(row.updated_at), state: row.state,
    lastErrorCode: row.last_error_code };
}

/**
 * Public comments are additive records beside private conversations. They never create a
 * customer conversation, task or agent execution. Draft mode requires a human send; shadow
 * mode records the reply the agent would send; auto mode sends only policy-approved comments.
 */
export class ChannelComments {
  constructor(readonly pool: Pool, private readonly channels: ChannelStore,
    private readonly send: CommentReplySender, private readonly draft?: CommentDrafter) {}

  /** Native webhook path: one active asset route chooses the bound agent. */
  async ingest(provider: "facebook" | "instagram", events: readonly ChannelCommentEvent[],
    verifiedMode?: string, verifiedProfileDigest?: string): Promise<number> {
    if (events.length > 200) throw new PlatformError("CHANNEL_WEBHOOK_LIMIT", 413, "Too many channel events");
    return transaction(this.pool, async db => {
      let inserted = 0;
      for (const event of events) {
        const rows = (await db.query(`SELECT c.*,d.id AS deployment_id,d.agent_id AS bound_agent_id
          FROM agents_platform.channel_connections c
          JOIN agents_platform.channel_deployments d ON d.organization_id=c.organization_id AND d.connection_id=c.id
          WHERE c.kind=$1 AND c.asset_id=$2 AND c.state='active' AND d.state='active'
            AND ($3::text IS NULL OR c.mode=$3) AND ($4::text IS NULL OR c.metadata->>'setupProfileDigest'=$4)
          FOR SHARE OF c,d`, [provider, event.assetId, verifiedMode ?? null, verifiedProfileDigest ?? null])).rows;
        if (rows.length !== 1) throw new PlatformError("CHANNEL_DESTINATION_UNAVAILABLE", 409, "Channel destination is unavailable");
        inserted += await this.upsert(db, rows[0], event);
      }
      return inserted;
    });
  }

  /** Growth-managed path: the grant was checked before this call; the local route must still agree. */
  async ingestGranted(input: { workspaceId: string; agentId: string; connectionId: string; provider: "facebook" | "instagram"; events: readonly ChannelCommentEvent[] }): Promise<number> {
    if (input.events.length > 200) throw new PlatformError("CHANNEL_WEBHOOK_LIMIT", 413, "Too many channel events");
    return transaction(this.pool, async db => {
      const row = (await db.query(`SELECT c.*,d.id AS deployment_id,d.agent_id AS bound_agent_id
        FROM agents_platform.channel_connections c
        JOIN agents_platform.channel_deployments d ON d.organization_id=c.organization_id AND d.connection_id=c.id
        WHERE c.organization_id=$1 AND c.id=$2 AND c.kind=$3 AND c.state='active' AND d.state='active' AND d.agent_id=$4
        FOR SHARE OF c,d`, [input.workspaceId, input.connectionId, input.provider, input.agentId])).rows;
      if (!row[0]) throw new PlatformError("CHANNEL_DESTINATION_UNAVAILABLE", 409, "Channel destination is unavailable");
      let inserted = 0;
      for (const event of input.events) {
        if (event.assetId !== row[0].asset_id) throw new PlatformError("CHANNEL_DESTINATION_UNAVAILABLE", 409, "Channel destination is unavailable");
        inserted += await this.upsert(db, row[0], event);
      }
      return inserted;
    });
  }

  private async upsert(db: PoolClient, route: Row, event: ChannelCommentEvent): Promise<number> {
    const existing = (await db.query(`SELECT id FROM agents_platform.channel_comments
      WHERE organization_id=$1 AND connection_id=$2 AND provider_comment_id=$3 FOR UPDATE`,
    [route.organization_id, route.id, event.providerCommentId])).rowCount;
    const state = event.change === "deleted" ? "deleted" : "received";
    const result = await db.query(`INSERT INTO agents_platform.channel_comments(
        id,organization_id,connection_id,deployment_id,agent_id,provider,provider_comment_id,provider_post_id,
        parent_provider_comment_id,author_provider_id,author_name,body,permalink,provider_created_at,provider_updated_at,provider_change,state)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      ON CONFLICT(organization_id,connection_id,provider_comment_id) DO UPDATE SET
        deployment_id=excluded.deployment_id,agent_id=excluded.agent_id,
        provider_post_id=excluded.provider_post_id,parent_provider_comment_id=excluded.parent_provider_comment_id,
        author_provider_id=excluded.author_provider_id,author_name=excluded.author_name,
        body=CASE WHEN excluded.provider_change='deleted' THEN channel_comments.body ELSE excluded.body END,
        permalink=coalesce(excluded.permalink,channel_comments.permalink),
        provider_updated_at=excluded.provider_updated_at,
        provider_change=excluded.provider_change,
        state=CASE WHEN excluded.provider_change='deleted' AND channel_comments.state<>'replied' THEN 'deleted'
          ELSE channel_comments.state END,
        updated_at=now()
      RETURNING id`,
    [randomUUID(), route.organization_id, route.id, route.deployment_id, route.bound_agent_id, event.provider,
      event.providerCommentId, event.providerPostId, event.parentProviderCommentId ?? null,
      event.authorProviderId, event.authorName ?? null, event.body, event.permalink ?? null,
      event.occurredAt, event.occurredAt, event.change, state]);
    if (!existing && result.rowCount) {
      receivedCounter.add(1, { provider: event.provider, change: event.change });
      if (event.change === "created") await db.query(`INSERT INTO agents_platform.channel_comment_jobs(id,organization_id,comment_id,agent_id)
        VALUES($1,$2,$3,$4) ON CONFLICT(comment_id,kind) DO NOTHING`,
      [randomUUID(), route.organization_id, result.rows[0].id, route.bound_agent_id]);
    }
    return existing || !result.rowCount ? 0 : 1;
  }

  async list(scope: ActionScope, agentId: string, raw: unknown): Promise<{ comments: CommentSummary[]; nextCursor: string | null }> {
    z.uuid().parse(agentId);
    const input = z.strictObject({ provider: z.enum(["facebook", "instagram"]).optional(),
      state: z.enum(["received", "drafting", "awaiting_review", "replied", "failed", "unknown", "hidden", "deleted"]).optional(),
      postId: z.string().min(1).max(512).optional(), cursor: z.uuid().optional(),
      limit: z.number().int().min(1).max(100).default(30) }).parse(raw);
    return transaction(this.pool, async db => {
      await requireActionMember(db, scope);
      const rows = (await db.query(`SELECT c.*,ch.name AS connection_name,
          (SELECT row_to_json(r) FROM agents_platform.channel_comment_replies r WHERE r.comment_id=c.id AND r.state='draft' ORDER BY r.created_at DESC LIMIT 1) AS draft,
          (SELECT row_to_json(r) FROM agents_platform.channel_comment_replies r WHERE r.comment_id=c.id AND r.state IN ('sent','failed','unknown') ORDER BY r.created_at DESC LIMIT 1) AS last_reply
        FROM agents_platform.channel_comments c
        JOIN agents_platform.channel_connections ch ON ch.organization_id=c.organization_id AND ch.id=c.connection_id
        WHERE c.organization_id=$1 AND c.agent_id=$2
          AND ($3::text IS NULL OR c.provider=$3) AND ($4::text IS NULL OR c.state=$4)
          AND ($5::text IS NULL OR c.provider_post_id=$5) AND ($6::uuid IS NULL OR c.id<$6)
        ORDER BY c.created_at DESC,c.id DESC LIMIT $7`,
      [scope.organizationId, agentId, input.provider ?? null, input.state ?? null, input.postId ?? null, input.cursor ?? null, input.limit + 1])).rows;
      const page = rows.slice(0, input.limit);
      return { comments: page.map(row => ({ ...commentBase(row), draft: row.draft ? replyDto(row.draft) : null,
        lastReply: row.last_reply ? replyDto(row.last_reply) : null })), nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
    });
  }

  async get(scope: ActionScope, agentId: string, commentId: string): Promise<CommentDto> {
    z.uuid().parse(commentId);
    return transaction(this.pool, async db => {
      await requireActionMember(db, scope);
      return this.read(db, scope, agentId, commentId);
    });
  }

  private async read(db: PoolClient, scope: ActionScope, agentId: string, commentId: string, write = false): Promise<CommentDto> {
    await db.query(`UPDATE agents_platform.channel_comment_replies SET state='unknown',error_code='reply_acknowledgement_lost'
      WHERE comment_id=$1 AND state='sending' AND created_at<now()-interval '5 minutes'`, [commentId]);
    await db.query(`UPDATE agents_platform.channel_comments SET state='unknown',last_error_code='reply_acknowledgement_lost',updated_at=now()
      WHERE id=$1 AND state NOT IN ('replied','deleted') AND EXISTS(SELECT 1 FROM agents_platform.channel_comment_replies r
        WHERE r.comment_id=$1 AND r.state='unknown' AND r.error_code='reply_acknowledgement_lost')`, [commentId]);
    const row = (await db.query(`SELECT c.*,ch.name AS connection_name FROM agents_platform.channel_comments c
      JOIN agents_platform.channel_connections ch ON ch.organization_id=c.organization_id AND ch.id=c.connection_id
      WHERE c.organization_id=$1 AND c.agent_id=$2 AND c.id=$3 ${write ? "FOR UPDATE OF c" : "FOR SHARE OF c"}`,
    [scope.organizationId, agentId, commentId])).rows[0];
    if (!row) throw new PlatformError("COMMENT_NOT_FOUND", 404, "Comment not found");
    const replies = (await db.query("SELECT * FROM agents_platform.channel_comment_replies WHERE comment_id=$1 ORDER BY created_at,id", [commentId])).rows;
    return { ...commentBase(row), replies: replies.map(replyDto) };
  }

  async draftReply(scope: ActionScope, agentId: string, commentId: string): Promise<CommentReplyDto> {
    if (!this.draft) throw new PlatformError("COMMENT_DRAFT_UNAVAILABLE", 503, "Comment drafting is unavailable");
    const prepared = await transaction(this.pool, async db => {
      await requirePermission(db, scope, "comments.reply");
      const current = await this.read(db, scope, agentId, commentId);
      if (current.state === "deleted") throw new PlatformError("COMMENT_DELETED", 409, "This comment was deleted");
      const connection = (await db.query("SELECT * FROM agents_platform.channel_connections WHERE organization_id=$1 AND id=$2 AND state='active' FOR SHARE",
        [scope.organizationId, current.connectionId])).rows[0];
      if (!connection) throw new PlatformError("CHANNEL_DESTINATION_UNAVAILABLE", 409, "Channel destination is unavailable");
      return { current, connection };
    });
    const body = (await this.draft({ scope, agentId, connection: prepared.connection, comment: prepared.current })).trim().slice(0, 8000);
    if (!body) throw new PlatformError("COMMENT_DRAFT_EMPTY", 422, "The agent did not return a draft");
    return transaction(this.pool, async db => {
      await requirePermission(db, scope, "comments.reply");
      const current = await this.read(db, scope, agentId, commentId, true);
      if (current.state === "deleted") throw new PlatformError("COMMENT_DELETED", 409, "This comment was deleted");
      await db.query("UPDATE agents_platform.channel_comments SET state='awaiting_review',updated_at=now() WHERE id=$1 AND state IN ('received','drafting','failed','unknown','awaiting_review')", [commentId]);
      const draft = (await db.query(`INSERT INTO agents_platform.channel_comment_replies(
          id,organization_id,comment_id,agent_id,body,state,request_key,created_by,origin)
        VALUES($1,$2,$3,$4,$5,'draft',$6,$7,'agent')
        ON CONFLICT(comment_id) WHERE state='draft' DO UPDATE SET body=excluded.body,created_by=excluded.created_by,created_at=now()
        RETURNING *`,
      [randomUUID(), scope.organizationId, commentId, agentId, body, `draft:${randomUUID()}`, scope.accountId])).rows[0]!;
      draftedCounter.add(1, { provider: current.provider });
      return replyDto(draft);
    });
  }

  async reply(scope: ActionScope, agentId: string, commentId: string, raw: unknown): Promise<CommentReplyDto> {
    const input = z.strictObject({ body: z.string().trim().min(1).max(8000), requestKey: z.string().trim().min(1).max(128),
      expectedRevision: z.number().int().nonnegative().optional() }).parse(raw);
    const prepared = await transaction(this.pool, async db => {
      await requirePermission(db, scope, "comments.reply");
      const current = await this.read(db, scope, agentId, commentId);
      if (current.state === "deleted") throw new PlatformError("COMMENT_DELETED", 409, "This comment was deleted");
      const existing = (await db.query("SELECT * FROM agents_platform.channel_comment_replies WHERE organization_id=$1 AND comment_id=$2 AND request_key=$3 FOR UPDATE",
        [scope.organizationId, commentId, input.requestKey])).rows[0];
      if (existing) return { kind: "existing" as const, reply: replyDto(existing) };
      const prior = (await db.query(`SELECT state FROM agents_platform.channel_comment_replies
        WHERE comment_id=$1 AND state IN ('sending','unknown','sent') ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [commentId])).rows[0];
      if (prior?.state === "sent" || current.state === "replied") throw new PlatformError("COMMENT_ALREADY_REPLIED", 409, "This comment already has a sent reply");
      if (prior) throw new PlatformError("COMMENT_REPLY_PENDING", 409, "A previous reply is still pending or its outcome is unknown");
      const connection = (await db.query(`SELECT c.*,d.id AS deployment_id FROM agents_platform.channel_connections c
        JOIN agents_platform.channel_deployments d ON d.organization_id=c.organization_id AND d.connection_id=c.id AND d.agent_id=$3 AND d.state='active'
        WHERE c.organization_id=$1 AND c.id=$2 AND c.state='active' FOR SHARE OF c,d`,
      [scope.organizationId, current.connectionId, agentId])).rows[0];
      if (!connection) throw new PlatformError("CHANNEL_DESTINATION_UNAVAILABLE", 409, "Channel destination is unavailable");
      const reply = (await db.query(`INSERT INTO agents_platform.channel_comment_replies(
          id,organization_id,comment_id,agent_id,agent_version_id,body,state,request_key,created_by,reviewed_by,reviewed_at)
        VALUES($1,$2,$3,$4,NULL,$5,'sending',$6,$7,$7,now()) RETURNING *`,
      [randomUUID(), scope.organizationId, commentId, agentId, input.body, input.requestKey, scope.accountId])).rows[0]!;
      return { kind: "new" as const, current, connection, reply };
    });
    if (prepared.kind === "existing") return prepared.reply;
    const { current, connection, reply } = prepared;
    let result: ChannelSendResult;
    try {
      result = await this.send({ connection, comment: { ...current, body: input.body } as Row, body: input.body, replyId: reply.id });
    } catch (error) {
      const code = error instanceof ChannelAdapterError || error instanceof PlatformError ? error.code : "COMMENT_REPLY_UNAVAILABLE";
      const state = error instanceof ChannelAdapterError && error.outcome === "rejected" ? "failed" : "unknown";
      failedCounter.add(1, { provider: current.provider, code, outcome: state });
      await transaction(this.pool, async db => {
        await db.query("UPDATE agents_platform.channel_comment_replies SET state=$2,error_code=$3 WHERE id=$1 AND state='sending'", [reply.id, state, code]);
        await db.query("UPDATE agents_platform.channel_comments SET state=$2,last_error_code=$3,updated_at=now() WHERE id=$1", [commentId, state, code]);
      });
      throw error;
    }
    return transaction(this.pool, async db => {
      if (result.status === "accepted") {
        await db.query("UPDATE agents_platform.channel_comment_replies SET state='sent',provider_reply_id=$2,sent_at=now() WHERE id=$1 AND state='sending'", [reply.id, result.providerMessageId]);
        await db.query("UPDATE agents_platform.channel_comments SET state='replied',last_error_code=NULL,updated_at=now() WHERE id=$1", [commentId]);
        await db.query("DELETE FROM agents_platform.channel_comment_replies WHERE comment_id=$1 AND state='draft'", [commentId]);
        repliedCounter.add(1, { provider: current.provider });
      } else {
        failedCounter.add(1, { provider: current.provider, code: "provider_acknowledgement_unknown", outcome: "unknown" });
        await db.query("UPDATE agents_platform.channel_comment_replies SET state='unknown',error_code='provider_acknowledgement_unknown' WHERE id=$1 AND state='sending'", [reply.id]);
        await db.query("UPDATE agents_platform.channel_comments SET state='unknown',last_error_code='provider_acknowledgement_unknown',updated_at=now() WHERE id=$1", [commentId]);
      }
      return replyDto((await db.query("SELECT * FROM agents_platform.channel_comment_replies WHERE id=$1", [reply.id])).rows[0]!);
    });
  }
  async getPolicy(scope: ActionScope, agentId: string): Promise<CommentPolicy> {
    z.uuid().parse(agentId);
    return transaction(this.pool, async db => {
      await requireActionMember(db, scope);
      return this.readPolicy(db, scope.organizationId, agentId);
    });
  }

  async updatePolicy(scope: ActionScope, agentId: string, raw: unknown): Promise<CommentPolicy> {
    z.uuid().parse(agentId);
    const input = commentPolicyInputSchema.parse(raw);
    return transaction(this.pool, async db => {
      await requirePermission(db, scope, "comments.auto_reply");
      const existing = (await db.query(`SELECT * FROM agents_platform.channel_comment_policies
        WHERE organization_id=$1 AND agent_id=$2 FOR UPDATE`, [scope.organizationId, agentId])).rows[0];
      if (input.expectedRevision !== undefined && (existing?.revision ?? 0) !== input.expectedRevision)
        throw new PlatformError("COMMENT_POLICY_CHANGED", 409, "The comment policy changed; refresh and try again");
      const revision = (existing?.revision ?? 0) + 1;
      await db.query(`INSERT INTO agents_platform.channel_comment_policies(
          organization_id,agent_id,mode,allowed_intents,blocked_topics,max_auto_replies_per_hour,revision,updated_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(organization_id,agent_id) DO UPDATE SET mode=excluded.mode,allowed_intents=excluded.allowed_intents,
          blocked_topics=excluded.blocked_topics,max_auto_replies_per_hour=excluded.max_auto_replies_per_hour,
          revision=excluded.revision,updated_by=excluded.updated_by,updated_at=now()`,
      [scope.organizationId, agentId, input.mode, input.allowedIntents, input.blockedTopics,
        input.maxAutoRepliesPerHour, revision, scope.accountId]);
      return this.readPolicy(db, scope.organizationId, agentId);
    });
  }

  private async readPolicy(db: PoolClient, organizationId: string, agentId: string): Promise<CommentPolicy> {
    const row = (await db.query(`SELECT * FROM agents_platform.channel_comment_policies
      WHERE organization_id=$1 AND agent_id=$2`, [organizationId, agentId])).rows[0];
    if (!row) return defaultCommentPolicy(organizationId, agentId, "");
    return { organizationId, agentId, mode: row.mode, allowedIntents: row.allowed_intents,
      blockedTopics: row.blocked_topics, maxAutoRepliesPerHour: row.max_auto_replies_per_hour,
      revision: row.revision, updatedBy: row.updated_by,
      updatedAt: row.updated_at?.toISOString?.() ?? String(row.updated_at) };
  }

  /** Worker maintenance. Claimed jobs run outside the claim transaction so model and provider latency do not hold locks. */
  async drainAutoReplies(limit = 4): Promise<void> {
    for (let index = 0; index < Math.min(limit, 16); index++) {
      const job = await this.claimCommentJob();
      if (!job) break;
      try { await this.processCommentJob(job); }
      catch (error) { await this.failCommentJob(job, error); }
    }
  }

  private async claimCommentJob(): Promise<Row | null> {
    return transaction(this.pool, async db => {
      return (await db.query(`WITH candidate AS (
          SELECT id FROM agents_platform.channel_comment_jobs
          WHERE (state='pending' AND available_at<=now()) OR (state='processing' AND lease_until<now())
          ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE agents_platform.channel_comment_jobs job
        SET state='processing',attempts=attempts+1,claim_id=$1,lease_until=now()+interval '2 minutes'
        FROM candidate WHERE job.id=candidate.id RETURNING job.*`, [randomUUID()])).rows[0] ?? null;
    });
  }

  private async completeCommentJob(job: Row, reason: string): Promise<void> {
    await this.pool.query(`UPDATE agents_platform.channel_comment_jobs
      SET state='completed',reason=$3,completed_at=now(),lease_until=NULL,claim_id=NULL
      WHERE id=$1 AND claim_id=$2 AND state='processing'`, [job.id, job.claim_id, reason]);
  }

  private async failCommentJob(job: Row, error: unknown): Promise<void> {
    const code = error instanceof PlatformError ? error.code : "COMMENT_AUTO_REPLY_UNAVAILABLE";
    const attempts = Number(job.attempts ?? 1);
    await this.pool.query(`UPDATE agents_platform.channel_comment_jobs
      SET state=$3,reason=$4,available_at=now()+($5*interval '1 second'),lease_until=NULL,claim_id=NULL
      WHERE id=$1 AND claim_id=$2 AND state='processing'`,
    [job.id, job.claim_id, attempts >= 5 ? "quarantined" : "pending", code, Math.min(300, 2 ** attempts)]);
  }

  private async processCommentJob(job: Row): Promise<void> {
    const row = (await this.pool.query(`SELECT c.*,ch.mode AS connection_mode,ch.state AS connection_state,
        ch.asset_id,ch.name AS connection_name,d.state AS deployment_state,d.agent_id AS bound_agent_id
      FROM agents_platform.channel_comments c
      JOIN agents_platform.channel_connections ch ON ch.organization_id=c.organization_id AND ch.id=c.connection_id
      JOIN agents_platform.channel_deployments d ON d.organization_id=c.organization_id AND d.id=c.deployment_id
      WHERE c.organization_id=$1 AND c.id=$2`, [job.organization_id, job.comment_id])).rows[0];
    if (!row || ["deleted", "hidden", "replied"].includes(row.state) || row.bound_agent_id !== job.agent_id) {
      await this.completeCommentJob(job, "not_actionable"); return;
    }
    if (row.connection_state !== "active" || row.deployment_state !== "active" || row.connection_mode !== "growth_managed" && !row.asset_id) {
      await this.completeCommentJob(job, "channel_unavailable"); return;
    }
    const policy = await transaction(this.pool, async db => this.readPolicy(db, job.organization_id, job.agent_id));
    if (policy.mode === "draft") { await this.completeCommentJob(job, "draft_mode"); return; }
    const autoReplies = Number((await this.pool.query(`SELECT count(*)::int count FROM agents_platform.channel_comment_replies
      WHERE organization_id=$1 AND agent_id=$2 AND origin='auto' AND created_at>now()-interval '1 hour'`,
    [job.organization_id, job.agent_id])).rows[0]?.count ?? 0);
    let decision = classifyComment({ body: row.body, parentProviderCommentId: row.parent_provider_comment_id }, policy);
    if (decision.decision === "auto" && autoReplies >= policy.maxAutoRepliesPerHour)
      decision = { decision: "review", intent: decision.intent, reason: "rate_limited" };
    const comment = { ...commentBase(row), replies: [] } as CommentDto;
    if (decision.decision === "auto") {
      await this.autoReply(job, row, comment, decision);
      return;
    }
    if (!this.draft) throw new PlatformError("COMMENT_DRAFT_UNAVAILABLE", 503, "Comment drafting is unavailable");
    const accountId = await this.policyAccountId(job.organization_id, policy.updatedBy);
    if (!accountId) throw new PlatformError("COMMENT_POLICY_ACCOUNT_UNAVAILABLE", 503, "The agent owner is unavailable");
    const body = (await this.draft({ scope: { organizationId: job.organization_id, accountId }, agentId: job.agent_id,
      connection: row, comment })).trim().slice(0, 8000);
    if (!body) throw new PlatformError("COMMENT_DRAFT_EMPTY", 422, "The agent did not return a draft");
    await this.storeAutoDraft(job, body, decision.decision === "shadow" ? "shadow" : "agent");
    draftedCounter.add(1, { provider: row.provider, origin: decision.decision });
    await this.completeCommentJob(job, decision.decision === "shadow" ? "shadow_drafted" : "review_drafted");
  }

  private async storeAutoDraft(job: Row, body: string, origin: "agent" | "shadow"): Promise<void> {
    await transaction(this.pool, async db => {
      await db.query(`UPDATE agents_platform.channel_comments SET state='awaiting_review',updated_at=now()
        WHERE id=$1 AND state IN ('received','drafting','failed','unknown','awaiting_review')`, [job.comment_id]);
      await db.query(`INSERT INTO agents_platform.channel_comment_replies(
          id,organization_id,comment_id,agent_id,body,state,request_key,created_by,origin)
        VALUES($1,$2,$3,$4,$5,'draft',$6,NULL,$7)
        ON CONFLICT(comment_id) WHERE state='draft' DO UPDATE SET body=excluded.body,origin=excluded.origin,
          created_by=NULL,created_at=now()`,
      [randomUUID(), job.organization_id, job.comment_id, job.agent_id, body, `draft:${randomUUID()}`, origin]);
    });
  }

  private async policyAccountId(organizationId: string, fallback: string): Promise<string> {
    const row = (await this.pool.query(`SELECT account_id FROM agents_platform.memberships
      WHERE organization_id=$1 AND role='owner' AND revoked_at IS NULL ORDER BY created_at,account_id LIMIT 1`,
    [organizationId])).rows[0];
    return row?.account_id ?? fallback;
  }

  private async autoReply(job: Row, row: Row, comment: CommentDto, decision: CommentDecision): Promise<void> {
    const requestKey = `auto:${job.id}`;
    const existing = (await this.pool.query(`SELECT * FROM agents_platform.channel_comment_replies
      WHERE organization_id=$1 AND comment_id=$2 AND request_key=$3`, [job.organization_id, job.comment_id, requestKey])).rows[0];
    if (existing) {
      if (existing.state === "sending") {
        await transaction(this.pool, async db => {
          await db.query("UPDATE agents_platform.channel_comment_replies SET state='unknown',error_code='reply_acknowledgement_lost' WHERE id=$1 AND state='sending'", [existing.id]);
          await db.query("UPDATE agents_platform.channel_comments SET state='unknown',last_error_code='reply_acknowledgement_lost',updated_at=now() WHERE id=$1", [job.comment_id]);
        });
      }
      await this.completeCommentJob(job, existing.state === "sent" ? "auto_sent" : existing.state === "failed" ? "auto_failed" : "auto_unknown");
      return;
    }
    if (!this.draft) throw new PlatformError("COMMENT_DRAFT_UNAVAILABLE", 503, "Comment drafting is unavailable");
    const accountId = await this.policyAccountId(job.organization_id, "");
    const body = (await this.draft({ scope: { organizationId: job.organization_id, accountId }, agentId: job.agent_id,
      connection: row, comment })).trim().slice(0, 8000);
    if (!body) { await this.completeCommentJob(job, "auto_draft_empty"); return; }
    const reply = (await this.pool.query(`INSERT INTO agents_platform.channel_comment_replies(
        id,organization_id,comment_id,agent_id,body,state,request_key,created_by,origin)
      VALUES($1,$2,$3,$4,$5,'sending',$6,NULL,'auto') RETURNING *`,
    [randomUUID(), job.organization_id, job.comment_id, job.agent_id, body, requestKey])).rows[0]!;
    let result: ChannelSendResult;
    try {
      result = await this.send({ connection: row, comment: { ...comment, body }, body, replyId: reply.id });
    } catch (error) {
      const code = error instanceof ChannelAdapterError || error instanceof PlatformError ? error.code : "COMMENT_REPLY_UNAVAILABLE";
      const state = error instanceof ChannelAdapterError && error.outcome === "rejected" ? "failed" : "unknown";
      failedCounter.add(1, { provider: row.provider, code, outcome: state });
      await transaction(this.pool, async db => {
        await db.query("UPDATE agents_platform.channel_comment_replies SET state=$2,error_code=$3 WHERE id=$1 AND state='sending'", [reply.id, state, code]);
        await db.query("UPDATE agents_platform.channel_comments SET state=$2,last_error_code=$3,updated_at=now() WHERE id=$1", [job.comment_id, state, code]);
      });
      await this.completeCommentJob(job, state === "failed" ? "auto_failed" : "auto_unknown");
      return;
    }
    await transaction(this.pool, async db => {
      if (result.status === "accepted") {
        await db.query("UPDATE agents_platform.channel_comment_replies SET state='sent',provider_reply_id=$2,sent_at=now() WHERE id=$1 AND state='sending'", [reply.id, result.providerMessageId]);
        await db.query("UPDATE agents_platform.channel_comments SET state='replied',last_error_code=NULL,updated_at=now() WHERE id=$1", [job.comment_id]);
        await db.query("DELETE FROM agents_platform.channel_comment_replies WHERE comment_id=$1 AND state='draft'", [job.comment_id]);
        repliedCounter.add(1, { provider: row.provider, origin: "auto" });
      } else {
        await db.query("UPDATE agents_platform.channel_comment_replies SET state='unknown',error_code='provider_acknowledgement_unknown' WHERE id=$1 AND state='sending'", [reply.id]);
        await db.query("UPDATE agents_platform.channel_comments SET state='unknown',last_error_code='provider_acknowledgement_unknown',updated_at=now() WHERE id=$1", [job.comment_id]);
      }
    });
    await this.completeCommentJob(job, result.status === "accepted" ? "auto_sent" : "auto_unknown");
  }

}
