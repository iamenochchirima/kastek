CREATE TABLE agents_platform.schedules (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  owner_kind text NOT NULL CHECK (owner_kind IN ('member','workspace')),
  owner_account_id uuid REFERENCES agents_platform.accounts(id),
  created_by_account_id uuid NOT NULL REFERENCES agents_platform.accounts(id),
  created_by_agent_id uuid REFERENCES agents_platform.agents(id),
  created_by_task_id uuid REFERENCES agents_platform.tasks(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','revoked','expired','completed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  next_occurrence_at timestamptz,
  last_occurrence_at timestamptz,
  failure_streak integer NOT NULL DEFAULT 0 CHECK (failure_streak >= 0),
  failure_incident_key text,
  auto_paused_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((owner_kind='member' AND owner_account_id IS NOT NULL) OR (owner_kind='workspace' AND owner_account_id IS NULL)),
  UNIQUE (organization_id,id)
);
CREATE INDEX schedules_owner ON agents_platform.schedules(organization_id,owner_kind,owner_account_id,state);
CREATE INDEX schedules_due ON agents_platform.schedules(state,next_occurrence_at) WHERE state='active';

CREATE TABLE agents_platform.schedule_revisions (
  schedule_id uuid NOT NULL REFERENCES agents_platform.schedules(id),
  revision integer NOT NULL CHECK (revision > 0),
  agent_id uuid NOT NULL REFERENCES agents_platform.agents(id),
  version_id uuid NOT NULL REFERENCES agents_platform.agent_versions(id),
  configuration jsonb NOT NULL,
  created_by_account_id uuid NOT NULL REFERENCES agents_platform.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id,revision)
);
CREATE TRIGGER immutable_schedule_revision BEFORE UPDATE OR DELETE ON agents_platform.schedule_revisions
 FOR EACH ROW EXECUTE FUNCTION agents_platform.reject_snapshot_update();

CREATE TABLE agents_platform.notifications (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  audience_kind text NOT NULL CHECK (audience_kind IN ('member','workspace')),
  recipient_account_id uuid REFERENCES agents_platform.accounts(id),
  kind text NOT NULL,
  source_kind text NOT NULL,
  source_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','delivered','failed','uncertain','expired','acknowledged')),
  channels_requested jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamptz NOT NULL,
  acknowledged_at timestamptz,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((audience_kind='member' AND recipient_account_id IS NOT NULL) OR (audience_kind='workspace' AND recipient_account_id IS NULL))
);
CREATE INDEX notifications_recipient ON agents_platform.notifications(organization_id,recipient_account_id,state,created_at DESC);
CREATE INDEX notifications_expiry ON agents_platform.notifications(expires_at) WHERE state IN ('pending','delivered');

CREATE TABLE agents_platform.notification_attempts (
  id uuid PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES agents_platform.notifications(id),
  channel text NOT NULL CHECK (channel IN ('in_app','email','whatsapp','telegram')),
  destination_id text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','delivered','failed','uncertain')),
  provider_message_id text,
  error_code text,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (notification_id,channel,destination_id)
);

CREATE TABLE agents_platform.workspace_notification_acknowledgements (
  notification_id uuid NOT NULL REFERENCES agents_platform.notifications(id),
  account_id uuid NOT NULL REFERENCES agents_platform.accounts(id),
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id,account_id)
);

CREATE TABLE agents_platform.member_notification_preferences (
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  account_id uuid NOT NULL REFERENCES agents_platform.accounts(id),
  channels jsonb NOT NULL DEFAULT '["in_app","email"]'::jsonb,
  fallback_order jsonb NOT NULL DEFAULT '["in_app","email"]'::jsonb,
  quiet_hours jsonb,
  timezone text NOT NULL DEFAULT 'UTC',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,account_id)
);

CREATE TABLE agents_platform.schedule_state (
  schedule_id uuid PRIMARY KEY REFERENCES agents_platform.schedules(id),
  revision integer NOT NULL,
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  state_revision integer NOT NULL DEFAULT 0 CHECK (state_revision >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(state::text) <= 65536)
);

CREATE TABLE agents_platform.schedule_mutations (
  schedule_id uuid NOT NULL REFERENCES agents_platform.schedules(id),
  operation_id uuid NOT NULL,
  digest text NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (schedule_id,operation_id)
);

CREATE TABLE agents_platform.schedule_timer_outbox (
  schedule_id uuid NOT NULL,
  revision integer NOT NULL,
  dispatched_at timestamptz,
  PRIMARY KEY (schedule_id,revision),
  FOREIGN KEY (schedule_id,revision) REFERENCES agents_platform.schedule_revisions(schedule_id,revision)
);

CREATE TABLE agents_platform.schedule_model_routes (
  schedule_id uuid NOT NULL,
  revision integer NOT NULL,
  routes jsonb NOT NULL,
  snapshot_digest text NOT NULL CHECK (snapshot_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id,revision),
  FOREIGN KEY (schedule_id,revision) REFERENCES agents_platform.schedule_revisions(schedule_id,revision)
);
CREATE TRIGGER immutable_schedule_model_routes BEFORE UPDATE OR DELETE ON agents_platform.schedule_model_routes
 FOR EACH ROW EXECUTE FUNCTION agents_platform.reject_snapshot_update();

CREATE TABLE agents_platform.schedule_occurrences (
  id uuid PRIMARY KEY,
  schedule_id uuid NOT NULL,
  revision integer NOT NULL,
  occurrence_key text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','running','completed','failed','skipped_overlap','skipped_coalesced','skipped_stale','blocked_authority','blocked_limit','expired')),
  task_id uuid REFERENCES agents_platform.tasks(id),
  notification_id uuid REFERENCES agents_platform.notifications(id),
  result jsonb,
  coalesced_count integer NOT NULL DEFAULT 0 CHECK (coalesced_count >= 0),
  error_code text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (schedule_id,revision) REFERENCES agents_platform.schedule_revisions(schedule_id,revision),
  UNIQUE (schedule_id,occurrence_key)
);
CREATE INDEX schedule_occurrences_time ON agents_platform.schedule_occurrences(schedule_id,scheduled_at DESC);
CREATE INDEX schedule_occurrences_daily ON agents_platform.schedule_occurrences(schedule_id,created_at);

CREATE TABLE agents_platform.conversation_read_cursors (
  organization_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES agents_platform.accounts(id),
  last_seen_sequence bigint NOT NULL CHECK (last_seen_sequence >= 0),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id,account_id),
  FOREIGN KEY (organization_id,conversation_id) REFERENCES agents_platform.customer_conversations(organization_id,id)
);
CREATE INDEX conversation_read_cursors_member ON agents_platform.conversation_read_cursors(organization_id,account_id);

CREATE TABLE agents_platform.membership_read_epochs (
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  account_id uuid NOT NULL REFERENCES agents_platform.accounts(id),
  read_epoch_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,account_id)
);
