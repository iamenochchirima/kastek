ALTER TABLE agents_platform.schedule_occurrences DROP CONSTRAINT schedule_occurrences_status_check;
ALTER TABLE agents_platform.schedule_occurrences ADD CONSTRAINT schedule_occurrences_status_check
  CHECK (status IN ('pending','accepted','waiting_review','running','completed','failed','skipped_overlap','skipped_coalesced','skipped_stale','blocked_authority','blocked_limit','expired'));

DROP INDEX IF EXISTS agents_platform.schedule_occurrences_accepted;
CREATE INDEX schedule_occurrences_open ON agents_platform.schedule_occurrences(schedule_id,scheduled_at)
 WHERE status IN ('accepted','waiting_review');
