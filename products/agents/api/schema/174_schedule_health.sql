CREATE FUNCTION agents_platform.pause_member_schedules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    UPDATE agents_platform.schedules SET state='paused',auto_paused_reason='member_removed',updated_at=now()
    WHERE organization_id=NEW.organization_id AND owner_kind='member' AND owner_account_id=NEW.account_id AND state='active';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER pause_member_schedules AFTER UPDATE OF revoked_at ON agents_platform.memberships
 FOR EACH ROW EXECUTE FUNCTION agents_platform.pause_member_schedules();

CREATE VIEW agents_platform.schedule_health AS
SELECT organization_id,
  count(*) FILTER (WHERE state='active')::int AS active,
  count(*) FILTER (WHERE state='paused')::int AS paused,
  count(*) FILTER (WHERE state='revoked')::int AS revoked,
  count(*) FILTER (WHERE state='expired')::int AS expired,
  count(*) FILTER (WHERE auto_paused_reason IS NOT NULL)::int AS auto_paused
FROM agents_platform.schedules GROUP BY organization_id;

CREATE VIEW agents_platform.schedule_occurrence_health AS
SELECT s.organization_id,o.status,count(*)::int AS count
FROM agents_platform.schedule_occurrences o JOIN agents_platform.schedules s ON s.id=o.schedule_id
WHERE o.created_at>now()-interval '7 days' GROUP BY s.organization_id,o.status;

CREATE VIEW agents_platform.notification_channel_health AS
SELECT n.organization_id,a.channel,a.state,count(*)::int AS count
FROM agents_platform.notification_attempts a JOIN agents_platform.notifications n ON n.id=a.notification_id
WHERE a.attempted_at>now()-interval '7 days' GROUP BY n.organization_id,a.channel,a.state;
