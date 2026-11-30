# 0007: Supervised automatic comment replies

Date: 22 November 2026
Status: Accepted for the current release branch

## Context

Draft-and-approve is safe but does not deliver the product goal. Requiring a person to
approve every public comment reply turns the agent into a writing assistant. The intended
mode is an agent that replies on its own while a person monitors outcomes, policy and
exceptions.

Public replies are immediately visible, hard to undo and exposed to prompt injection. Full
unreviewed autonomy is not acceptable. The system needs a bounded automatic path and an
explicit fallback to human review.

## Decision

1. Each agent has a comment reply policy with three modes:
   - `draft`: every reply waits for a member.
   - `shadow`: the agent writes and records the reply it would send, but does not post it.
   - `auto`: the agent may send only comments that pass every guardrail.
2. Automatic replies require an explicit owner/admin policy. The default is `draft`.
3. Policy management uses a separate `comments.auto_reply` permission. Sending a human
   reply still uses `comments.reply`.
4. A comment is automatic only when:
   - it matches one of the configured intents (`hours`, `location`, `delivery`, `contact`),
   - it does not contain a link,
   - it is not longer than 1,500 characters,
   - it does not contain a sensitive topic (refund, complaint, legal, medical, account,
     payment, order-specific, abuse or threat),
   - it is not matched by a custom blocked phrase,
   - the agent has not exceeded its hourly automatic reply limit.
5. Everything else becomes an agent draft for human review. Shadow mode always becomes a
   draft, labelled as a shadow reply.
6. The automatic path uses the same public-context draft and the same channel reply sender
   as the reviewed path. It records `origin='auto'` and has no human account as creator.
7. Unknown provider outcomes remain unknown and are never resent. A retried job reuses the
   same request key and never creates a second automatic reply.
8. Jobs are durable, claimed with `SKIP LOCKED`, and processed by the existing worker
   maintenance lifecycle outside database transactions.

## Consequences

- Agents can reply without a human in the path for a narrow, auditable set of intents.
- Sensitive or uncertain comments still reach a person. The exception queue is the primary
  oversight surface, not an approval queue.
- The policy and automatic path add two tables and a worker loop. The schema is additive.
- Evaluation is still required to set confidence in the intent rules and reply quality.
  The guardrails bound the blast radius; they do not prove model accuracy.
- Growth-managed connections use the same policy and reply bridge. Growth can read and
  manage the resulting comments, but the policy remains owned by the agent.
