ALTER TABLE agents_platform.web_search_usage
  ADD COLUMN tool_calls integer NOT NULL DEFAULT 0 CHECK (tool_calls >= 0),
  ADD COLUMN cache_hits integer NOT NULL DEFAULT 0 CHECK (cache_hits >= 0);
