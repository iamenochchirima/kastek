CREATE INDEX schedule_occurrences_accepted ON agents_platform.schedule_occurrences(schedule_id,scheduled_at)
 WHERE status='accepted';
