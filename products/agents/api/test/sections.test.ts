import { describe, expect, it } from "vitest";
import { buildSections, SECTION_LIMITS } from "../src/platform/knowledge/sections";

const revisionId = "11111111-1111-5111-a111-111111111111";
const parts = (text: string) => buildSections({ revisionId, text, chunks: [] }).sections;

describe("section part splitting", () => {
  it("does not end a part inside a fenced block", () => {
    const padding = "a".repeat(SECTION_LIMITS.partBytes - 40);
    const text = `# Code\n${padding}\n\`\`\`ts\nconst x = 1;\nconst y = 2;\n\`\`\`\n${"b".repeat(200)}`;
    const fenceStart = text.indexOf("```ts");
    const fenceEnd = text.lastIndexOf("```") + 3;
    for (const part of parts(text)) {
      expect(part.start > fenceStart && part.end < fenceEnd).toBe(false);
    }
  });

  it("keeps a table that fits in one part", () => {
    const rows = Array.from({ length: 60 }, (_, index) => `| row ${index} | value ${index} |`).join("\n");
    const text = `# Table\n${"x".repeat(SECTION_LIMITS.partBytes - 200)}\n\n${rows}\n`;
    const tableStart = text.indexOf("| row 0");
    const tableEnd = text.lastIndexOf("| row 59") + "| row 59 | value 59 |".length;
    const covering = parts(text).filter(part => part.start < tableEnd && part.end > tableStart);
    expect(covering).toHaveLength(1);
  });

  it("keeps the existing behaviour when no table or fence is present", () => {
    const text = `# Intro\n${"plain prose. ".repeat(1200)}`;
    const built = parts(text);
    expect(built.length).toBeGreaterThan(1);
    expect(built.map(part => part.content).join("")).toBe(text);
  });
});
