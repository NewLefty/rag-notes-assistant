import { TOP_K } from './config.js';

// Reciprocal rank fusion: each list gives a chunk 1 / (k + rank). Chunks found by both searches rise.
export function fuseRRF(lists, { k = 60, limit = TOP_K } = {}) {
  const scores = new Map();
  for (const list of lists) {
    list.forEach((item, i) => {
      const prev = scores.get(item.id);
      scores.set(item.id, { item: prev?.item ?? item, score: (prev?.score ?? 0) + 1 / (k + i + 1) });
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ item, score }) => ({ ...item, score }));
}

// mode: 'hybrid' (vector + keyword, fused) or 'vector' (vector only).
export async function retrieve(question, { indexName, mode, k = TOP_K, deps }) {
  const { embedQuery, vectorSearch, keywordSearch } = deps;
  const { vector, tokens } = await embedQuery(question);
  if (mode === 'vector') {
    return { chunks: await vectorSearch(vector, indexName, k), embedTokens: tokens };
  }
  if (mode !== 'hybrid') throw new Error(`Unknown retrieval mode ${mode}`);
  const [byVector, byKeyword] = await Promise.all([
    vectorSearch(vector, indexName, k * 3),
    keywordSearch(question, indexName, k * 3),
  ]);
  return { chunks: fuseRRF([byVector, byKeyword], { limit: k }), embedTokens: tokens };
}
