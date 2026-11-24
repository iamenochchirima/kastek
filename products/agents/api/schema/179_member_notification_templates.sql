CREATE TABLE agents_platform.member_notification_templates (
  organization_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('schedule_digest','schedule_failure','schedule_review')),
  name text NOT NULL CHECK (name ~ '^[a-z0-9_]+$' AND char_length(name) <= 512),
  language text NOT NULL CHECK (language ~ '^[A-Za-z0-9_-]{1,32}$'),
  parameters jsonb NOT NULL DEFAULT '["title","link"]'::jsonb CHECK (jsonb_typeof(parameters)='array'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, connection_id, kind),
  FOREIGN KEY (organization_id, connection_id) REFERENCES agents_platform.channel_connections(organization_id,id)
);
