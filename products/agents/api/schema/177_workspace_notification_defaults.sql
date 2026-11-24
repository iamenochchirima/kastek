CREATE TABLE agents_platform.workspace_notification_defaults (
  organization_id uuid PRIMARY KEY REFERENCES agents_platform.organizations(id),
  channels jsonb NOT NULL DEFAULT '["in_app","email"]'::jsonb,
  fallback_order jsonb NOT NULL DEFAULT '["in_app","email"]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
