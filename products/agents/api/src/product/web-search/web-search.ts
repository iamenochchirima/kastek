import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { PlatformError } from "../../contracts/contracts";
import { agentsBillingClient } from "../billing/billing";
import { assertAgentsBillingFeature, assertAgentsBillingLimit } from "../billing/billing";
import { emitWebSearchEvent } from "../../observability/web-search-telemetry";

export type WebSearchFreshness = "day" | "week" | "month" | "year";
export interface WebSearchInput {
  query: string;
  limit?: number;
  freshness?: WebSearchFreshness;
  domains?: string[];
}
export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt: string | null;
  citation: string;
  rank: number;
}
export interface WebSearchOutput {
  query: string;
  provider: string;
  results: WebSearchResult[];
  truncated: boolean;
}
export interface RawSearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string | null;
}
export interface WebSearchProvider {
  readonly name: string;
  search(input: WebSearchInput, limit: number): Promise<RawSearchResult[]>;
}
export interface WebSearchContext {
  organizationId: string;
  rootTaskId: string;
  taskId: string;
  operationId: string;
}
export interface WebSearchPolicy {
  allowedDomains?: string[];
  blockedDomains?: string[];
}

const CACHE_TTL_MS = 10 * 60_000;
const CACHE_LIMIT = 100;
const TASK_SEARCH_LIMIT = 5;
const cache = new Map<string, { at: number; value: WebSearchOutput }>();

const freshnessDays: Record<WebSearchFreshness, number> = { day: 1, week: 7, month: 30, year: 365 };

function domainMatches(host: string, domain: string) {
  const normalized = domain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^\./, "");
  return host === normalized || host.endsWith(`.${normalized}`);
}
function cleanTitle(value: unknown) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
}
function cleanSnippet(value: unknown) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 1200);
}
function publicUrl(value: unknown): URL | null {
  try {
    const url = new URL(String(value));
    if (url.username || url.password || url.href.length > 2048) return null;
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** Normalize provider output, deduplicate URLs, bound results and attach stable citation labels. */
export class WebSearchService {
  constructor(readonly pool: Pool, readonly provider: WebSearchProvider) {}

  async search(input: WebSearchInput, context?: WebSearchContext, policy: WebSearchPolicy = {}): Promise<WebSearchOutput> {
    const started = Date.now();
    let cacheHit = false;
    try {
      const query = input.query.trim(), limit = input.limit ?? 5;
      const requested = (input.domains ?? []).map((domain) => domain.toLowerCase());
      const blocked = (domain: string) => (policy.blockedDomains ?? []).some((value) => domainMatches(domain, value));
      const allowed = (domain: string) => !policy.allowedDomains?.length || policy.allowedDomains.some((value) => domainMatches(domain, value));
      if (requested.some(blocked) || requested.some((domain) => !allowed(domain))) {
        throw new PlatformError("WEB_SEARCH_DOMAIN_DENIED", 403, "That domain is not allowed for web search");
      }
      const domains = requested.length ? requested : policy.allowedDomains;
      const key = JSON.stringify([this.provider.name, query.toLowerCase(), limit, input.freshness ?? null, domains ?? [], policy.blockedDomains ?? []]);
      if (context) {
        const taskSearches = Number((await this.pool.query("SELECT count(*)::int AS count FROM agents_platform.operations WHERE task_id=$1 AND name='web.search'", [context.taskId])).rows[0]?.count ?? 0);
        if (taskSearches > TASK_SEARCH_LIMIT) throw new PlatformError("WEB_SEARCH_LIMIT", 429, "This task reached its web search limit");
        try {
          await assertAgentsBillingFeature(this.pool, context.organizationId, "agents.feature.web_search");
        } catch (error) {
          if (error instanceof PlatformError && error.code === "BILLING_PLAN_REQUIRED")
            throw new PlatformError("BILLING_PLAN_REQUIRED", 403, "Web search is not included in the current plan. Upgrade the plan to enable it.");
          throw error;
        }
      }
      const cached = cache.get(key);
      if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        cacheHit = true;
        const output = context ? await this.taskLabels(cached.value, context) : cached.value;
        if (context) await this.persist(output, context, true);
        this.emit(context, output, "success", Date.now() - started);
        return output;
      }

      if (context) {
        const usage = (await this.pool.query("SELECT searches FROM agents_platform.web_search_usage WHERE organization_id=$1 AND period_start=date_trunc('month',now())::date", [context.organizationId])).rows[0]?.searches ?? 0;
        try {
          await assertAgentsBillingLimit(this.pool, context.organizationId, "limit.web_search_monthly", Number(usage), 1);
        } catch (error) {
          if (error instanceof PlatformError && error.code === "BILLING_LIMIT_REACHED")
            throw new PlatformError("WEB_SEARCH_LIMIT", 429, "The monthly web search allowance is used. Upgrade the plan or wait for the next billing period.");
          throw error;
        }
      }
      const raw = await this.provider.search({ ...input, query, ...(domains?.length ? { domains } : {}) }, limit);
      const seen = new Set<string>(), results: WebSearchResult[] = [];
      for (const item of raw) {
        const url = publicUrl(item.url);
        if (!url || seen.has(url.href)) continue;
        if (!allowed(url.hostname) || blocked(url.hostname)) continue;
        const title = cleanTitle(item.title), snippet = cleanSnippet(item.snippet);
        if (!title) continue;
        seen.add(url.href);
        results.push({ title, url: url.href, snippet, publishedAt: item.publishedAt ?? null,
          citation: `W${results.length + 1}`, rank: results.length + 1 });
        if (results.length >= limit) break;
      }
      const value: WebSearchOutput = { query, provider: this.provider.name, results, truncated: raw.length > limit };
      cache.set(key, { at: Date.now(), value });
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      const output = context ? await this.taskLabels(value, context) : value;
      if (context) await this.persist(output, context, false);
      this.emit(context, output, "success", Date.now() - started);
      return output;
    } catch (error) {
      this.emit(context, { query: "", provider: this.provider.name, results: [], truncated: false }, "failure", Date.now() - started,
        error instanceof PlatformError ? error.code : "WEB_SEARCH_FAILED", cacheHit);
      throw error;
    }
  }

  /** Citation labels stay unique within a task so a later search cannot reuse an earlier W label. */
  private async taskLabels(value: WebSearchOutput, context: WebSearchContext): Promise<WebSearchOutput> {
    const used = Number((await this.pool.query(`SELECT coalesce(max(substring(citation_label from 2)::int),0)::int AS used
      FROM agents_platform.web_search_results WHERE task_id=$1 AND operation_id<>$2`, [context.taskId, context.operationId])).rows[0]?.used ?? 0);
    if (!used) return value;
    return { ...value, results: value.results.map((result, index) => ({ ...result, citation: `W${used + index + 1}` })) };
  }

  private emit(context: WebSearchContext | undefined, value: WebSearchOutput, outcome: "success" | "failure",
    durationMs: number, failureCode?: string, cacheHit = false) {
    if (!context) return;
    try {
      emitWebSearchEvent({ event: "web.search", organizationId: context.organizationId, rootTaskId: context.rootTaskId,
        taskId: context.taskId, operationId: context.operationId, provider: value.provider, outcome, cacheHit,
        resultCount: value.results.length, truncated: value.truncated, durationMs, ...(failureCode ? { failureCode } : {}) });
    } catch { /* Telemetry cannot change the search result. */ }
  }

  private async persist(value: WebSearchOutput, context: WebSearchContext, cacheHit: boolean) {
    if (value.results.length) {
      for (const result of value.results) {
        await this.pool.query(`INSERT INTO agents_platform.web_search_results
          (id,organization_id,root_task_id,task_id,operation_id,query,provider,title,url,snippet,published_at,citation_label,rank)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(task_id,operation_id,citation_label) DO NOTHING`,
          [randomUUID(), context.organizationId, context.rootTaskId, context.taskId, context.operationId, value.query, value.provider,
            result.title, result.url, result.snippet, result.publishedAt, result.citation, result.rank]);
      }
    }
    const usage = (await this.pool.query(`INSERT INTO agents_platform.web_search_usage(organization_id,period_start,searches,tool_calls,cache_hits)
      VALUES($1,date_trunc('month',now())::date,$2,1,$3) ON CONFLICT(organization_id,period_start)
      DO UPDATE SET searches=agents_platform.web_search_usage.searches+$2,
        tool_calls=agents_platform.web_search_usage.tool_calls+1,
        cache_hits=agents_platform.web_search_usage.cache_hits+$3 RETURNING searches`,
      [context.organizationId, cacheHit ? 0 : 1, cacheHit ? 1 : 0])).rows[0];
    if (cacheHit) return;
    const client = agentsBillingClient();
    if (client) {
      try {
        await client.usage({ tenantId: context.organizationId, meterKey: "web_search", quantity: "1", sourceType: "agent_web_search",
          sourceId: context.operationId, idempotencyKey: `agents:web-search:${context.operationId}`,
          metadata: { provider: value.provider, results: value.results.length, searches: String(usage?.searches ?? 1) } });
      } catch {
        console.error(JSON.stringify({ service: "agents-web-search", event: "usage_forward_failed", organizationId: context.organizationId }));
      }
    }
  }
}

export class TavilyWebSearchProvider implements WebSearchProvider {
  readonly name = "tavily";
  constructor(readonly apiKey: string, readonly request: typeof fetch = fetch, readonly endpoint = "https://api.tavily.com/search") {}

  async search(input: WebSearchInput, limit: number): Promise<RawSearchResult[]> {
    const days = input.freshness ? freshnessDays[input.freshness] : undefined;
    let response: Response;
    try {
      response = await this.request(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: this.apiKey, query: input.query, max_results: limit, search_depth: "basic",
          include_answer: false, include_raw_content: false,
          ...(input.domains?.length ? { include_domains: input.domains } : {}),
          ...(days ? { topic: "news", days } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new PlatformError("WEB_SEARCH_UNAVAILABLE", 503, "Web search is unavailable");
    }
    if (response.status === 429) throw new PlatformError("WEB_SEARCH_RATE_LIMITED", 429, "Web search is busy. Try again shortly");
    if (!response.ok) throw new PlatformError("WEB_SEARCH_UNAVAILABLE", 503, "Web search is unavailable");
    let data: { results?: Array<{ title?: unknown; url?: unknown; content?: unknown; published_date?: unknown }>; error?: unknown };
    try { data = await response.json() as typeof data; } catch { throw new PlatformError("WEB_SEARCH_UNAVAILABLE", 502, "Web search returned an invalid response"); }
    if (data.error || !Array.isArray(data.results)) throw new PlatformError("WEB_SEARCH_UNAVAILABLE", 502, "Web search returned an invalid response");
    return data.results.map((item) => {
      const published = typeof item.published_date === "string" ? new Date(item.published_date) : null;
      return {
        title: cleanTitle(item.title), url: String(item.url ?? ""), snippet: cleanSnippet(item.content),
        publishedAt: published && Number.isFinite(published.getTime()) ? published.toISOString() : null,
      };
    });
  }
}

export class FakeWebSearchProvider implements WebSearchProvider {
  readonly name = "fake";
  async search(input: WebSearchInput, limit: number): Promise<RawSearchResult[]> {
    return Array.from({ length: Math.min(limit, 2) }, (_, index) => ({
      title: `Result ${index + 1} for ${input.query}`,
      url: `https://example.test/${encodeURIComponent(input.query)}/${index + 1}`,
      snippet: `Fixture snippet ${index + 1}`,
      publishedAt: null,
    }));
  }
}

export function webSearchServiceFromEnvironment(pool: Pool, environment: NodeJS.ProcessEnv = process.env): WebSearchService {
  if (environment.AGENTS_WEB_SEARCH_PROVIDER === "fake") return new WebSearchService(pool, new FakeWebSearchProvider());
  const apiKey = environment.TAVILY_API_KEY?.trim();
  if (!apiKey) throw new PlatformError("WEB_SEARCH_UNAVAILABLE", 503, "Web search is not configured");
  return new WebSearchService(pool, new TavilyWebSearchProvider(apiKey));
}
