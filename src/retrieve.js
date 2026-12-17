import { RARE_WORD_EXTRA, RERANK_CANDIDATES, TOP_K } from './config.js';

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

// Keeps the first list whole and adds up to `extra` chunks from the second that it doesn't already hold.
// Unlike fusion, the added chunks can never push out one that vector search found.
export function addMissing(list, more, extra) {
  const have = new Set(list.map((c) => c.id));
  return [...list, ...more.filter((c) => !have.has(c.id)).slice(0, extra)];
}

// mode: 'vector' (vector only), 'vector-rare' (vector, plus RARE_WORD_EXTRA chunks holding the question's
// rarest words) or 'hybrid' (vector + keyword, fused).
// rerank: take RERANK_CANDIDATES by vector search, let the reranker pick the best k (vector mode only).
export async function retrieve(question, { indexName, mode, k = TOP_K, rerank = false, deps }) {
  const { embedQuery, vectorSearch, keywordSearch } = deps;
  const { vector, tokens } = await embedQuery(question);
  if (rerank) {
    if (mode !== 'vector') throw new Error('Reranking is only wired for vector mode');
    const candidates = await vectorSearch(vector, indexName, Math.max(RERANK_CANDIDATES, k));
    const reranked = await deps.rerank(question, candidates, k);
    return { chunks: reranked.chunks, embedTokens: tokens, rerankTokens: reranked.tokens };
  }
  if (mode === 'vector') {
    return { chunks: await vectorSearch(vector, indexName, k), embedTokens: tokens };
  }
  if (mode === 'vector-rare') {
    // k + RARE_WORD_EXTRA candidates are always enough: at most k of them are already in the vector list.
    const [byVector, byRareWord] = await Promise.all([
      vectorSearch(vector, indexName, k),
      deps.rareWordSearch(question, indexName, k + RARE_WORD_EXTRA),
    ]);
    return { chunks: addMissing(byVector, byRareWord, RARE_WORD_EXTRA), embedTokens: tokens };
  }
  if (mode !== 'hybrid') throw new Error(`Unknown retrieval mode ${mode}`);
  const [byVector, byKeyword] = await Promise.all([
    vectorSearch(vector, indexName, k * 3),
    keywordSearch(question, indexName, k * 3),
  ]);
  return { chunks: fuseRRF([byVector, byKeyword], { limit: k }), embedTokens: tokens };
}
