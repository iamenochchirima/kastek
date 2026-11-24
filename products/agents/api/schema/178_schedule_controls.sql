CREATE TABLE agents_platform.schedule_rate_limits (
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  account_id uuid NOT NULL REFERENCES agents_platform.accounts(id),
  minute timestamptz NOT NULL,
  requests integer NOT NULL DEFAULT 0 CHECK (requests >= 0),
  PRIMARY KEY (organization_id,account_id,minute)
);
CREATE INDEX schedule_rate_limits_minute ON agents_platform.schedule_rate_limits(minute);

ALTER TABLE agents_platform.organizations ADD COLUMN schedules_enabled boolean NOT NULL DEFAULT true;
