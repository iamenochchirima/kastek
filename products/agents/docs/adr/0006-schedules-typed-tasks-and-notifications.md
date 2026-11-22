# 0006: Schedules use typed tasks and separate notifications

## Context

The existing Automations path delivers reviewed reports on a once, interval or event trigger. The
product now needs morning unread-message digests, agent-created schedules, workspace schedules and
delivery through in-app, email, WhatsApp or Telegram. A prompt-only scheduler would let a model
invent or omit unread conversations, and delivery would remain coupled to report review.

## Decision

A schedule is a trigger. It pins an agent version and a typed task kind:

- `agent_prompt` for open-ended recurring work.
- `unread_digest` for the acting member's unread customer messages.
- `workspace_digest` for conversations that need workspace attention.

`unread_digest` and `workspace_digest` are deterministic platform queries. The structured list is
authoritative and rendered by the platform. An agent summary is optional and additive.

Execution uses a schedule principal. Each occurrence revalidates the owner membership or workspace
admin role, the published version, expiry, memory prohibition and pinned model routes.

Read state is per member: a cursor per conversation plus a membership read epoch. A missing cursor
means the member has not opened the inbox since rollout. Provider read state is not authoritative.

Results are delivered through a notification record with per-channel attempts, expiry and
acknowledgement. Acknowledging a digest does not mark conversations read.

Each occurrence runs in a fresh conversation. Continuity is explicit in the per-schedule state, not
in implicit conversation memory.

Until legacy report automations are migrated, Automations remains a separate report-delivery path.

## Consequences

- The model cannot invent unread conversations.
- A digest can run without a model call.
- Delivery failures are isolated from schedule execution.
- Private-channel notifications reuse the member channel links and stay behind the member
  assistant rollout gate.
- Two schedule paths exist temporarily. Migration must complete before Automations is removed.
