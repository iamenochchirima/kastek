import { randomUUID } from "node:crypto";
import type { Meter } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import {
  createWebSearchMetrics,
  emitWebSearchEvent,
  webSearchEventSchema,
  type WebSearchEvent,
} from "../src/observability/web-search-telemetry";

function event(overrides: Partial<WebSearchEvent> = {}): WebSearchEvent {
  return {
    event: "web.search", organizationId: randomUUID(), rootTaskId: randomUUID(), taskId: randomUUID(),
    operationId: randomUUID(), provider: "tavily", outcome: "success", cacheHit: false,
    resultCount: 3, truncated: false, durationMs: 42, ...overrides,
  };
}

describe("web search telemetry", () => {
  it("rejects failures without a code and queries outside the schema", () => {
    expect(() => webSearchEventSchema.parse(event({ outcome: "failure" }))).toThrow();
    expect(() => webSearchEventSchema.parse({ ...event(), query: "private" })).toThrow();
  });

  it("keeps metric labels bounded and free of task text", () => {
    const points: { name: string; value: number; attributes: Record<string, string> }[] = [];
    const instrument = (name: string) => ({
      record: (value: number, attributes: Record<string, string>) => points.push({ name, value, attributes }),
      add: (value: number, attributes: Record<string, string>) => points.push({ name, value, attributes }),
    });
    const stop = createWebSearchMetrics({ createHistogram: instrument, createCounter: instrument } as unknown as Meter);
    try {
      emitWebSearchEvent(event({ provider: "unbounded-custom-provider" }));
      emitWebSearchEvent(event({ outcome: "failure", failureCode: "WEB_SEARCH_RATE_LIMITED", resultCount: 0, cacheHit: false }));
      expect(points.find(point => point.name === "agents.web_search.attempts")?.attributes)
        .toEqual({ provider: "other", outcome: "success", cache_hit: "false" });
      expect(points.find(point => point.name === "agents.web_search.rejections")?.attributes)
        .toEqual({ provider: "tavily", code: "WEB_SEARCH_RATE_LIMITED" });
      expect(JSON.stringify(points)).not.toMatch(/query|snippet|https?:/);
    } finally { stop(); }
  });
});
