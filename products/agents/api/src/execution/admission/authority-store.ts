import { createHash } from "node:crypto";
import type { Pool,PoolClient } from "pg";
import {
canonicalJson,
executionGrantSchema,
PlatformError,
type AdmissionAuthority,
type ExecutionGrant
} from "../../contracts/contracts";

import { transaction } from "../../infrastructure/database";
import { assertAutomationAdmission, resolveAutomationOwner } from "../lifecycle/automation-authority";
import { assertScheduleAdmission, resolveScheduleOwner } from "../lifecycle/schedule-authority";
import { assertChannelCustomerAuthority } from "./channel-authority";
import { assertProductAuthority } from "./product-authority";
import { assertApplicationAuthority, assertApplicationHistoryAccess } from "./application-authority";

import type { Account,TaskRecord,VersionRecord,WebsiteDeployment } from "../../contracts/records";

type Db=Pool|PoolClient;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function denied(): never { throw new PlatformError("ACCESS_DENIED", 403, "Access denied"); }
function absent(): never { throw new PlatformError("NOT_FOUND", 404, "Record not found"); }
function text(value: string, max: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > max) throw new PlatformError("INVALID_INPUT", 400, "Invalid input");
  return normalized;
}
function tokenHash(token: string): string | null { return /^[A-Za-z0-9_-]{43}$/.test(token) ? hash(token) : null; }
function grantFromRow(row: Record<string, unknown>): ExecutionGrant {
  return executionGrantSchema.parse({ id: row.id, product: row.product, organizationId: row.organization_id,
    resourceId: row.resource_id, callerClientId: row.caller_client_id, principal: row.principal, versionId: row.version_id,
    operations: row.operations, sourceRevisionIds: row.source_revision_ids, connectedToolBindingIds: row.connected_tool_binding_ids, maxInputBytes: row.max_input_bytes,
    maxOutputTokens: row.max_output_tokens, maxContextTokens: row.max_context_tokens, rootTokenLimit: row.root_token_limit, expiresAt: (row.expires_at as Date).toISOString(),
    revokedAt: row.revoked_at ? (row.revoked_at as Date).toISOString() : null });
}


export class AuthorityStore {
  constructor(readonly pool:Pool) {}
  protected transaction<T>(work: (db:PoolClient)=>Promise<T>):Promise<T> { return transaction(this.pool,work); }
  protected async membership(db: Db, accountId: string, org: string): Promise<void> {
    const row = await db.query(`SELECT account_id FROM agents_platform.memberships
      WHERE account_id=$1 AND organization_id=$2 AND revoked_at IS NULL FOR SHARE`, [accountId, org]);
    if (!row.rows[0]) denied();
  }
  protected async version(db: Db, organizationId: string, versionId: string): Promise<VersionRecord> {
    return (await db.query<VersionRecord>("SELECT v.* FROM agents_platform.agent_versions v JOIN agents_platform.agents a ON a.id=v.agent_id AND a.organization_id=v.organization_id WHERE v.organization_id=$1 AND v.id=$2 AND a.deleted_at IS NULL FOR SHARE OF v,a", [organizationId, versionId])).rows[0] ?? absent();
  }
  protected async insertGrant(db: Db, grant: ExecutionGrant): Promise<ExecutionGrant> {
    await db.query(`INSERT INTO agents_platform.execution_grants(id,product,organization_id,resource_id,caller_client_id,principal,
      version_id,operations,max_input_bytes,max_output_tokens,expires_at,revoked_at,max_context_tokens,root_token_limit,source_revision_ids,connected_tool_binding_ids,application_credential_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`, [grant.id, grant.product, grant.organizationId, grant.resourceId,
      grant.callerClientId, grant.principal, grant.versionId, JSON.stringify(grant.operations),
      grant.maxInputBytes, grant.maxOutputTokens, grant.expiresAt, grant.revokedAt, grant.maxContextTokens, grant.rootTokenLimit, grant.sourceRevisionIds, grant.connectedToolBindingIds, grant.applicationCredentialId]);
    return grant;
  }
  async getTask(authority: AdmissionAuthority, taskId: string): Promise<TaskRecord> {
    return this.transaction(async (db) => {
      const task = (await db.query<TaskRecord>("SELECT * FROM agents_platform.tasks WHERE id=$1 AND organization_id=$2", [taskId, authority.organizationId])).rows[0] ?? absent();
      if (task.product !== authority.product || task.resource_id !== authority.resourceId || task.caller_client_id !== authority.callerClientId || canonicalJson(task.principal) !== canonicalJson(authority.principal)) denied();
      if(authority.principal.kind==="automation")await resolveAutomationOwner(db,authority.organizationId,authority.principal);
      else if(authority.principal.kind==="schedule")await resolveScheduleOwner(db,authority.organizationId,authority.principal);
      else await this.assertPrincipal(db, authority, await this.version(db, authority.organizationId, task.version_id));
      return task;
    });
  }
  protected async assertPrincipal(db: Db, authority: AdmissionAuthority, version: VersionRecord, options: { currentDeployment?: boolean; applicationCredentialId?: string | null } = {}): Promise<void> {
    if (authority.product !== "agents") return assertProductAuthority(db,authority,version.id);
    if (authority.principal.kind === "human") {
      if (authority.callerClientId !== "agents-execution" || authority.resourceId !== version.agent_id) denied();
      const account = (await db.query<Account>("SELECT * FROM agents_platform.accounts WHERE issuer=$1 AND subject=$2", [authority.principal.issuer, authority.principal.subject])).rows[0];
      if (!account) denied();
      await this.membership(db, account.id, authority.organizationId);
    } else if (authority.principal.kind === "application") {
      if (options.applicationCredentialId !== undefined) await assertApplicationAuthority(db, authority, version.agent_id, options.applicationCredentialId);
      else await assertApplicationHistoryAccess(db, authority, version.agent_id);
    } else if (authority.principal.kind === "visitor") {
      if (authority.callerClientId !== "agents-website" || authority.resourceId !== authority.principal.deploymentId) denied();
      const deployment = (await db.query<WebsiteDeployment>("SELECT * FROM agents_platform.website_deployments WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL AND paused=false FOR SHARE", [authority.organizationId, authority.principal.deploymentId])).rows[0];
      if (!deployment || deployment.agent_id !== version.agent_id || options.currentDeployment && deployment.version_id !== version.id) denied();
    } else if (authority.principal.kind === "channel_customer") {
      if (authority.callerClientId !== "agents-channel" || authority.resourceId !== authority.principal.deploymentId) denied();
      await assertChannelCustomerAuthority(db, { organizationId: authority.organizationId, principal: authority.principal,
        agentId: version.agent_id, versionId: version.id, currentDeployment: options.currentDeployment });
    } else if(authority.principal.kind==="automation") await assertAutomationAdmission(db,authority,version);
    else if(authority.principal.kind==="schedule") await assertScheduleAdmission(db,authority,version);
    else denied();
  }
}
