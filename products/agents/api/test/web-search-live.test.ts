import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { TavilyWebSearchProvider, WebSearchService } from "../src/product/web-search/web-search";

const apiKey = process.env.TAVILY_API_KEY?.trim();
const live = process.env.AGENTS_TAVILY_LIVE === "1" && Boolean(apiKey);

/** Opt-in live acceptance. Run with AGENTS_TAVILY_LIVE=1 and TAVILY_API_KEY from the secret store. */
(live ? describe : describe.skip)("live Tavily acceptance", () => {
  it("returns cited public results without exposing the key", async () => {
    const service = new WebSearchService({} as Pool, new TavilyWebSearchProvider(apiKey!));
    const output = await service.search({ query: "Kasitek Labs latest news", limit: 3 });
    expect(output.provider).toBe("tavily");
    expect(output.results.length).toBeGreaterThan(0);
    expect(output.results.length).toBeLessThanOrEqual(3);
    for (const [index, result] of output.results.entries()) {
      expect(result.citation).toBe(`W${index + 1}`);
      expect(result.rank).toBe(index + 1);
      expect(result.url).toMatch(/^https?:\/\//);
      expect(result.title.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(output)).not.toContain(apiKey!);
  }, 30000);
});
