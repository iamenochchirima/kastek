# Kasitek Agents

Owner: Agents engineering. Last reviewed: 2026-11-02.

The standalone product creates customer-service agents with configurable question answering, support,
appointments and native enquiries for websites and messaging channels, with a shared staff inbox. Research
and campaign experiences belong in Growth or Agencies using the shared execution backend.
The website/widget path includes a shared staff Inbox, assignment, human replies, takeover and
explicit return to the agent. Google and Microsoft Calendar appointments use explicit organization service access, a pinned booking policy, and
exact customer confirmation. Configured messaging adapters share the same Inbox. Live provider
acceptance remains owner-run. See the
[product and inbox contracts](docs/architecture/agent-platform-architecture.md#standalone-agents-product).

The standalone application creates customer agents with approved knowledge, simple chat, website
publication and Inbox support. The shared harness also implements reviewed memory, pinned skills,
bounded specialist tasks, optional isolated analysis and reviewed report workflows for developer
and product contract fixtures. Skills expose scoped connection repair with explicit tool adoption;
compatible tool-directed versions can open a contextual Analysis control. Grounded customer versions
cannot enable analysis or silently switch programs. These capabilities do not define new standalone offerings.
Fresh publications use Restate workflow `AgentsBusinessRunV25` and harness
`product-capabilities-v15`. Earlier accepted tasks retain their recorded runtime and tool contracts.
The technical kinds remain `business` and `workspace`; workspace
execution is unavailable until its separate Lina adapter is implemented.

The [architecture](docs/architecture/agent-platform-architecture.md) defines the target.
The [implementation boundary](docs/source-boundary.md) records current behavior and limits.
Growth embeds the shared business harness through a signed product contract. Its general assistant,
Research, Content and WhatsApp Campaigns features use Growth-owned permissions and records.
[Configure the Growth integration](docs/growth-integration.md) separately from standalone Agents.
Agency's client-scoped staff assistant uses the shared runtime and conversation UI with the
installed workspace-agent metadata read. Its browser session, client permissions and business
records remain Agency-owned; additional Agency operations and voice execution remain unavailable
through this slice. See [Agency capability configuration](../agency/docs/agent-capabilities.md).
Neither embedded integration is required to run standalone Agents.

Live provider acceptance is owned by the project owner. Optional native-provider and MCP
OAuth settings are listed in [api/.env.example](api/.env.example); keep credentials in the private
`api/.env`. Follow [connection setup](docs/mcp-integration.md) to connect accounts, select agent
access, publish a version and test it. Controlled acceptance results do not certify live providers.

## Model selection

With the platform OpenRouter key configured, owner workspace access initializes an
included NVIDIA free model as the organization default. Existing defaults and removed
or revoked included connections are preserved. The included connection permits only
its pinned free model. Its key stays server-side.

Use **Settings > Model providers > Add provider** to connect a personal provider key,
refresh its models, and choose another default. New agents use the organization default.

Use the model picker in chat to select a connected account and model. The selection
saves the agent configuration in the background and applies to new messages,
including connected customer channels. Changes affecting those channels or model
access require confirmation. In-progress work keeps its accepted route. Unsaved
Behaviour or Knowledge edits must be saved or discarded before switching from chat.

**Behaviour > Model** exposes the same selection and advanced limits. The displayed
input budget is separate from the model's advertised context window. Admission
checks model capacity, saved limits, grants and shared execution policy; changing
only the form does not grant additional authority. There is no silent model or
account fallback.

## Memory

Open **Memory** in an agent's header to inspect personal memories, review suggestions, correct
accepted text or forget a record. The shared panel shows its saved enablement and keeps the
current account, workspace and agent separate. Reviewing a suggestion records its assertion
context and reported conflict state; acceptance does not verify a business fact. Forget stops
future recall and invalidates affected derived context. It does not erase conversation history,
retained revisions, backups or earlier provider requests.

## Start locally

Use Node 24 and the repository's pnpm workspace. Install dependencies from the root:

```sh
pnpm install
```

Configure [local identity](../../infra/identity/README.md). Its Keycloak 26.6.0
registration includes the separate `agents` client. Copy `api/.env.example` to
`api/.env`, set independent local secrets, and use the matching Agents client secret.
Keep that file private. Use `http://localhost:3100` consistently for the browser.

Provision a fresh, dedicated PostgreSQL 17 database with pgvector 0.8.7 and set `AGENTS_DATABASE_URL`.
The setup command rejects a database containing other application tables. It does
not migrate or delete an existing product database.

The verified local database image is
`pgvector/pgvector@sha256:cd4ccfdaf62cbfeb5c6ee19ef0dd663406d4ed740c320b324d016a90e85385b3`,
which contains PostgreSQL 17.11 and pgvector 0.8.7. Schema setup requires permission to create
the `vector` extension in this dedicated database.

For document imports, configure private S3-compatible storage, prepare the isolated document
runtime, and set `AGENTS_DOCUMENT_RUNTIME_ENABLED=1`:

```sh
bash infra/agents-runtime/document-prepare.sh
```

This setup downloads pinned public runtime/model artifacts. Import processing and embeddings
run without guest network access. From `products/agents/api`, run the independent cleanup
processes alongside the worker:

```sh
pnpm dev:document-reaper
pnpm dev:source-object-reaper
```

The document reaper needs the Agents database and runtime, and the source-object reaper needs
the database and private storage. Storage outages do not stop physical resource cleanup.

Start Restate from the repository root:

```sh
docker compose -f infra/agents-runtime/compose.yaml up -d
```

The worker defaults to loopback. For the private Docker bridge above, set these
values in your local `api/.env` so Restate can reach it:

```dotenv
RESTATE_WORKER_HOST=0.0.0.0
AGENTS_ALLOW_UNSIGNED_WORKER=1
```

Restrict that development listener with host network controls. Production requires
`RESTATE_REQUEST_IDENTITY_KEYS` even when the unsigned development override is set.
Use the cluster's `publickeyv1_` keys and keep the worker private. The
[environment example](api/.env.example) lists these settings.

From `products/agents/api`, initialize the schema, then run the API and worker in
separate terminals. Each command loads the local environment file:

```sh
node --env-file-if-exists=.env --import tsx src/composition/setup.ts
node --env-file-if-exists=.env --import tsx --watch src/composition/server.ts
node --env-file-if-exists=.env --import tsx --watch src/composition/worker.ts
```

After the worker starts on port 9080, register its HTTP/2 endpoint with Restate.
Run this local registration from the repository root:

```sh
curl --fail-with-body -X POST http://127.0.0.1:19070/deployments \
  -H 'Content-Type: application/json' \
  -d '{"uri":"http://host.docker.internal:9080","use_http_11":false,"force":false}'
```

Start the management app from the repository root:

```sh
pnpm dev:agents
```

Open `http://localhost:3100`. The web server proxies `/api` to port 4100.
API diagnostics are `http://127.0.0.1:4100/health` and `/ready`.
Configure the included OpenRouter default or connect a provider in **Settings > Model providers**
before using agent chat. The API and worker use encrypted workspace credentials and saved
use grants. The environment key initializes the included connection; it is not a generation fallback.

Private storage is required for knowledge, connected evidence and isolated analysis. Conversations without those capabilities can run without it. Configure all five `AGENTS_S3_*` settings
from the environment example and provision a private S3-compatible bucket.
Without them, artifact storage remains unavailable. Context snapshots and memory
revisions remain in private PostgreSQL records.

## Enable web search

Web search is opt-in per agent and gated by the organization plan. Set `TAVILY_API_KEY` from the
deployment secret store. For deterministic local tests set `AGENTS_WEB_SEARCH_PROVIDER=fake`; the
fake provider never contacts Tavily. Enable **Web search** on an agent version and the agent can
call `web_search`. Results are read-only, cited and stored under the task. V1 does not fetch
arbitrary page bodies or use authenticated browser sessions.

## Enable local analysis

The analysis profile requires Linux x86_64, user namespaces, a working systemd user
manager with delegated CPU/memory/process controls, and the pinned gVisor runtime.
Prepare and verify the local backend from the repository root:

```sh
bash infra/agents-runtime/prepare-sandbox.sh
bash infra/agents-runtime/verify-sandbox.sh
```

Configure private S3 storage and set `AGENTS_SANDBOX_ENABLED=1` in the local API
`.env`. From `products/agents/api`, run the independent cleanup process alongside
the worker:

```sh
pnpm dev:sandbox-reaper
```

The reaper shares the private allocation directory with the worker. Generated code
receives no credentials or network. Select the analysis capability in an immutable
agent version. Missing storage or a missing backend blocks analysis admission.
This runtime is temporary compute; it does not create a persistent workspace.

A coordinator using `tool-directed` program version 4 can select up to 32 pinned business
specialist versions with explicit source/tool subsets and child allocations. Its model can
discover permitted specialists, start independent work, inspect full results and request
follow-ups through the shared Restate loop. Concurrency defaults to two (configurable 1–8),
with a separate total-task limit. Specialists retain their own authorized reviewed skills;
shared sandbox access requires an explicit matching scope. Personal memory is not inherited.
A specialist with a permitted delegation configuration can commission its own child. Finite ancestor
depth and token/time ceilings remain binding across the subtree; a null depth has no configured
ceiling. Parent and descendants share the original work accounting. New business publications use
V15/V25 and schema099 immutable tree lineage; earlier accepted runtimes keep their pins.
Earlier programs retain their two-binding behavior. See the
[adaptive orchestration reference](docs/operations/adaptive-orchestration.md) for contracts,
policy, progress, queued instructions and controlled verification.

## Reviewed reports and schedules

This setup verifies shared runtime capabilities. It does not add research or campaign offerings
to the standalone client. Those customer experiences belong in Growth or Agencies.

Configure the connection keyring and destination allowlist in `api/.env` using
`api/.env.example`. Keys contain 32 random bytes encoded as base64; keep them
outside Git and PostgreSQL. Every destination names one HTTPS `/deliveries`
endpoint and resource. Loopback HTTP is restricted to local development.

Create a scoped connection in **Connections**, enable **Report delivery** on an
agent, select its connection and artifact name, and publish an immutable version.
**Schedules** binds that version to a daily, weekly, once or fixed-interval rule.
Each occurrence has its own task and exact human report review. Schedule
authorization is finite and does not preapprove any delivery.

The first adapter implements ReportDeliveryHTTP, with a persistent acceptance
receiver for local verification. It does not configure a third-party provider,
OAuth or external MCP connection. See the [implementation boundary](docs/source-boundary.md#connected-reports-and-schedules)
for policy, expiry and uncertainty behavior.

## Schedules

**Schedules** binds a published agent version to a daily, weekly, once or fixed-interval rule in an
IANA timezone. Each schedule carries one typed task:

- **Unread messages** lists the acting member's unread customer conversations from the read cursor.
  The list is queried and rendered by the platform; the model cannot invent or omit a conversation.
- **Agent task** runs the saved instruction in a fresh conversation. The final answer is the
  deliverable and must not ask a follow-up question.
- **Workspace attention** lists conversations waiting for support or human ownership.

Agents with the Schedules capability can list, create, pause, resume, revoke, run now, skip the next
run and preview schedules for the member they are acting for. Workspace schedules require an owner
or admin at creation and at every occurrence. Private schedules stay private to their owner.

Delivery uses in-app notifications, email, and linked WhatsApp or Telegram member channels. A
notification that is not acknowledged expires. Acknowledging a digest does not mark the
conversations read.

Report delivery uses the same schedule path. The agent's report delivery tool keeps its reviewed
delivery step. See the [Schedules operations runbook](docs/operations/schedules.md) and
[ADR 0006](docs/adr/0006-schedules-typed-tasks-and-notifications.md).

## Platform interface

This section describes the current management interface. Shared Inbox and guided customer-service
creation are implemented. Runtime research/report fixtures do not define the Agents
client catalogue.

The public root restores the landing page. Sign in and Get started use the configured
identity provider; registration requires email verification. A signed, transaction-bound
return destination preserves internal application links through login.

The workspace sidebar contains Agents, Inbox, Customers, Tasks, Knowledge, Connections,
Schedules and Settings. Creation exposes one customer-service offering with selectable
responsibilities.
The conditional appointment step binds an authorized Google or Microsoft calendar policy.
Every runnable business agent opens with an agent-scoped menu: **Overview**, **Conversations**,
**Capabilities**, **Training data**, **Behaviour**, **Chat widget**, **Deploy** and **Settings**.
**Overview** is the agent home with customer-conversation metrics, setup progress and recent
activity. The Ask AI panel opens from the sidebar Ask AI entry as a chat, history, settings and
channels panel; its organization-assistant agent stays outside the agent directory. **Behaviour** can explicitly enable adaptive
coordination and select published specialists. Chat and task activity show model-authored work
progress alongside actual child task states. Active root tasks accept queued instructions;
child tasks link to their own exact-effect reviews. The controlled API/runtime and responsive
browser paths are recorded in the [verification skill](../../.agents/skills/verify-agents/SKILL.md).
Customer configuration separates identity, instructions and behaviour guidance. Identity holds
purpose, voice, values, boundaries, refusal stance, escalation and examples. Instructions hold task
rules and tool-use guidance. Guidance holds topic scope, avoid items, refusal style and redirect
target. New agents receive role-specific defaults for FAQ, customer support, workspace assistant,
booking and enquiry use. Agents created before this change keep their existing prompt until an owner
saves the new layers. Guided setup preserves owner-written instructions and identity when
responsibilities change. A curated Tools catalogue and a Skills library provide reviewed procedures,
private SKILL.md/ZIP imports, and public GitHub packages pinned to an exact commit and package path.
Knowledge imports accept PDF, HTML, Markdown, text, JSON and CSV. JSON and CSV are normalized into
one retrievable record per item or row before approval; guides use the same path in guided creation
and Configure. Knowledge approval, attachment and customer publication are separate. Adding a source
from an agent approves and attaches it to the draft but leaves it private; an owner publishes it in
Knowledge before customer channels can use it. Sources show last verified, review due, original
download and a keyword retrieval test. Customer-channel replies continue the existing conversation
without re-greeting and use only active, approved, attached, public sources. They do not mention
internal evidence, approved knowledge, or a knowledge base. Cited replies stay readable after the
customer-visible cleanup; withdrawn evidence still hides the message.
Installing a skill preserves its complete immutable package. Add the selected skill
and use Save changes to apply it. Owner review checks the exact package digest before execution. Website
publication permits enabled, reviewed server-curated instruction packages. Private or repository
skills and generic personal connection bindings remain unavailable to website visitors.
Owners can compare skill revisions and explicitly select an update or rollback within the same
publisher/source family. Disable and removal retain immutable history. Import never runs scripts.
Tool-directed versions can explicitly enable the existing isolated analysis capability to run reviewed
Python package entries through `skills_run` after activation. Script source reads are optional.
The package remains read-only, with bundled helpers and resources, no network, no credentials and
no dependency installation. Other languages remain unavailable. Execution receipts and generated
artifacts retain exact package/script digests and current withdrawal checks.
See [approved package execution](docs/source-boundary.md#customer-agent-configuration) for limits.
Connections includes custom MCP discovery/selection, native OpenAPI import, and shared Google,
Microsoft Calendar and HubSpot setup. Tools opens optional appointment setup without changing the agent program. Connect saves an
unsaved draft before navigation and preserves input if saving fails.
Rich harness configurations use developer/product fixtures. In the ordinary client,
Save changes validates the configuration and creates its immutable execution snapshot
in one transaction. No numbered-version action or selector is required. The collapsed
Configuration history control can load an earlier configuration into the editor;
Save changes applies it as a new snapshot after current permissions are validated.

New chat turns use the latest saved configuration, including in existing conversations.
Accepted turns retain their own settings. Retry recovers the original task and snapshot,
even if a save happened after its submission. Permission reductions revoke affected old
grants immediately. Changes expanding permissions or affecting live customer channels
require confirmation. Invalid channel configurations roll back the entire save. Website
URLs, visitor sessions, Inbox ownership and history remain stable.

Connection setup can persist an incomplete draft while authorization is in progress.
Save changes applies the completed configuration. Product and evaluation contracts
retain explicit snapshot IDs. Existing scheduled workflows retain their separately
authorized configuration; creating a new schedule uses the latest saved configuration.

Conversation history comes from authorized server records and survives cleared
browser storage. New chat starts a separate conversation; unresolved admission must
be retried with its original request key first. Ordinary navigation does not cancel
accepted work. The initial composer accepts text, with Enter to send and Shift+Enter
for a new line. File imports remain in Knowledge.

Tasks lists authorized root work and links to its conversation or report review.
Inline progress, sources, files and exact report decisions use the same task APIs as
the standalone task page. Refresh conversation, window focus and visibility return
revalidate history against current policy. Older messages and events load in bounded
pages. Settings exposes actual account/workspace identity and persisted appearance.
For new configurations, the shared history protocol can discover permitted artifact metadata in
cursor pages and read exact text artifacts even when an unrelated withdrawn source makes the old
transcript unavailable. Metadata discovery supplies no full source passage. The task view's initial
artifact list remains capped at 100; model recovery has its separate paged path.

Desktop uses separate navigation, agent/history and chat panes. Tablet collapses
global navigation; mobile exposes accessible navigation/history drawers and keeps the
composer within the viewport.


## Connect business providers

Google Calendar, Microsoft 365 Calendar and HubSpot Contacts use the same owner-managed
connection flow. Configure each provider's registered OAuth client and callback, plus the
encrypted connection keyring. Missing configuration keeps that provider unavailable. See
[native business providers](docs/mcp-integration.md#native-business-providers) for exact variables,
permissions, supported actions and recovery rules.

In **Connections**, choose an account and actions. Calendar connections require a writable
calendar and explicit customer-service sharing before a calendar policy can be selected in
agent settings. Choose availability only or also allow bookings. Google and Microsoft use the
same booking workflow and exact confirmation for writes.

HubSpot supports exact-email lookup for staff and confirmed contact intake. An owner must
explicitly allow customer intake and add only the intake action to a customer-deployed agent.
Website cards and messaging buttons collect exact customer confirmation. Customer agents cannot
look up contact records. Customer responses contain an intake outcome,
not the provider contact ID or existing private record fields.

Focused checks use signed OAuth fixtures, isolated databases and controlled provider servers.
Live account registration, consent, reconnect acceptance and model evaluations remain owner-run.

## Customer channels

In **Connections → Customer channels**, connect an account, choose its asset and bind an
existing saved agent. WhatsApp defaults to embedded signup; manual token setup is advanced.
Telegram checks the bot and asks before replacing an existing webhook. Facebook and Instagram
use explicit account selection. One agent can serve several authorized channels.

The operator configures the existing credential vault and a reachable HTTPS callback origin
in `AGENTS_CHANNEL_WEBHOOK_ORIGIN`. Meta profiles are private server records in
`AGENTS_META_CHANNEL_PROFILES`, validated by `metaSetupProfileSchema`. Supply the reviewed app
ID/secret, verification secret, API version, scopes and subscribed fields. WhatsApp also needs
its embedded configuration ID. OAuth redirect URI is the application origin followed by
`/app/connections`. Never put app secrets in browser configuration or commit environment files.
For direct Instagram Login, set `humanAgentApproved` only after Meta has approved the app's
Human Agent permission. Changing this profile requires reconnecting the affected channel. The
catalogue shows setup unavailable when these prerequisites are absent.

| Channel | Customer input | Staff output | Important boundary |
| --- | --- | --- | --- |
| Website | Text and existing booking decisions | Text | Origin/session checks; optional files/speech are unavailable. |
| WhatsApp | Text/captions; private media references | Text, supported received-media replies, approved text templates | Standard24h window; out-of-window templates require recorded opt-in and current approval. |
| Telegram | Text/captions, media, rejected unsupported callbacks | Text and supported received-media replies | Bot/chat identity; acceptance does not prove delivery/read. |
| Messenger | Text, attachments, native receipts | Text and supported received-media replies | Standard reply window; no inferred human-policy exemption. |
| Instagram | DMs, attachments, available native receipts | Text and received image/audio/video replies through approved CDN URLs | Direct and Page-linked modes stay distinct; an approved direct-Instagram profile permits text-only human replies with `HUMAN_AGENT` up to seven days; documents/reusable IDs are unsupported. |

Media-only inputs request staff assistance; no transcription or image understanding is implied.
Staff downloads use authenticated, bounded private routes. Replying with an attachment reuses an
authorized attachment already received in that conversation. New arbitrary file uploads, media
templates/buttons remain unsupported. The direct-Instagram `HUMAN_AGENT` tag is restricted to an
assigned human replying to the active customer inquiry, with approved permission and a verified
customer message inside the seven-day provider window. It is never used for automated waiting or
status messages, Page-linked Instagram or Messenger. WhatsApp still requires an approved opted-in
template outside its 24-hour window. Direct-Instagram refresh is disabled unless the operator
explicitly reviews and enables its profile.

Inbox supports assignment, takeover, human reply, resolution and explicit return. Ownership and
credential checks apply immediately before dispatch. An unknown delivery is never automatically
resent: the assigned human can review it and continue later messages while retaining uncertainty.
A failed multipart send suppresses its remaining parts. Check connection health after permission
or subscription loss. Setup uncertainty requires explicit native-state reconciliation; elapsed
time alone never proves success. Quarantined ingress is visible in connection details and can be
retried deliberately after correcting the displayed failure. Repeated ingress retains its identity.

### Public comments

Facebook Page and Instagram comments are public interaction records, not private conversations.
Connect a Page or Instagram professional account, then open **Agent → Inbox → Comments**. Each
agent sees only comments on assets routed to it. Comments are deduplicated by provider comment ID,
kept current across edits and retained when a comment is deleted. The agent drafts from public post
and comment context only; it has no knowledge tools, memory, customer records or Growth business
data in this path. A member with `comments.reply` reviews and sends the reply. Sending is idempotent
per request key, and an unknown provider outcome is never retried automatically.

Enable the subscriptions in `AGENTS_META_CHANNEL_PROFILES`:

- Facebook Page: add `feed` to `subscribedFields` and grant `pages_manage_engagement`.
- Instagram: add `comments` to `subscribedFields` and grant the reviewed Instagram comment
  permission for the selected login mode.

Existing connections created before these fields were added show **Messages only · reconnect to
enable comments** in Agent → Deploy and must be reconnected. Growth-managed connections forward
comment events and reviewed replies through Growth's signed grant bridge when the connection has
comment access. The reply state remains in the agent's comment queue. A Growth admin can create a
dedicated customer-service agent for a connected Page or Instagram account from Inbox → Connect
agent; the agent is created in the linked Agents workspace with its own name and instructions.
Unlinking revokes the route and keeps the agent and its history.

Each agent has a comment reply policy: **Draft only**, **Shadow** or **Automatic**. Automatic
replies are off by default and require `comments.auto_reply`. The agent sends only comments that
match the configured intents, contain no link, stay under the length limit and avoid sensitive
topics such as refunds, complaints, legal, medical, account, payment, order-specific, abuse or
threats. Everything else becomes a draft for review. Shadow mode records the reply it would send
without posting it. The policy also sets an hourly automatic reply limit. Ads, mentions, tags and
hiding remain outside this capability.

### Business workflows

Behaviour → Tools → Workflows enables versioned playbooks per agent. **After-hours support**
selects `after-hours-assistance@1`; new and existing configurations default to no selected
procedures. The same agent discovers and loads its authorized playbook, then uses validated
support tools. Workflows do not grant permissions or replace the ordinary model/tool loop.

For opted-in customer agents, an after-hours human request is recorded independently from
conversation ownership. The agent can continue helping until staff takes over or the customer
chooses human-only support. Optional contact preferences do not gate the request and do not
initiate calls or email. Inbox shows request details and a **Human support requested** filter.
Backend hours facts and native effect receipts determine progress, not model checklist claims.

Schemas116/117 add procedure instances/commands and human-assistance requests. The current
`product-capabilities-v15` / `AgentsBusinessRunV25` runtime identity stays unchanged. Deployment
and rollback remain joint owner steps; implementation does not establish production rollout.
See [Business workflows](docs/operations/business-procedures.md) for contracts, authority,
receipt rules and operation. The older ownership-changing handoff behavior below remains for
configurations using those tools without the selected procedure.

### Support waiting and staff alerts

Enabling Human support asks for support hours and an editable timezone. Requests use the workspace
Inbox; outside-hours replies, staff alerts and bounded waiting updates use product defaults.

New customer-support configurations give the agent a structured handoff tool. It can record a
reason and brief for authorized Inbox staff. The original handoff tool remains available to
previously published configurations. New configurations permit one agent-written acknowledgement
after the request commits. If it cannot be published within five seconds, a factual receipt is
used. A takeover, resolution, return or loss of authorization can suppress a pending receipt.
The brief is not shown to the customer.

Staff can mark themselves Available or Away in the Inbox. Availability is advisory and expires
after two minutes unless the visible Inbox renews it. The agent can check aggregate availability
and the next configured opening; unknown availability is not a promise of a response.

Under the older ownership-changing handoff path, while a conversation is waiting for a person, the agent may answer a question about the request
using current support facts. It cannot use business tools in this turn and is instructed not to reply
to ordinary additional details. The platform permits one active status turn per episode and at most
three in five minutes. Further messages still reach Inbox staff. For a first-contact attachment
handoff, the first eligible status turn creates an execution conversation scoped to that customer and
channel. It uses the same bounded status-only authority; it does not grant business tools.

An accepted handoff creates a durable waiting episode and a native Inbox alert for each currently
authorized workspace member. Evaluation conversations alert only their trial owner. Alert reads
and acknowledgement require current membership and the original recipient. Acknowledgement
records the staff action; it does not establish that a customer received a reply.

An attachment-only or unsupported inbound message also starts a handoff, receipt and waiting
episode without creating an agent task. Its episode is bound to the original inbound message.
An uncertain appointment outcome can also request support. The customer receives a factual
uncertainty notice and Inbox staff see a booking-specific brief. Recovery checks the existing
provider operation; it does not create another appointment.

For an uncertain reviewed HubSpot contact save, the worker recovers the original operation and
adds a staff-only Inbox notice. While the handoff and channel remain authorized, it can also send
one factual customer update about the uncertain save. This update has its own receipt; the original
handoff receipt stays intact and the provider write is never repeated. A matching contact check,
takeover or loss of authority suppresses a queued update.
The connected account owner can run a read-only check in Inbox. A match confirms only the current
contact details; a missing or unavailable result remains uncertain. The original write and notice
remain unchanged, and there is no dismissal action.

The worker registers `AgentsSupportWaitingV1` with Restate and dispatches the PostgreSQL waiting
outbox. Product defaults permit customer waiting notices after 5 and 15 minutes and staff reminders
after 10 and 30 minutes. Each kind is limited to two stages. These thresholds are reminder policy,
not a promised response time. After downtime, one notice covers the latest elapsed stage. Configured
support hours defer updates to the next opening in the published timezone; missing hours remain
unknown. The initial handoff alert is immediate regardless of hours.

Assignment, takeover and unassignment preserve the waiting episode. An actual human reply,
resolution, return to the agent, a superseding handoff or channel revocation stops later waiting
work. Removing the published human-support capability also stops agent-initiated waiting work.
Customer notices use a separate
receipt and current ownership generation. They do not grant the agent ordinary replying or business
tool authority during human ownership. Provider delivery applies the existing connection,
messaging-window and permission checks; a canonical notice is not proof of provider delivery.

Support lifecycle facts use the registered `agent.support.lifecycle@1` event and the existing
Agents Analytics outbox. `agent.support.lifecycle_events@1` counts committed requests,
acknowledgements, waiting updates, first overdue events, staff alerts, first human replies and
customer-notification outcomes. `agent.support.response_time_ms@1` measures request-to-acknowledgement
and request-to-first-human-reply time. Metrics use bounded agent, version, channel, action and outcome
dimensions; evaluation trials are excluded. Event attributes and metric dimensions contain no
customer, conversation, message, staff or contact identifiers, emails, summaries or message bodies.
If the optional Agents Analytics publisher is not configured, events remain in the existing outbox.
Deploy the Analytics registry before an Agents artifact that emits this contract. No Agents database
migration or Collector configuration change is required.

Native alerts use `GET /api/organizations/:organizationId/inbox-alerts` and
`POST /api/organizations/:organizationId/inbox-alerts/:alertId/acknowledge`. They do not send staff
email, push notifications or third-party messages. Waiting failures use the structured
`support_waiting_publisher_error` event and `SUPPORT_WAITING_DISPATCH_FAILED` code without message
bodies. Inspect `support_waiting` dispatch/completion records and `support_waiting_notices` receipt
states before retrying. Apply schema084 through schema088 before starting matching API and worker
artifacts. Register `AgentsSupportWaitingV1`, `AgentsHandoffReceiptV1` and
`AgentsBusinessRunV22` with Restate. Inspect `pending_handoff_receipts` and the bounded
`handoff_receipt_publisher_error` log when an acknowledgement does not appear. To stop future effects, remove Human support
from the published agent configuration or pause its channel. Pause the channel to stop
attachment-triggered waiting work. Keep accepted receipts and unknown
provider deliveries for reconciliation; never resend an unknown effect during rollback.

### Website reply notifications

Website visitors can confirm an email address for notifications about human replies. Configure
`AGENTS_FOLLOWUP_RESEND_API_KEY` and `AGENTS_FOLLOWUP_EMAIL_SENDER` on both API and worker, using
an Agents-owned verified Resend sender. API and worker must use the same `AGENTS_PUBLIC_URL`.
Apply schema085 before either service starts and register the worker's `AgentsCustomerFollowupV1`
workflow with Restate. New signup requires a matching worker heartbeat observed within 45 seconds
and a currently registered workflow. Support hours do not establish notification readiness.

The website offers notifications only when this capability is available. Verification uses an
emailed, one-use code tied to the exact conversation and preference revision. A human reply
enqueues one notification per message and preference revision. Visible-message read receipts
suppress pending notifications. Resend acceptance is stored as `accepted`, not delivered or read.
Rejected and unknown notification outcomes remain visible to authorized Inbox staff.

The email contains a 30-minute one-use return link with its secret in the fragment. Exchange
requires a valid same-deployment website session and grants access only to that conversation.
Returning after staff explicitly returns control to the agent retains the execution conversation while
checking the new session's scoped access. Evidence inheritance rechecks both session lineages,
source policy and original grants. A shared email address does not authorize another customer.
Revoking or changing the preference invalidates recovered-session access and future effects.

The dispatcher never retries an unknown email send. A replay encountering a fresh send claim
waits; a claim older than 60 seconds becomes `unknown` without another provider request. Inspect
`customer_followup_notifications` and the bounded `customer_followup_publisher_error` log before
reconciliation. Removing sender configuration disables new signup and notification admission;
existing preference reads, opt-out and issued return links remain available. Pausing the website
or revoking the preference stops its future access. Retain accepted/unknown receipts on rollback.

The controlled `customer-followup-journey.test.ts` verifies API authorization, address verification,
one human reply notification through a local HTTP mailbox, scoped return and revocation without
model inference. `customer-return-lineage.test.ts` verifies admission/evidence isolation, source
withdrawal and claim recovery. Provider delivery, real inbox acceptance and model behavior remain
owner-run. Unrestricted pending-support agent turns remain unavailable.

Website settings provide install/share links, pause and **Customize widget**. The recovered Growth
appearance editor includes a live preview, custom colour, title/greeting/avatar, position, window
and launcher dimensions, corner radius, screen offset, suggested messages and branding visibility.
The same editor is available in Chat widget. The embedded widget retains current Agents
sessions, canonical Inbox messages and confirmed booking/intake flows. A sent message appears immediately and is reconciled with the saved message; uncertain sends retain their retry key. Visitors can start and
switch conversations in the same browser tab. Each conversation has its own visitor session and
pending message; the list is stored in that tab's session storage. An expired session cannot be
reopened without authorized return access. Pause
stops new grants and publication; resuming preserves the URL and conversation identity. Saved
agent settings create background snapshots and apply to future turns. Existing accepted tasks
retain their own configuration and executable release.

Current setup applies schemas through117 with the matching schema digest. Fresh publications use
`product-capabilities-v15` / `AgentsBusinessRunV25`; the channel-era V11/V21 and subsequent V12–V14
registrations remain separate for their accepted work. Fresh setup uses the normal command below;
starting the app never silently upgrades an existing database. The explicit setup command accepts
only recognized preceding schema digests for its additive upgrade. Stop new admissions before an
operator-controlled local schema application. Retain old executable releases for any
accepted work; do not replay an old journal through the new worker. To disable a channel,
disconnect its binding and remove only owned provider subscriptions. Already accepted or unknown
provider effects are retained and cannot be undone by local rollback.

Channel metrics use the existing OTLP configuration: `agents.channels.connections`,
`agents.channels.ingress`, `agents.channels.delivery` and `agents.channels.oldest_pending_ms`.
Labels contain bounded channel/state values. Private receipt IDs correlate with canonical task,
message and delivery records; message bodies, provider locators and secrets are excluded from
telemetry. No hosted collector, dashboard, retention change or production-scale qualification is
claimed by this local implementation.

The owner runs evaluation and live account acceptance. Use the existing
[Harbor adapter instructions](evaluation-adapters/harbor/README.md#isolated-messaging-trials)
and its five channel case manifests. Receipt fixtures cover accepted, rejected and lost-ACK
transport; setup/reconnect and staff-driven cases have separate stated prerequisites. Existing
purpose-specific graders still judge knowledge, handoff and booking outcomes. No evaluation or
live-provider result is implied by installed fixtures or deterministic engineering checks.

## Verify

From the repository root:

```sh
pnpm build:shared
pnpm --dir products/agents/api typecheck
pnpm --dir products/agents/api test
pnpm --dir products/agents/api test:runtime
pnpm verify:boundaries
```

The UI CI suite builds the interface and runs the existing public entry, chat and
model-provider browser tests with controlled API responses:

```sh
pnpm --filter @kasitek/agent-platform build
pnpm --filter @kasitek/agent-platform exec playwright install --with-deps chromium
pnpm --filter @kasitek/agent-platform test:ci
```

It starts its own preview server on port 3199. It does not call model providers,
run agent evaluations or verify live backend execution. Browser failure traces
and screenshots are uploaded by CI. The Agents source job uses the pinned
PostgreSQL/pgvector image documented above so fresh schema creation can install
the required `vector` extension.

PostgreSQL integration suites require `AGENTS_TEST_DATABASE_URL` pointing to a
separate disposable test server with permission to create databases. They create
and drop uniquely named test databases. The business suite also starts its own
Restate container and uses deterministic provider responses. These checks do not
prove a real model reply or the complete browser journey.

Run these suites on Node 24. The isolated MCP adapter starts a child process with
`--jitless`, which disables WebAssembly. Node 23's built-in undici requires
WebAssembly to load its HTTP parser, so MCP discovery fails with
`ADAPTER_RESOURCE_LIMIT` before any request is sent.

Verify real private storage and memory against disposable PostgreSQL and MinIO:

```sh
bash infra/agents-runtime/verify-storage.sh
```

For the live harness browser journey, leave ordinary local services running. The
fixture starts its own UI, API, worker and Restate on available ports. Set
`AGENTS_BROWSER_FIXTURE_DATABASE_URL` in your shell to a disposable PostgreSQL
administrator connection. From `products/agents/api`, run:

```sh
AGENTS_HARNESS_LIVE=1 AGENTS_BROWSER_REAL_MODEL=1 \
  node --env-file-if-exists=.env --import tsx test/browser-fixture.ts
```

This uses the approved free-model key from the local environment. It creates its
own database, UI, API, worker, Restate and browser session, and
cleans its owned resources. It verifies reviewed memory, a pinned skill,
contextual follow-up, a new conversation, and a real `memory.search` operation.
Run the complete delegation/analysis journey with the same disposable database,
free-model prerequisites, using `AGENTS_ADVANCED_LIVE=1` in place of
`AGENTS_HARNESS_LIVE=1`. It starts owned MinIO storage and a separate reaper,
checks two real specialist tasks, and verifies a downloaded analysis report.

For scheduled report review and delivery, build the API first, then run:

```sh
pnpm --filter @kasitek/agents build
AGENTS_SCHEDULE_LIVE=1 AGENTS_BROWSER_REAL_MODEL=1 \
  node --env-file-if-exists=.env --import tsx test/browser-fixture.ts
```

Use the same disposable PostgreSQL prerequisite. This mode
starts a compiled worker, private Restate instance, MinIO, gVisor, and a separate
authenticated receiver. It restarts the worker while review is pending, then
interrupts the sender after the receiver has persisted the approved report. It
checks the original artifact, two specialist tasks, one delivery POST, and receipt
recovery through a real status request. The receiver never contacts real people.
The runtime cache and MinIO binary prerequisites are the same as the advanced
journey (`AGENTS_TEST_MINIO_BINARY` can select the local MinIO executable).

Identity is seeded for these fixtures. Real OIDC is checked separately:

```sh
bash infra/agents-runtime/verify-identity.sh
```

[Runtime setup and recovery limits](../../infra/agents-runtime/README.md) cover
pinned versions, worker signatures, duplicate delivery, cancellation, storage, and
retention. Local checks do not establish production deployment readiness.

## Verify connected knowledge

The ordinary backend suite uses explicit protocol/model/storage fixtures where
noted. It never turns on paid provider calls:

```sh
pnpm --filter @kasitek/agents exec vitest run --maxWorkers=1
```

Actual document, local embedding, PostgreSQL/pgvector, private MinIO and compiled
worker checks are opt-in. In `api/`, load your approved local configuration and
point `AGENTS_TEST_DATABASE_URL` at an owned disposable-database-capable server:

```sh
AGENTS_INGESTION_LIVE=1 AGENTS_INGESTION_FREE_MODEL=1 \
  node --env-file-if-exists=.env node_modules/vitest/vitest.mjs run \
  test/platform-ingestion-live.test.ts --maxWorkers=1
```

The fixture expects private MinIO at port 19000 with the explicit test credentials
in its source. It creates and deletes its own bucket/database/Restate/worker. It
checks PDF tail evidence, private candidates, duplicate admission, worker SIGKILL
recovery and a real free-model website FAQ. No external connector is mocked into
that free-model proof. `AGENTS_INGESTION_BROWSER=1` additionally requires the local
Vite fixture on port 3113 and drives import, preview, approval and withdrawal.

The optional keyed GitHub check requires a separately approved fine-grained read-only PAT
in `AGENTS_GITHUB_ACCEPTANCE_TOKEN` and its actual finite ISO expiry in
`AGENTS_GITHUB_ACCEPTANCE_EXPIRES_AT`. It reads the default approved public
`github/github-mcp-server` repository; the test header lists explicit overrides.
Never put the token in a command argument or chat. From `api/`:

```sh
AGENTS_GITHUB_LIVE=1 node --env-file-if-exists=.env \
  node_modules/vitest/vitest.mjs run test/github-live-acceptance.test.ts --maxWorkers=1
```

That check uses fixed official native/hosted-MCP endpoints, records negotiated
protocol/schema hashes and has no model calls. A skipped check is not provider
acceptance. The scheduled knowledge journey has passed with the free model, two
specialists, gVisor analysis, exact report review and delivery recovery across two
worker restarts. Public repository acceptance uses anonymous native GitHub and DeepWiki MCP reads;
it requires no provider key. Keyed GitHub and Stash acceptance are separate opt-in checks.

The combined provider journey is a separate opt-in path. It requires the same
approved GitHub configuration, `OPENROUTER_API_KEY`, an owned fixture database in
`AGENTS_BROWSER_FIXTURE_DATABASE_URL`, the prepared gVisor/document runtimes and
private MinIO fixture. Build the API first; the fixture starts its own UI. From the
repository root:

```sh
AGENTS_GITHUB_JOURNEY=1 AGENTS_SCHEDULE_LIVE=1 AGENTS_BROWSER_REAL_MODEL=1 \
  node --env-file=products/agents/api/.env \
  --import ./products/agents/api/node_modules/tsx/dist/loader.mjs \
  products/agents/api/test/browser-fixture.ts
```

This mode uses matching compiled API/worker adapters. It combines imported source
revisions with native and official hosted-MCP reads in two specialists, then
checks isolated analysis, a dated report with explicit gaps, factual quotes, exact
citations, review and delivery recovery. Expected public text must fit a
16–200 character quote from the actual file. The fixture also
checks a worker restart after completed connected reads. The provider mode stops
before resource allocation when its approved credential or expiry is missing.
Preparing this path does not establish live-provider acceptance; that proof remains
pending until the configured journey exits successfully against GitHub.


For the public repository journey, build the API and
provide an owned disposable PostgreSQL fixture through
`AGENTS_BROWSER_FIXTURE_STATE_PATH` or `AGENTS_BROWSER_FIXTURE_DATABASE_URL`. The
prepared document and analysis runtimes and local MinIO binary are required. From
the repository root:

```sh
AGENTS_PUBLIC_REPOSITORY_JOURNEY=1 AGENTS_SCHEDULE_LIVE=1 AGENTS_BROWSER_REAL_MODEL=1 \
  node --env-file=products/agents/api/.env \
  --import ./products/agents/api/node_modules/tsx/dist/loader.mjs \
  products/agents/api/test/browser-fixture.ts
```

The default approved public repository is `modelcontextprotocol/typescript-sdk`, ref `main`, file
`README.md`. The native specialist reads an issued immutable file handle. The MCP
specialist reads its DeepWiki documentation structure. Each has a distinct imported
source and tool scope. The coordinator has no direct connected tools; its explicit
specialist selections supply the aggregate grant and version pins. The fixture
verifies exact evidence quotes, a dated report
with explicit gaps, isolated analysis, completed-read replay after restart and
reviewed delivery recovery. It uses the approved free model and no provider token.

For private Stash acceptance, use `AGENTS_STASH_JOURNEY=1` with the same schedule live
and model flags. Supply `STASH_AGENT_KEY`, the explicitly approved project note or
idea ID in `AGENTS_STASH_ACCEPTANCE_ITEM_ID`, and an exact first-passage quote in
`AGENTS_STASH_ACCEPTANCE_EXPECT`. The two specialists use `get_item` and
`read_project_document` respectively. Stash credentials stay in protected local
configuration, never command arguments, model context or browser state.

## Local website crawler

The optional Firecrawl provider has a pinned local stack in
[`infra/firecrawl/`](../../infra/firecrawl/README.md). Its server-side adapter supports local
Firecrawl and Firecrawl Cloud through the same v2 scrape, crawl, status and cancellation calls.

Configure the Agents API's private `.env` with:

```dotenv
AGENTS_FIRECRAWL_URL=http://127.0.0.1:3002
AGENTS_FIRECRAWL_API_KEY=
AGENTS_FIRECRAWL_TIMEOUT_MS=60000
```

Run `pnpm --filter @kasitek/agents verify:firecrawl` from the repository root to verify a
Markdown scrape of `https://example.com`. The command prints a character count, not the page
body or credential. It does not invoke a model. An optional URL argument changes the target.

To use Cloud, change `AGENTS_FIRECRAWL_URL` to `https://api.firecrawl.dev` and set
`AGENTS_FIRECRAWL_API_KEY` to a private Cloud key. The same command and adapter apply; Cloud
requests use the account's credits. There is no automatic fallback between providers. Drain outstanding crawl jobs before switching;
job identifiers and stored results belong to the original instance. The transport accepts at most
10 MiB of JSON per response, matching the existing raw-source byte budget. Crawl page count and
depth are explicit caller options, not subscription limits imposed by this adapter.

Agent creation now uses guided customer-service setup: business, responsibilities, conditional
knowledge, channels, operating preferences and review/test. Website import appears when answering
questions or handling support is selected. Existing eligible agents expose the same import flow
under Training data → Import website. Enter a domain, wait for the crawl, select pages and
review their content, then import the selection. The existing isolated document pipeline prepares
a private candidate. Review it and choose **Approve and use** to attach it to the agent. Enable
**Allow use in public website replies** when the source may be used by website visitors.

Closing the dialog retains the draft and crawl. Reopen Import website to resume. Crawl progress
and cancellation survive API restarts. Uncertain external submissions fail explicitly; they are
not automatically repeated. The existing exact-URL importer remains separately available.
Automatic scheduled refresh is not implemented.


Guided setup saves progress after each forward step and resumes from the setup progress card on the agent menu.
Selecting enquiries exposes a native submission tool with the chosen fields. The customer confirms
exact details before a durable record is saved. Submitted enquiries appear in Inbox conversation
details. A CRM connection is not required; external export and Growth synchronization are deferred.

The Appointments step reuses service-calendar authorization and structured booking policies.
Selecting a policy configures actual booking tools. A responsibility checkbox alone never shares
an account, confirms an appointment or activates a channel. After testing, the Agent setup panel
opens each selected channel with the agent preselected. Website setup carries the business domain
into the existing widget editor and install-code flow. Messaging authorization preserves the
agent and return path. The panel reports current readiness, private knowledge restrictions,
connections needing attention and paused deployments.

Local schema setup applies supported additive schemas076–079 through the existing explicit
`pnpm --filter @kasitek/agents setup:db` command. Restart API and business worker afterwards.
Keep the configured database/environment for each service; do not run setup against another
product database. Revert application code or disable affected capabilities for rollback, retaining
schema files and submitted records. Purpose-specific owner acceptance cases and native enquiry
read/decision ports are in [the existing Harbor adapter](evaluation-adapters/harbor/README.md).

## Customers and follow-up

Open `/app/customers` for Enquiries and Contacts. Confirmed real website or messaging enquiries
appear once with their submitted details, source, permitted booking links and history. Staff can
claim or assign follow-up, set a due date, add internal notes and update status. Inbox's
**Manage enquiry** link opens the same record. Owners can correct contact details and explicitly
link records. Email/phone text never verifies identity or merges contacts.

Enquiry setup enables native enquiry submission, own-enquiry reading and exact-confirmed
amendment. Original submissions remain immutable. Behaviour → Tools separately enables staff
record search and follow-up updates for signed-in staff with explicit grants. Customer deployments
never receive those staff tools or internal notes. Due dates do not trigger outbound reminders.
Private operator tests and evaluation trials do not create ordinary customer records. Staff-tool
model acceptance uses an owner-controlled disposable organization, not access to ordinary records
from an evaluation trial. See [owner adapter cases](evaluation-adapters/harbor/README.md).

Apply explicit local schema setup and restart API/worker before testing. The
[API and recovery reference](docs/source-boundary.md#native-customer-records) documents routes,
command identity, revisions, schema078/079 and rollback. Growth linkage and external CRM
synchronization are excluded.
