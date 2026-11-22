# Schedules operations

Schedules run a pinned agent version on a wall-clock rule and deliver a typed result. This runbook
covers the only scheduling path, including reviewed report delivery.

## Model

- `schedules` stores owner, state, revision, next occurrence and failure streak.
- `schedule_revisions` is immutable and stores the task, rule, delivery, expiry and authority source.
- `schedule_occurrences` records every attempt, including skips and blocks.
- `schedule_state` holds watermarks and the last result for the schedule.
- `schedule_timer_outbox` starts one durable `AgentsScheduleV1` workflow per revision.
- `notifications` and `notification_attempts` carry delivery state separately from execution.

## Health

`GET /api/organizations/:organizationId/schedules/health` returns the per-organization
`schedule_health`, `schedule_occurrence_health` and `notification_channel_health` views. The same
views can be queried directly for a dashboard:

```sql
SELECT * FROM agents_platform.schedule_health WHERE organization_id=$1;
SELECT status,count FROM agents_platform.schedule_occurrence_health WHERE organization_id=$1;
SELECT channel,state,count FROM agents_platform.notification_channel_health WHERE organization_id=$1;
```

## Why a schedule did not run

1. Read `schedules.state`, `next_occurrence_at` and `failure_streak`.
2. Read the latest `schedule_occurrences` rows and their `error_code`.
3. If there is no occurrence, check `schedule_timer_outbox.dispatched_at` and the worker's
   `AgentsScheduleV1` registration.
4. If the occurrence is blocked, the owner membership, workspace admin role, agent version,
   connection or grant changed after the schedule was created.

Common codes:

| Code | Meaning |
| --- | --- |
| `SCHEDULE_AUTHORITY_DENIED` | Owner membership or workspace admin role is no longer valid |
| `SCHEDULE_VERSION_DENIED` | The pinned agent or version is unavailable |
| `SCHEDULE_MEMORY_DENIED` | The pinned configuration enabled personal memory |
| `SCHEDULE_OVERLAP` | An earlier occurrence is still running |
| `SCHEDULE_DAILY_LIMIT` | The local-day occurrence limit was reached |
| `SCHEDULE_TASK_UNAVAILABLE` | The task kind is not executable on this deployment |

## Recovering a schedule

- Pause it, fix the owner, version, connection or grant, then resume.
- Revoke it when the work should stop. Revocation cancels active schedule tasks and revokes schedule
  grants.
- Editing creates a new revision. The old workflow is fenced by revision.
- Expiry is terminal. Create a new schedule or extend before expiry.

## Notifications

- `notifications.state` is `pending`, `delivered`, `failed`, `uncertain`, `expired` or `acknowledged`.
- `notification_attempts` records one row per channel and destination.
- `email` uses the configured Resend sender. `whatsapp` and `telegram` use the member channel links
  and stay unavailable when the member assistant gate is off.
- `uncertain` is terminal. Do not replay an ambiguous send.
- The dispatcher expires pending and delivered notifications after their acknowledgement window.
- Acknowledging a digest does not advance any conversation read cursor.

## Read state

- `conversation_read_cursors` is per conversation and member.
- `membership_read_epochs` bounds unread history at rollout or membership creation.
- A member's cursor is independent of every other member's cursor.
- Provider-side replies do not advance the cursor.

## Rollback

- Disable the schedules capability for the organization and pause active schedules.
- Keep the schedule and notification tables; do not delete occurrences or delivery attempts.
- Reports are schedules too. Pausing schedules stops report runs; reviewed report actions already prepared remain reconcilable.
