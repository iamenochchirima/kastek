# 0006: Agent-scoped Inbox and public comments

Date: 22 November 2026
Status: Accepted for the current release branch

## Context

Agents previously exposed one workspace Inbox in the main navigation. Customer conversations,
human handoff and channel replies were therefore associated with the workspace rather than the
agent that owned the channel. Facebook Page and Instagram interactions were messaging-only; public
comments had no durable record, reply state or staff review boundary.

Growth remains the unified business operations layer. It already links Growth workspaces to
Agents through product-tenant mappings and Growth-managed channel grants. Making Agents the
channel owner must not create a second writable Inbox for the same provider asset.

## Decision

1. The Agents workspace sidebar no longer links to Inbox. Customer conversations open under the
   agent that owns the connected asset. `/app/inbox` stays as a hidden compatibility route while
   links move.
2. Each agent has one Inbox with Conversations and Comments tabs. The staff chat history remains
   a separate Chats section because it is operator chat, not customer Inbox.
3. Public comments are additive records in `channel_comments` and `channel_comment_replies`. They
   never create a customer conversation, task or agent execution.
4. Comment ingestion verifies the active asset route, stores the provider comment ID for
   deduplication, applies edits and retains deletion state. Page and Instagram self-authored
   comments are ignored.
5. Comment drafting uses only public post/comment text and the agent's saved identity. No
   knowledge tools, memory, customer records, analytics or Growth business data are exposed.
6. A new `comments.reply` permission gates drafting and sending. A comment accepts at most one
   sent reply. A failed attempt can be retried with a new request key; an unknown provider outcome
   is never resent automatically.
7. Native Agents connections and Growth-managed connections coexist. Exactly one product owns the
   provider route for an asset. Growth forwards comment events and reviewed replies through its existing
   signed grant bridge. Original reply state remains in Agents.

## Consequences

- Conversation and comment navigation is agent-scoped, so a workspace-wide Agents Inbox is no
  longer a primary destination. Cross-agent management belongs in Growth.
- Comment and private-message state cannot be merged accidentally. Both can share a connection but
  have separate records, UI tabs and reply policies.
- Facebook Page profiles need the `feed` subscription field and `pages_manage_engagement`;
  Instagram profiles need `comments` and the reviewed comment permission. Existing connections
  must reconnect before comments appear.
- The first release has no automatic public replies, hiding, ads, mention or tag handling, or
  historical comment backfill.
- Growth-managed comment ingestion and reviewed replies use the signed grant bridge. Growth
  exposes a comments dialog for read, draft and send, and can create a dedicated customer-service
  agent for a Page or Instagram account. Agents remains the reply-state authority.
