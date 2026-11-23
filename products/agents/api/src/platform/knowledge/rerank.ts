/**
 * Reranking for knowledge retrieval.
 *
 * Fusion is good at recall and weak at ordering: a passage that repeats one query word can
 * outrank the passage that answers the question. This stage re-scores fused candidates on
 * evidence fusion cannot see — how much of the query is present, whether the section heading
 * names it, and whether the query appears as a phrase — so the answering section sorts first.
 *
 * Deterministic by design: same corpus, query and profile always produce the same order.
 */
export interface RerankItem {
  id: string;
  text: string;
  headingPath: string | null;
  fusedScore: number;
}

export const RERANK_PROFILE = Object.freeze({
  version: "heuristic-v1",
  weights: Object.freeze({ coverage: 0.45, heading: 0.25, phrase: 0.2, prior: 0.1 }),
  /** Below this, the search reports no evidence rather than a weak match. */
  evidenceFloor: 0.22,
});

const STOP = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "had", "her", "was",
  "one", "our", "out", "day", "get", "has", "him", "his", "how", "its", "may", "new", "now",
  "old", "see", "two", "way", "who", "boy", "did", "she", "use", "what", "when", "where",
  "which", "this", "that", "with", "from", "about", "does", "have", "into", "than", "then",
  "them", "these", "those", "were", "will", "your", "been", "being", "would", "could",
  "should", "there", "their",
]);

export function queryTerms(query: string): string[] {
  const terms = (query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(term => !STOP.has(term));
  return [...new Set(terms)];
}

const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function rerankScore(query: string, item: RerankItem, terms: string[], phrase: string, maxPrior: number): number {
  const heading = normalize(item.headingPath ?? "");
  const haystack = `${heading} ${normalize(item.text)}`;
  const coverage = terms.length ? terms.filter(term => haystack.includes(term)).length / terms.length : 0;
  const headingCoverage = terms.length ? terms.filter(term => heading.includes(term)).length / terms.length : 0;
  const exact = phrase.length >= 8 && haystack.includes(phrase) ? 1 : 0;
  const prior = maxPrior > 0 ? Math.min(1, item.fusedScore / maxPrior) : 0;
  const weights = RERANK_PROFILE.weights;
  return weights.coverage * coverage + weights.heading * headingCoverage + weights.phrase * exact + weights.prior * prior;
}

export function rerankCandidates<T extends RerankItem>(query: string, items: readonly T[]): Array<T & { rerankScore: number }> {
  if (!items.length) return [];
  const terms = queryTerms(query), phrase = normalize(query);
  const maxPrior = Math.max(...items.map(item => item.fusedScore), 0);
  return items
    .map(item => ({ ...item, rerankScore: rerankScore(query, item, terms, phrase, maxPrior) }))
    .sort((left, right) => right.rerankScore - left.rerankScore || right.fusedScore - left.fusedScore || left.id.localeCompare(right.id));
}
