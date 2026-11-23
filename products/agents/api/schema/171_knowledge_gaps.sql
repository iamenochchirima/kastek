-- Unanswered knowledge searches, grouped for corpus maintenance.
--
-- A digest is always stored; the query text is stored only when an operator turns on
-- AGENTS_KNOWLEDGE_GAP_TEXT for the worker. Rows expire on the shared retention loop.
CREATE TABLE agents_platform.knowledge_gaps (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL,
  task_id uuid,
  query_digest text NOT NULL,
  query_text text,
  top_score double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX knowledge_gaps_org_created ON agents_platform.knowledge_gaps (organization_id, created_at DESC);
CREATE INDEX knowledge_gaps_org_digest ON agents_platform.knowledge_gaps (organization_id, query_digest);
