ALTER TABLE agents_platform.schedule_model_routes ADD COLUMN organization_id uuid;
ALTER TABLE agents_platform.schedule_model_routes ADD COLUMN version_id uuid;
ALTER TABLE agents_platform.schedule_model_routes ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE agents_platform.schedule_model_routes ALTER COLUMN version_id SET NOT NULL;
ALTER TABLE agents_platform.schedule_model_routes ADD CONSTRAINT schedule_model_routes_organization_fk
  FOREIGN KEY(organization_id) REFERENCES agents_platform.organizations(id);
ALTER TABLE agents_platform.schedule_model_routes ADD CONSTRAINT schedule_model_routes_schedule_fk
  FOREIGN KEY(organization_id,schedule_id) REFERENCES agents_platform.schedules(organization_id,id);
ALTER TABLE agents_platform.schedule_model_routes ADD CONSTRAINT schedule_model_routes_version_fk
  FOREIGN KEY(organization_id,version_id) REFERENCES agents_platform.agent_versions(organization_id,id);
CREATE INDEX schedule_model_routes_lookup ON agents_platform.schedule_model_routes(organization_id,schedule_id,revision);
