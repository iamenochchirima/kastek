import { z } from "zod";
import type { Meter } from "@opentelemetry/api";

/** Structured web-search facts. Queries and snippets never enter this projection. */
export const webSearchEventSchema = z.strictObject({
  event: z.literal("web.search"),
  organizationId: z.uuid(),
  rootTaskId: z.uuid(),
  taskId: z.uuid(),
  operationId: z.string().min(1).max(256),
  provider: z.string().min(1).max(64),
  outcome: z.enum(["success", "failure"]),
  cacheHit: z.boolean(),
  resultCount: z.number().int().min(0).max(10),
  truncated: z.boolean(),
  durationMs: z.number().finite().nonnegative(),
  failureCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,99}$/).optional(),
}).superRefine((event, context) => {
  if ((event.outcome === "failure") !== (event.failureCode !== undefined))
    context.addIssue({ code: "custom", path: ["failureCode"], message: "Failure code must agree with the outcome" });
  if (event.outcome === "failure" && event.cacheHit)
    context.addIssue({ code: "custom", path: ["cacheHit"], message: "A failed search cannot be a cache hit" });
});
export type WebSearchEvent = z.infer<typeof webSearchEventSchema>;
type Listener = (event: WebSearchEvent) => void | Promise<void>;
const listeners = new Set<Listener>();
export function subscribeWebSearchTelemetry(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function emitWebSearchEvent(input: WebSearchEvent): void {
  const event = webSearchEventSchema.parse(input);
  try { console.info(JSON.stringify(event)); } catch { /* Logging cannot change the search result. */ }
  for (const listener of listeners) {
    try {
      const result = listener(event);
      if (result && typeof result.catch === "function") void result.catch(() => { /* Exporters are best effort. */ });
    } catch { /* Exporters are best effort. */ }
  }
}
const providers = new Set(["tavily", "fake"]);
/** Process-local attempt counters. The database usage ledger remains the accounting authority. */
export function createWebSearchMetrics(meter: Meter): () => void {
  const attempts = meter.createCounter("agents.web_search.attempts");
  const duration = meter.createHistogram("agents.web_search.duration_ms", { unit: "ms" });
  const results = meter.createHistogram("agents.web_search.result_count");
  const rejections = meter.createCounter("agents.web_search.rejections");
  return subscribeWebSearchTelemetry(event => {
    const attributes = {
      provider: providers.has(event.provider) ? event.provider : "other",
      outcome: event.outcome,
      cache_hit: String(event.cacheHit),
    };
    attempts.add(1, attributes);
    duration.record(event.durationMs, attributes);
    results.record(event.resultCount, attributes);
    if (event.failureCode) {
      rejections.add(1, { provider: attributes.provider, code: event.failureCode });
    }
  });
}
