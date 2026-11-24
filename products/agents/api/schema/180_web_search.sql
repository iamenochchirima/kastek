CREATE TABLE agents_platform.web_search_usage (
  organization_id uuid NOT NULL REFERENCES agents_platform.organizations(id),
  period_start date NOT NULL,
  searches integer NOT NULL DEFAULT 0 CHECK (searches >= 0),
  PRIMARY KEY (organization_id, period_start)
);

CREATE TABLE agents_platform.web_search_results (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  root_task_id uuid NOT NULL,
  task_id uuid NOT NULL,
  operation_id text NOT NULL,
  query text NOT NULL CHECK (char_length(query) BETWEEN 1 AND 512),
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 64),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  url text NOT NULL CHECK (char_length(url) BETWEEN 1 AND 2048),
  snippet text NOT NULL CHECK (char_length(snippet) <= 1200),
  published_at timestamptz,
  citation_label text NOT NULL CHECK (citation_label ~ '^W[1-9][0-9]*$'),
  rank integer NOT NULL CHECK (rank BETWEEN 1 AND 10),
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(task_id, operation_id, citation_label),
  FOREIGN KEY (organization_id, root_task_id) REFERENCES agents_platform.tasks(organization_id, id),
  FOREIGN KEY (organization_id, task_id) REFERENCES agents_platform.tasks(organization_id, id)
);
CREATE INDEX web_search_results_task ON agents_platform.web_search_results(task_id, rank);
