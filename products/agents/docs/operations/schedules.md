# Schedules operations

Schedules run a pinned agent version on a wall-clock rule and deliver a typed result. This runbook
covers the only scheduling path, including reviewed report delivery.

## Model

- `schedules` stores owner, state, revision, next occurrence, failure streak and automatic pause reason.
- `schedule_revisions` is immutable and stores the task, rule, delivery, expiry and authority source.
- `schedule_occurrences` records every attempt, including accepted, waiting review, completed, failed, skipped and blocked states.
- `schedule_state` is reserved for a future per-schedule summary. The current runtime does not write it.
- `schedule_timer_outbox` starts one durable `AgentsScheduleV1` workflow per revision.
- `notifications` and `notification_attempts` carry delivery state separately from execution.
- `workspace_notification_defaults` and `member_notification_preferences` resolve external channels.
- `schedule_rate_limits` bounds schedule mutations per member per minute.

## Health

`GET /api/organizations/:organizationId/schedules/health` returns the per-organization
`schedule_health`, `schedule_occurrence_health` and `notification_channel_health` views. The same
views can be queried directly for a dashboard:

```sql
SELECT * FROM agents_platform.schedule_health WHERE organization_id=$1;
SELECT status,count FROM agents_platform.schedule_occurrence_health WHERE organization_id=$1;
SELECT channel,state,count FROM agents_platform.notification_channel_health WHERE organization_id=$1;
```

## Failures and auto-pause

`failure_streak` counts execution and authority failures. Skips, daily-limit blocks and normal
completed runs do not increase it. A completed or accepted run resets it. After five consecutive
failures the schedule is paused with `auto_paused_reason='repeated_failures'` and the owner gets one
terminal in-app notice. The first failure in an incident day also sends one in-app notice.

Other automatic pause reasons:

| Reason | Trigger |
| --- | --- |
| `member_removed` | The owner's membership was revoked |
| `agent_deleted` | The pinned agent was deleted |
| `authority_lost` | A workspace schedule's creating admin lost the owner role |
| `version_unavailable` | The pinned version no longer exists |
| `capability_disabled` | The pinned version no longer enables Schedules or this task kind |
| `repeated_failures` | Five consecutive execution or authority failures |

The dispatcher sweeps active and paused schedules past `expiresAt` to `expired` and clears
`next_occurrence_at`.

## Delivery order

Off-platform channels are attempted in `delivery.fallbackOrder` when set, otherwise in
`delivery.channels` order. A proven failure moves to the next channel. A delivered channel stops
escalation and remaining pending channels are marked `NOTIFICATION_FALLBACK_NOT_USED`. An uncertain
outcome stops escalation and is not replayed. Member notification preferences filter external
channels; in-app remains the base record.

## Outcome reconciliation

The dispatcher settles accepted agent tasks into the occurrence. A completed task records
`completed`; incomplete, refused, failed, cancelled and uncertain tasks record `failed` with the
task error. Task failures increment `failure_streak` and can auto-pause the schedule. A waiting
review task records `waiting_review`. Reconciliation is idempotent and processes at most 50 open
occurrences per pass.

## Workflow durability

`runScheduleLoop` is a deterministic function over journaled snapshots, times, catch-up decisions
and occurrences. A journal replay test proves the same timer is not executed twice after restart;
duplicate dispatch and revision fencing are covered by the occurrence-key and revision tests. A
live Restate process restart remains a deployment check.

## Missed runs

When the workflow wakes after downtime, an interval schedule coalesces to the latest due instant and
records the skipped count in `coalesced_count` (bounded to 1000 slots). Daily, weekly and one-shot
runs execute if they are within a six-hour grace window; older runs record one `skipped_stale`
occurrence and schedule the next future run. A stale skip does not count as a failure.

## Retries

Transient failures (provider or database, HTTP 5xx, and equivalent platform errors) retry up to
three times inside one occurrence with bounded backoff and jitter. Authority, limit, invalid
configuration and task failures are not retried. The occurrence result records
`failureClass` and `attempts`.

## Review pause

A schedule with three `waiting_review` occurrences is paused with
`auto_paused_reason='pending_reviews'`. Under the default `maxConcurrentRoots=2`, the third
admission is blocked by concurrency instead; that block also pauses the schedule for review. A
review-paused schedule stays paused after the reviews settle and needs an explicit resume.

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
| `MODEL_CONNECTION_CHANGED` | A pinned model connection or use grant changed |
| `SCHEDULE_DISABLED` | Schedules are disabled for the organization |
| `SCHEDULE_RATE_LIMIT` | The member exceeded the mutation rate limit |
| `CONCURRENCY_LIMIT` | The organization's concurrent root allowance is full |

## Recovering a schedule

- Pause it, fix the owner, version, connection or grant, then resume.
- Revoke it when the work should stop. Revocation cancels active schedule tasks and revokes schedule
  grants.
- Editing creates a new revision. The old workflow is fenced by revision.
- Expiry is terminal. Create a new schedule or extend before expiry.
- An owner can disable all schedules for the organization with `PUT /schedules/settings`
  `{ "enabled": false }`. The durable workflow stays alive and checks the flag every minute;
  re-enabling lets it continue without republishing agent versions.
- Mutation routes and tools are limited to 60 changes per member per minute by default.

## Notifications

- `notifications.state` is `pending`, `delivered`, `failed`, `uncertain`, `expired` or `acknowledged`.
- `notification_attempts` records one row per channel and destination.
- `email` uses the configured Resend sender. `whatsapp` and `telegram` use the member channel links
  and stay unavailable when the member assistant gate is off.
- `uncertain` is terminal. Do not replay an ambiguous send.
- WhatsApp and Telegram attempts stay `sent` until the outbound record settles; a delivered
  outbound marks the attempt and notification delivered. Later channels wait while a private
  attempt is in flight. A failed outbound marks it failed and releases the next configured channel.
- The dispatcher expires pending and delivered notifications after their acknowledgement window.
- Acknowledging a digest does not advance any conversation read cursor.
- Expired and acknowledged notifications remain available in the bell's History section.
- Off-platform payloads contain the title, body and a deep link. They never contain message bodies.
- Delivery resolves the schedule channels first, then the member preference, then the workspace
  default, then the platform default (`in_app` and `email`).

## Read state

- `conversation_read_cursors` is per conversation and member.
- `membership_read_epochs` bounds unread history at rollout or membership creation.
- A member's cursor is independent of every other member's cursor.
- Provider-side replies do not advance the cursor.

## WhatsApp and Telegram

WhatsApp business-initiated notices outside the 24-hour customer window require an approved
utility template. Inside the window the member notice is plain text. Outside the window the
member-notification sender looks up a template for the connection and notification kind:

```http
PUT /api/organizations/:organizationId/member-notification-templates
{ "connectionId": "<whatsapp connection>", "kind": "schedule_digest",
  "name": "schedule_digest_v1", "language": "en", "parameters": ["title", "link"] }
```

The parameters map to the notification title, body and deep link. The approved template must have
the same number of body placeholders in the same order. An active member channel link is the
opt-in. Creating or editing a schedule with WhatsApp delivery is rejected with
`SCHEDULE_DESTINATION_UNAVAILABLE` when the member has no active WhatsApp link or no
`schedule_digest` template for that connection, so the agent can ask for the missing setup before
the first run. If no approved template is configured, delivery records
`WHATSAPP_TEMPLATE_REQUIRED` and continues to the next channel. Telegram does not use this rule.

The template path is implemented; production WhatsApp enablement still needs the approved Meta
template, the provider connection and one live acceptance send.

## Metrics and alerts

Native metrics include `agents.schedules`, `agents.schedules.overdue_ms`,
`agents.schedule_occurrences`, `agents.notifications.delivery`,
`agents.notifications.acknowledged`, `agents.notifications.acknowledge_ms` and
`agents.schedules.digest_size`.

Recommended alerts:

| Alert | Condition |
| --- | --- |
| Stuck dispatcher | `agents.schedules.overdue_ms > 300000` |
| Rising blocked rate | `sum(agents.schedule_occurrences{status=~"blocked.*"}) > 0` over 15 minutes |
| Delivery failure spike | `sum(agents.notifications.delivery{state="failed"}) > 0` over 15 minutes |
| Expired backlog | `agents.notifications.delivery{state="pending"}` growing for 1 hour |

## Rollback

- Disable the schedules capability for the organization and pause active schedules.
- Keep the schedule and notification tables; do not delete occurrences or delivery attempts.
- Reports are schedules too. Pausing schedules stops report runs; reviewed report actions already prepared remain reconcilable.
