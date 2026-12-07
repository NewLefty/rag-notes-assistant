import { EMBED_DIMENSIONS, MODELS, requireEnv } from './config.js';

const URL = 'https://openrouter.ai/api/v1/embeddings';

// Embeds a list of texts with voyage-4 through OpenRouter. Returns { vectors, tokens }.
export async function embed(texts, { model = MODELS.embed, batchSize = 64, onProgress } = {}) {
  requireEnv('OPENROUTER_API_KEY');
  const vectors = [];
  let tokens = 0;
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const body = await postWithRetry({ model, input: batch });
    const rows = [...body.data].sort((a, b) => a.index - b.index);
    if (rows.length !== batch.length) throw new Error(`Embedding API returned ${rows.length} vectors for ${batch.length} texts`);
    for (const r of rows) {
      if (r.embedding.length !== EMBED_DIMENSIONS) {
        throw new Error(`Expected ${EMBED_DIMENSIONS}-number vectors, got ${r.embedding.length}`);
      }
      vectors.push(r.embedding);
    }
    tokens += body.usage?.prompt_tokens ?? body.usage?.total_tokens ?? 0;
    onProgress?.(Math.min(i + batchSize, texts.length), texts.length);
  }
  return { vectors, tokens };
}

async function postWithRetry(payload, attempts = 4) {
  for (let a = 1; ; a++) {
    const res = await fetch(URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'X-Title': 'notes-assistant (portfolio project)',
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) return res.json();
    const retryable = res.status === 429 || res.status >= 500;
    const detail = (await res.text()).slice(0, 300);
    if (!retryable || a >= attempts) throw new Error(`Embedding request failed (${res.status}): ${detail}`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** a));
  }
}
