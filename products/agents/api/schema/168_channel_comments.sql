-- Public comments are separate from private conversations. A comment belongs to one
-- connected provider asset and the agent currently bound to that asset.
CREATE TABLE agents_platform.channel_comments (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  connection_id uuid NOT NULL,
  deployment_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('facebook','instagram')),
  provider_comment_id text NOT NULL CHECK (length(provider_comment_id) BETWEEN 1 AND 512),
  provider_post_id text NOT NULL CHECK (length(provider_post_id) BETWEEN 1 AND 512),
  parent_provider_comment_id text CHECK (parent_provider_comment_id IS NULL OR length(parent_provider_comment_id) BETWEEN 1 AND 512),
  author_provider_id text NOT NULL CHECK (length(author_provider_id) BETWEEN 1 AND 512),
  author_name text CHECK (author_name IS NULL OR length(author_name) <= 256),
  body text NOT NULL CHECK (length(body) <= 32768),
  permalink text CHECK (permalink IS NULL OR length(permalink) <= 2048),
  provider_created_at timestamptz,
  provider_updated_at timestamptz,
  provider_change text NOT NULL DEFAULT 'created' CHECK (provider_change IN ('created','edited','deleted')),
  state text NOT NULL DEFAULT 'received' CHECK (state IN ('received','drafting','awaiting_review','replied','failed','unknown','hidden','deleted')),
  assigned_account_id uuid REFERENCES agents_platform.accounts(id),
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(organization_id,connection_id) REFERENCES agents_platform.channel_connections(organization_id,id),
  FOREIGN KEY(organization_id,deployment_id) REFERENCES agents_platform.channel_deployments(organization_id,id),
  UNIQUE(organization_id,connection_id,provider_comment_id),
  UNIQUE(organization_id,id)
);
CREATE INDEX channel_comments_agent_queue ON agents_platform.channel_comments
  (organization_id,agent_id,state,provider_created_at DESC,id);
CREATE INDEX channel_comments_post ON agents_platform.channel_comments(organization_id,provider_post_id,provider_created_at);
CREATE INDEX channel_comments_provider ON agents_platform.channel_comments(connection_id,provider);

CREATE TABLE agents_platform.channel_comment_replies (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  comment_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  agent_version_id uuid,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','pending','sending','sent','failed','unknown','suppressed')),
  request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
  provider_reply_id text CHECK (provider_reply_id IS NULL OR length(provider_reply_id) BETWEEN 1 AND 512),
  created_by uuid NOT NULL REFERENCES agents_platform.accounts(id),
  reviewed_by uuid REFERENCES agents_platform.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  sent_at timestamptz,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 128),
  FOREIGN KEY(organization_id,comment_id) REFERENCES agents_platform.channel_comments(organization_id,id),
  UNIQUE(organization_id,comment_id,request_key),
  UNIQUE(organization_id,id)
);
CREATE UNIQUE INDEX channel_comment_replies_single_draft ON agents_platform.channel_comment_replies(comment_id)
  WHERE state='draft';
CREATE INDEX channel_comment_replies_comment ON agents_platform.channel_comment_replies(comment_id,created_at);
