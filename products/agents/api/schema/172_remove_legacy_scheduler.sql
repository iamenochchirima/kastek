DROP TABLE IF EXISTS agents_platform.automation_model_routes;
DROP TABLE IF EXISTS agents_platform.automation_timer_outbox;
DROP TABLE IF EXISTS agents_platform.automation_occurrences;
DROP TABLE IF EXISTS agents_platform.automation_mutations;
DROP TABLE IF EXISTS agents_platform.automation_revisions;
DROP TABLE IF EXISTS agents_platform.automations;

ALTER TABLE agents_platform.execution_grants DROP CONSTRAINT execution_grants_principal_check;
ALTER TABLE agents_platform.execution_grants ADD CONSTRAINT execution_grants_principal_check
  CHECK (principal->>'kind' IN ('human','visitor','channel_customer','application','schedule'));
