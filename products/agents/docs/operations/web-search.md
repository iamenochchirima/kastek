# Web search operations

Web search is an opt-in business-agent capability. It is read-only and returns cited public web results. It does not fetch arbitrary pages, hold browser sessions or carry customer credentials.

## Availability

- One capability for all business agents in an organization.
- Enabled per agent version; not automatically on.
- Gated by the billing feature `web_search` when billing enforcement is enabled.
- Metered through `web_search` and the plan limit `limit.web_search_monthly`.
- The provider is Tavily; the platform owns the key.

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

It returns title, URL, snippet, published date, rank and a `W1`-style citation label. Results are cached for 10 minutes per normalized query. A search is capped at 10 results; the default is 5.

The agent must cite a returned label for every web-derived claim. The task view lists stored web sources under **Web sources**.

## Domain policy

An agent capability may set `allowedDomains` and `blockedDomains`. Explicitly requested domains outside the allow list, or inside the block list, are rejected with `WEB_SEARCH_DOMAIN_DENIED`. Results from blocked hosts are filtered before the model sees them.

## Stored records

- `web_search_usage`: organization and calendar month, search count.
- `web_search_results`: task, operation, query, provider, title, URL, snippet, published date, citation label and rank.

Queries and snippets are stored with the task for citations. Provider keys are never stored in either table.

## Failure codes

| Code | Meaning |
| --- | --- |
| `WEB_SEARCH_UNAVAILABLE` | Provider is missing, unreachable or returned an invalid response |
| `WEB_SEARCH_RATE_LIMITED` | Provider rate limit; retry later |
| `WEB_SEARCH_DOMAIN_DENIED` | Requested domain violates the agent policy |
| `BILLING_PLAN_REQUIRED` | The organization plan does not include `web_search` |
| `BILLING_LIMIT_REACHED` | The monthly search allowance is exhausted |

## Security

- Search text is untrusted data. It cannot add tools, change permissions or trigger side effects.
- No authenticated pages, cookies or secret-bearing URLs.
- No page fetch in v1. Page reading requires a separately reviewed `web.fetch` with SSRF and extraction controls.
- Do not log full queries or snippets by default.
- Treat provider output as potentially poisoned; keep existing action approvals and tool authority in force.

## Verification

- Deterministic suite: fake provider, domain policy, cache, citation labels, usage persistence, plan feature and limit.
- Live acceptance: set `TAVILY_API_KEY`, run one search from an agent, confirm cited sources and the stored task sources.
- Do not print the key in test output or logs.
