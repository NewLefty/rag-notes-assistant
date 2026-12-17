import { MODELS, requireEnv } from './config.js';

const URL = 'https://openrouter.ai/api/v1/rerank';

// Scores each candidate chunk against the question with Voyage rerank-3 through OpenRouter and returns the
// best `topN`, highest first, each with its rerank score. Returns { chunks, tokens }.
export async function rerank(question, chunks, topN, { model = MODELS.rerank } = {}) {
  requireEnv('OPENROUTER_API_KEY');
  const res = await fetch(URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
      'X-Title': 'notes-assistant (portfolio project)',
    },
    body: JSON.stringify({ model, query: question, documents: chunks.map((c) => c.content), top_n: topN }),
  });
  if (!res.ok) throw new Error(`Rerank request failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  return { chunks: applyRerank(chunks, body.results, topN), tokens: body.usage?.total_tokens ?? 0 };
}

export function applyRerank(chunks, results, topN) {
  return [...results]
    .sort((a, b) => b.relevance_score - a.relevance_score)
    .slice(0, topN)
    .map((r) => ({ ...chunks[r.index], score: r.relevance_score }));
}
