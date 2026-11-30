# Platform upgrade release record

```text
Change: Product-independent Agents platform upgrade (checklist sections 1-9)
Owner: iamenochchirima
Risk: high
Affected services and user surfaces: Agents API, worker, standalone web UI, application HTTP API, MCP server
Platform release version or release ID: branch codex/agents-platform-upgrade; no production release
API/schema/migration changes: application capability scopes (162), application signing keys and delegations (163), declarative workflow revisions (164); all additive
Feature flag or rollout method: worker roles and pool labels; no production rollout without owner approval
Analytics events and success metrics: not applicable (no new product analytics events)
Logs, metrics, dashboards, and alerts: agents.worker.invocations, agents.usage.tokens by tenant, connected provider attempts and throttling, capacity/dispatch queue age, database lock waiters
User, API, internal, and operational documentation: application-api.md, mcp-integration.md, shared-runtime.md, consumer-retirement.md
Validation evidence: API typecheck; 517-file boundary check; API build and web production build pass; focused API/MCP/context/capacity suites; live Restate restart and context runs; independent client and browser task-activity proof; 100-root/2-replica mixed load accepted under worker-loss and provider-throttle
Rollback or disable plan: deploy the previous commit; migrations are additive and no destructive reset was applied; disable MCP with AGENTS_MCP_ENABLED=false
Post-release review date: after the owner approves and completes a production rollout
```

## Release decisions

- Production release, production migration and push are **not authorized** by this record.
- The schedules and web-search branches were merged into local `main` on 2026-11-24. Nothing was
  pushed, deployed or migrated in production. Merge verification: 103 API tests passed with 2
  skipped, 6 browser checks passed, API and web builds passed, and the boundary check passed.
- The 100-root/2-replica mixed load met its declared targets under both a worker restart and a
  provider limit; physical-call attribution matched every native operation. The measured
  limiting resource was API CPU, not the provider.
- Growth's core conversation and run path now uses the signed product agent gateway
  `/internal/v1/products/growth/agent-gateway`; Growth-owned extensions use the namespaced
  envelope at `/internal/v1/products/growth/extensions`. The gateway no longer translates
  shared commands into the Growth command DTO. Growth provisioning sends
  `agents.applyPublication` through `/internal/v1/products/:product/lifecycle`; a fresh
  isolated PostgreSQL run exercised the authenticated lifecycle endpoint. Internal adapter
  and feature-to-agent cleanup remain in KAS-316. Agency is deferred by owner decision and is not part of this plan.
- Archive and restore remains an owner functionality decision; it is not a cutover prerequisite
  in this inventory.
- Consumer cutover and deletion of retired routes are follow-on work; see
  `architecture/consumer-retirement.md`.

## Schedules follow-on release record (draft)

```text
Change: Schedules capability and typed unread/workspace digests
Owner: iamenochchirima
Risk: high
Affected services and user surfaces: Agents API, worker, standalone web UI, agent schedule tools
Platform release version or release ID: branch feat/agents-schedules, merged into local main at 5213b4af9; no production release
API/schema/migration changes: schedules, revisions, occurrences, state, mutations, timer outbox, model routes, notifications, read cursors and preferences (168); read epochs (169); schedule model route columns (170); schedule execution principal (171); the legacy scheduler drop (172); accepted occurrence status (173); health views and member-removal pause (174); outcome reconciliation index (175); waiting-review status (176); workspace notification defaults (177); schedule rate limits and organization flag (178); member notification templates (179)
Feature flag or rollout method: the Schedules capability per agent version; no production rollout without owner approval
Analytics events and success metrics: schedule.created, schedule.updated, schedule.paused, schedule.resumed, schedule.revoked, schedule.expired, schedule.auto_paused, occurrence.accepted/waiting_review/completed/failed/skipped/blocked, notification.created/attempted/delivered/failed/uncertain/acknowledged/expired logs; no product analytics pipeline
Logs, metrics, dashboards, and alerts: structured lifecycle logs without message content; schedule, occurrence and notification channel health views; HTTP health endpoint; native schedule, occurrence, delivery, acknowledgement and digest metrics with documented alert conditions; long-term dashboards remain open
User, API, internal, and operational documentation: application-api.md, platform-inventory.md, README.md, source-boundary.md, THREAT_MODEL.md, ADR 0006, operations/schedules.md
Validation evidence: 127 focused tests across 14 files including a full HTTP digest/email/acknowledgement/read flow, a per-kind contract registry test and deterministic workflow journal replay; 4 Playwright checks for schedules layout and notification history; Agents API typecheck and build; Agents web typecheck and production build; product boundary check for 2,632 files
Rollback or disable plan: disable the capability and pause schedules; keep all schedule, occurrence and notification records; reports also use schedules and pause with them; reintroducing the previous scheduler requires reverting commit e5de912d4 and migration 172
Post-release review date: after the owner approves a production rollout
```

## Blocked on owner

The remaining rollout work cannot be completed from the repository:

- WhatsApp business-initiated utility-template approval and provider acceptance. The member-notification template send path is implemented; an approved Meta template and one live acceptance send remain.
- Internal, canary and full organization enablement, including the one-week live 08:00 observation.
- A pre-migration backup restore drill, only if a destructive rollback is required.

The organization flag and rollout controls are implemented and ready for those steps.

## Schedules release decisions

- No production release, production migration or push is authorized by this record.
- Reports use the same schedule path. The report delivery tool keeps its reviewed delivery step.
- Per-member notification preferences, workspace defaults, ordered channel fallback, private-channel settlement, notification history, metrics and documented alert conditions are implemented. Long-term dashboards remain open.
- WhatsApp utility-template approval and provider acceptance remain open before enabling WhatsApp in production. Deep links are implemented; template handling is external.
- The worker must register `AgentsScheduleV1` before a schedule timer is dispatched, and the dispatcher must run outcome reconciliation and the expiry sweep.
- The organization flag is the rollout control. Interval catch-up coalesces; stale daily, weekly and one-shot runs are skipped without a failure. Backfill and legacy-dispatcher rollback are not applicable because the legacy scheduler was removed.
