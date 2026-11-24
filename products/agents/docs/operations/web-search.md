# Web search operations

Web search is an opt-in business-agent capability. It is read-only and returns cited public web results. It does not fetch arbitrary pages, hold browser sessions or carry customer credentials.

## Availability

- One capability for all business agents in an organization.
- Enabled per agent version; not automatically on.
- Gated by the billing feature `agents.feature.web_search` when billing enforcement is enabled.
- Metered through `web_search` and the plan limit `limit.web_search_monthly`.
- The provider is Tavily; the platform owns the key.
- Limits are five searches per task and the monthly organization allowance. There is no separate
  per-minute limiter; concurrent organization searches can briefly race the allowance check, with
  the billing meter as the accounting backstop.

## Configuration

Set `TAVILY_API_KEY` from the deployment secret store. Never commit it.

For deterministic tests and local development set `AGENTS_WEB_SEARCH_PROVIDER=fake`. The fake provider returns two fixed results and never contacts Tavily.

Billing uses the existing Agents enforcement switch `AGENTS_BILLING_ENFORCEMENT`. When enforcement is off, local tests and internal setups can search without a plan snapshot; production must enable it.

## Tool behaviour

`web.search` accepts:

- `query` (1–512 characters)
- `limit` (1–10, default 5)
- `freshness` (`day`, `week`, `month`, `year`)
- `domains` (up to 5 allowed domains)

It returns title, URL, snippet, published date, rank and a `W1`-style citation label. Labels continue across searches in the same task, so an answer citation maps to one stored source. Results are cached for 10 minutes per normalized query. A search is capped at 10 results; the default is 5. Cache hits are recorded as tool calls and result rows but are not metered as provider searches.

The agent must cite a returned label for every web-derived claim. The task view lists stored web sources under **Web sources**.

## Domain policy

An agent capability may set `allowedDomains` and `blockedDomains`. Explicitly requested domains outside the allow list, or inside the block list, are rejected with `WEB_SEARCH_DOMAIN_DENIED`. Results from blocked hosts are filtered before the model sees them.

## Plan catalog

The billing catalog defines the feature `agents.feature.web_search`, the meter `web_search` and
the limit `limit.web_search_monthly`. Paid Agents plans include the feature and the proposed
500-search allowance; the free plan has no feature and a zero limit. Seed or apply the catalog and
assign the plan before enabling billing enforcement, otherwise every organization is blocked.

## Usage

`GET /api/organizations/:organizationId/web-search/usage` returns the current calendar month:

- plan feature state, plan key and name;
- `searches` (provider calls), `toolCalls`, `cacheHits`, `cacheHitRate`;
- the monthly `limit` and `remaining` when billing enforcement is enabled;
- `periodStart` and `resetsAt`.

When billing enforcement is off, the endpoint reports `enabled: true` and a null limit so local
development can search. The agent Capabilities page shows the month's searches, reset date and
cache percentage for an agent with web search on.

## Stored records

- `web_search_usage`: organization, calendar month, provider searches, tool calls and cache hits.
- `web_search_results`: task, operation, query, provider, title, URL, snippet, published date, citation label and rank.

Queries and snippets are stored with the task for citations. Provider keys are never stored in either table.

## Observability

Each task-bound call emits one structured `web.search` event:

| Field | Meaning |
| --- | --- |
| `organizationId`, `rootTaskId`, `taskId`, `operationId` | Task identity |
| `provider` | `tavily` or `fake` |
| `outcome` | `success` or `failure` |
| `cacheHit` | Served from the ten-minute cache |
| `resultCount`, `truncated` | Result bounds |
| `durationMs` | Search duration |
| `failureCode` | `WEB_SEARCH_*`, `BILLING_*` or `WEB_SEARCH_FAILED` |

Events never include the query, snippets, URLs or the provider key. Metrics:

- `agents.web_search.attempts` by provider, outcome and cache hit;
- `agents.web_search.duration_ms`;
- `agents.web_search.result_count`;
- `agents.web_search.rejections` by failure code;
- `agents.web_search.monthly` native gauge by tenant and counter kind.

## Failure codes

| Code | Meaning |
| --- | --- |
| `WEB_SEARCH_UNAVAILABLE` | Provider is missing, unreachable or returned an invalid response |
| `WEB_SEARCH_RATE_LIMITED` | Provider rate limit; retry later |
| `WEB_SEARCH_DOMAIN_DENIED` | Requested domain violates the agent policy |
| `WEB_SEARCH_LIMIT` | The task reached its five-search limit, or the monthly plan allowance is used |
| `BILLING_UNAVAILABLE` | Billing enforcement is on but the billing service or account is unavailable |
| `BILLING_PLAN_REQUIRED` | The organization plan does not include `agents.feature.web_search` |

## Accepted use and provider retention

Search queries leave the platform and are processed by Tavily. Do not send credentials, customer
secrets or private customer records in a query. Tavily receives the query, domain filters and
freshness value; result retention and training terms follow the provider agreement, not the Agents
database. The platform stores only the returned title, URL, snippet, published date and citation
with the task. V1 does not fetch page bodies or authenticate to sites.

## Security

- Search text is untrusted data. It cannot add tools, change permissions or trigger side effects.
- Only public `http` and `https` result URLs are kept; URLs with embedded credentials are dropped.
- An answer citation such as `[W1]` must match a stored result for the task or the task fails with `CITATION_UNKNOWN`.
- No authenticated pages, cookies or secret-bearing URLs.
- No page fetch in v1. Page reading requires a separately reviewed `web.fetch` with SSRF and extraction controls.
- Do not log full queries or snippets by default.
- Treat provider output as potentially poisoned; keep existing action approvals and tool authority in force.

## Verification

- Deterministic suite: fake provider, domain policy, cache, citation labels, usage persistence, plan feature and limit.
- Live acceptance: `AGENTS_TAVILY_LIVE=1 TAVILY_API_KEY=... pnpm exec vitest run test/web-search-live.test.ts`.
- Run one search from an agent, confirm cited sources, the stored task sources and the usage endpoint.
- Do not print the key in test output or logs.
