ALTER TABLE agents_platform.schedule_occurrences DROP CONSTRAINT schedule_occurrences_status_check;
ALTER TABLE agents_platform.schedule_occurrences ADD CONSTRAINT schedule_occurrences_status_check
  CHECK (status IN ('pending','accepted','running','completed','failed','skipped_overlap','skipped_coalesced','skipped_stale','blocked_authority','blocked_limit','expired'));
