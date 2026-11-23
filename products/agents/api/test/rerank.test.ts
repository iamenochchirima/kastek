import { describe, expect, it } from "vitest";
import { rerankCandidates, rerankScore, RERANK_PROFILE, queryTerms } from "../src/platform/knowledge/rerank";

const item = (id: string, text: string, headingPath: string | null, fusedScore: number) =>
  ({ id, text, headingPath, fusedScore });

describe("knowledge reranking", () => {
  it("sorts the passage that answers the question above one that repeats a term", () => {
    const answer = item("answer", "Approved refunds return to the original card within seven business days.", "Payments / Refunds", 0.02);
    const distractor = item("distractor", "A refund request needs the original receipt. See the returns counter.", "Store policy", 0.03);
    const ordered = rerankCandidates("how long do refunds take to reach my card", [distractor, answer]);
    expect(ordered.map(row => row.id)).toEqual(["answer", "distractor"]);
  });

  it("rewards the heading that names the query", () => {
    const named = item("named", "The desk opens at nine.", "Opening hours", 0.02);
    const unnamed = item("unnamed", "The desk opens at nine.", "General", 0.02);
    const ordered = rerankCandidates("opening hours", [unnamed, named]);
    expect(ordered[0]!.id).toBe("named");
  });

  it("keeps ties deterministic", () => {
    const rows = [item("b", "same text", null, 0.01), item("a", "same text", null, 0.01)];
    expect(rerankCandidates("same text", rows).map(row => row.id)).toEqual(["a", "b"]);
  });

  it("scores an unrelated query below the evidence floor", () => {
    const score = rerankScore("what is the orbital period of neptune", item("x", "Refunds return within seven days.", "Refunds", 0.01),
      queryTerms("what is the orbital period of neptune"), "orbital period of neptune", 0.01);
    expect(score).toBeLessThan(RERANK_PROFILE.evidenceFloor);
  });

  it("scores a supported query above the evidence floor", () => {
    const score = rerankScore("refund time", item("x", "Refunds return within seven business days.", "Refunds", 0.01),
      queryTerms("refund time"), "refund time", 0.01);
    expect(score).toBeGreaterThanOrEqual(RERANK_PROFILE.evidenceFloor);
  });
});
