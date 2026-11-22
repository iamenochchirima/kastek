-- Public comment automation. Draft remains the default; shadow records the reply the
-- agent would send without posting it; auto sends only when the policy allows it.
CREATE TABLE agents_platform.channel_comment_policies (
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  agent_id uuid NOT NULL,
  mode text NOT NULL DEFAULT 'draft' CHECK (mode IN ('draft','shadow','auto')),
  allowed_intents text[] NOT NULL DEFAULT ARRAY['hours','location','delivery']::text[],
  blocked_topics text[] NOT NULL DEFAULT ARRAY[]::text[],
  max_auto_replies_per_hour integer NOT NULL DEFAULT 5 CHECK (max_auto_replies_per_hour BETWEEN 1 AND 100),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by uuid NOT NULL REFERENCES agents_platform.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(organization_id,agent_id)
);

ALTER TABLE agents_platform.channel_comment_replies
  ADD COLUMN origin text NOT NULL DEFAULT 'human' CHECK (origin IN ('human','agent','auto','shadow'));
ALTER TABLE agents_platform.channel_comment_replies
  ALTER COLUMN created_by DROP NOT NULL;

CREATE TABLE agents_platform.channel_comment_jobs (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  comment_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'auto_reply' CHECK (kind IN ('auto_reply')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','processing','completed','failed','quarantined')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  claim_id uuid,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY(organization_id,comment_id) REFERENCES agents_platform.channel_comments(organization_id,id),
  UNIQUE(comment_id,kind)
);
CREATE INDEX channel_comment_jobs_pending ON agents_platform.channel_comment_jobs(available_at,id)
  WHERE state IN ('pending','processing');
