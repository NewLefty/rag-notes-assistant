import { INDEXES, MODELS, VAULTS, loadRedactions } from './config.js';
import { chunkNote } from './chunk.js';
import { embedCost, round6 } from './cost.js';
import { embed } from './embed.js';
import { findBannedTerms, loadNotes } from './notes.js';
import { deleteChunks, existingChunkIds, upsertChunks } from './store.js';

// Reads the notes, chunks them, checks no banned term survived, then (unless dryRun) embeds and saves.
// Chunks no longer produced are removed from that index so it matches the notes exactly.
export async function buildIndex(indexName, { dryRun = false, log = console.log } = {}) {
  const cfg = INDEXES[indexName];
  if (!cfg) throw new Error(`Unknown index ${indexName}. Options: ${Object.keys(INDEXES).join(', ')}`);
  const redactions = loadRedactions();
  const { notes, skipped } = loadNotes(VAULTS, redactions);
  const chunks = notes.flatMap((n) => chunkNote(n, indexName, cfg));

  const leaks = chunks.filter((c) => findBannedTerms(`${c.heading}\n${c.content}`, redactions.banned_terms).length);
  if (leaks.length) {
    throw new Error(`Stopped: ${leaks.length} chunks still contain a banned term (first: ${leaks[0].vault}/${leaks[0].path}). Nothing was saved.`);
  }

  const tokens = chunks.map((c) => c.token_estimate);
  const summary = {
    index: indexName,
    notes: notes.length,
    skipped,
    chunks: chunks.length,
    avg_tokens: Math.round(tokens.reduce((a, b) => a + b, 0) / tokens.length),
    estimated_embed_tokens: tokens.reduce((a, b) => a + b, 0),
    estimated_cost_usd: round6(embedCost(MODELS.embed, tokens.reduce((a, b) => a + b, 0))),
  };
  log(`${indexName}: ${summary.notes} notes, ${summary.chunks} chunks, about ${summary.avg_tokens} tokens each. Banned-term check passed.`);
  if (dryRun) return summary;

  const started = Date.now();
  const { vectors, tokens: embedTokens } = await embed(
    chunks.map((c) => c.content),
    { onProgress: (done, total) => (done % 640 === 0 || done === total) && log(`  embedded ${done}/${total}`) },
  );
  const rows = chunks.map((c, i) => ({ ...c, embedding: vectors[i] }));
  await upsertChunks(rows);
  const keep = new Set(rows.map((r) => r.id));
  const stale = (await existingChunkIds(indexName)).filter((id) => !keep.has(id));
  if (stale.length) await deleteChunks(stale);

  return {
    ...summary,
    embed_tokens: embedTokens,
    cost_usd: round6(embedCost(MODELS.embed, embedTokens)),
    removed_stale: stale.length,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}
