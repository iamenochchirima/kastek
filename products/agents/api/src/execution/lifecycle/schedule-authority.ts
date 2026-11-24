import type { Pool, PoolClient } from "pg";
import type { AdmissionAuthority } from "../../contracts/contracts";
import { PlatformError } from "../../contracts/contracts";
import type { Execution } from "../../contracts/execution";
import type { VersionRecord } from "../../contracts/records";

type Db = Pool | PoolClient;
function denied(): never {
  throw new PlatformError("SCHEDULE_AUTHORITY_DENIED", 403, "Schedule access is unavailable");
}

export async function resolveScheduleOwner(db: Db, organizationId: string, principal: AdmissionAuthority["principal"]): Promise<string> {
  if (principal.kind !== "schedule") return denied();
  const row = (await db.query(`SELECT s.owner_kind,s.owner_account_id,r.configuration
    FROM agents_platform.schedules s
    JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
    WHERE s.id=$1 AND s.organization_id=$2 FOR SHARE OF s`, [principal.id, organizationId])).rows[0];
  if (!row) return denied();
  if (row.owner_kind === "member") {
    if (row.owner_account_id !== principal.ownerAccountId) return denied();
    if (!(await db.query(`SELECT 1 FROM agents_platform.memberships
      WHERE organization_id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE`, [organizationId, principal.ownerAccountId])).rowCount) return denied();
  } else {
    if (row.configuration?.authority?.creatorAccountId !== principal.ownerAccountId) return denied();
    if (!(await db.query(`SELECT 1 FROM agents_platform.memberships
      WHERE organization_id=$1 AND account_id=$2 AND revoked_at IS NULL AND role='owner' FOR SHARE`, [organizationId, principal.ownerAccountId])).rowCount) return denied();
  }
  return principal.ownerAccountId;
}

export async function resolveScheduleReviewer(db: Db, organizationId: string, rootTaskId: string): Promise<string> {
  const row = (await db.query(`SELECT r.configuration->>'reviewerAccountId' AS reviewer
    FROM agents_platform.schedule_occurrences o
    JOIN agents_platform.schedules a ON a.id=o.schedule_id
    JOIN agents_platform.schedule_revisions r ON r.schedule_id=o.schedule_id AND r.revision=o.revision
    WHERE o.task_id=$1 AND a.organization_id=$2`, [rootTaskId, organizationId])).rows[0];
  if (!row?.reviewer) return denied();
  return row.reviewer;
}

export async function assertScheduleAdmission(db: Db, authority: AdmissionAuthority, version: VersionRecord): Promise<void> {
  const principal = authority.principal;
  if (principal.kind !== "schedule" || authority.product !== "agents" || authority.callerClientId !== "agents-schedule" ||
      authority.resourceId !== principal.id) return denied();
  await resolveScheduleOwner(db, authority.organizationId, principal);
  const row = (await db.query(`SELECT s.state,r.version_id,r.configuration
    FROM agents_platform.schedules s
    JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.revision
    WHERE s.id=$1 AND s.organization_id=$2 FOR SHARE OF s`, [principal.id, authority.organizationId])).rows[0];
  if (!row || row.state !== "active" || row.version_id !== version.id ||
      Date.parse(row.configuration.expiresAt) <= Date.now() || version.configuration.memory.enabled) return denied();
}

export async function assertScheduleAuthority(db: Db, execution: Execution): Promise<void> {
  const { task } = execution, principal = task.principal;
  if (principal.kind !== "schedule") return denied();
  await resolveScheduleOwner(db, task.organization_id, principal);
  const row = (await db.query(`SELECT s.state,r.version_id,r.configuration,t.version_id AS root_version
    FROM agents_platform.schedules s
    JOIN agents_platform.schedule_occurrences o ON o.schedule_id=s.id AND o.task_id=$2
    JOIN agents_platform.schedule_revisions r ON r.schedule_id=s.id AND r.revision=o.revision
    JOIN agents_platform.tasks t ON t.id=o.task_id
    WHERE s.id=$1 AND s.organization_id=$3 FOR SHARE OF s`, [principal.id, task.root_task_id, task.organization_id])).rows[0];
  if (!row || row.state === "revoked" || row.version_id !== row.root_version ||
      Date.parse(row.configuration.expiresAt) <= Date.now() || execution.configuration.memory.enabled) return denied();
}
