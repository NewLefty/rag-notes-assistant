import test from 'node:test';
import assert from 'node:assert/strict';
import { NOT_IN_NOTES, buildUserMessage, checkCitations } from '../src/answer.js';
import { askNotes } from '../src/ask.js';
import { claudeCost, embedCost } from '../src/cost.js';
import { fuseRRF, retrieve } from '../src/retrieve.js';

const chunks = [
  { id: 'a1', vault: 'Meta Brain', path: 'tracking/event-deduplication.md', heading: 'Event Deduplication', content: 'Event Deduplication\n\n**Window:** deduplicated if received **within 48 hours** of the first event carrying that `event_id`.' },
  { id: 'b2', vault: 'Google Brain', path: 'tracking/consent-mode-v2.md', heading: 'Consent Mode v2', content: 'Basic mode blocks tags. Advanced mode sends cookieless pings.' },
];

test('passages are numbered with their note and heading', () => {
  const msg = buildUserMessage('How long?', chunks);
  assert.ok(msg.includes('[Passage 1] Meta Brain / tracking/event-deduplication.md / Event Deduplication'));
  assert.ok(msg.includes('[Passage 2] Google Brain'));
  assert.ok(msg.trim().endsWith('Question: How long?'));
});

test('a quote that is in the passage counts, even across markdown bold and spacing', () => {
  const out = checkCitations(
    { status: 'answered', answer: '48 hours.', citations: [{ passage: 1, quote: 'deduplicated if received within 48 hours of the first event' }] },
    chunks,
  );
  assert.equal(out.status, 'answered');
  assert.equal(out.citationsValid, true);
  assert.equal(out.citations[0].chunk_id, 'a1');
  assert.equal(out.citations[0].path, 'tracking/event-deduplication.md');
});

test('citations to a passage that was not retrieved, or with an invented quote, are rejected', () => {
  const out = checkCitations(
    {
      status: 'answered',
      answer: '48 hours.',
      citations: [
        { passage: 1, quote: 'within 48 hours of the first event' },
        { passage: 9, quote: 'anything' },
        { passage: 2, quote: 'consent expires after 13 months' },
      ],
    },
    chunks,
  );
  assert.equal(out.status, 'answered');
  assert.equal(out.citations.length, 1);
  assert.equal(out.citationsValid, false);
  assert.equal(out.rejected.length, 2);
});

test('an answer with no verifiable citation becomes "not in my notes"', () => {
  const out = checkCitations({ status: 'answered', answer: 'Probably 7 days.', citations: [{ passage: 2, quote: 'seven days' }] }, chunks);
  assert.equal(out.status, 'not_in_notes');
  assert.equal(out.answer, NOT_IN_NOTES);
  assert.equal(out.downgraded, true);
});

test('a refusal passes through with no citations', () => {
  const out = checkCitations({ status: 'not_in_notes', answer: 'Not in my notes.', citations: [] }, chunks);
  assert.equal(out.status, 'not_in_notes');
  assert.equal(out.citationsValid, true);
});

test('rank fusion favours chunks found by both searches', () => {
  const fused = fuseRRF(
    [
      [{ id: 'x' }, { id: 'y' }, { id: 'z' }],
      [{ id: 'z' }, { id: 'w' }, { id: 'y' }],
    ],
    { limit: 3 },
  );
  // z: ranks 3 and 1; y: ranks 2 and 3; x: rank 1 in one list only.
  assert.deepEqual(fused.map((c) => c.id), ['z', 'y', 'x']);
});

const fakeDeps = (overrides = {}) => {
  const logged = [];
  return {
    logged,
    embedQuery: async () => ({ vector: [0.1], tokens: 12 }),
    vectorSearch: async (_v, _i, n) => chunks.slice(0, n),
    keywordSearch: async () => [chunks[1]],
    generateAnswer: async (_q, retrieved) => ({
      parsed: {
        status: 'answered',
        answer: '48 hours.',
        citations: [{ passage: retrieved.findIndex((c) => c.id === 'a1') + 1, quote: 'within 48 hours of the first event' }],
      },
      usage: { input_tokens: 5000, output_tokens: 400 },
      model: 'claude-haiku-5-5',
    }),
    logQuestion: async (row) => {
      logged.push(row);
      return 'log-1';
    },
    ...overrides,
  };
};

test('vector-only retrieval skips the keyword search', async () => {
  let keywordCalls = 0;
  const deps = fakeDeps({ keywordSearch: async () => (keywordCalls++, []) });
  await retrieve('q', { indexName: 'i', mode: 'vector', k: 2, deps });
  assert.equal(keywordCalls, 0);
  await retrieve('q', { indexName: 'i', mode: 'hybrid', k: 2, deps });
  assert.equal(keywordCalls, 1);
});

test('askNotes returns cited answers and writes one complete log row', async () => {
  const deps = fakeDeps();
  const result = await askNotes('How long is the dedup window?', { indexName: 'heading-v1', mode: 'hybrid', source: 'test', deps });
  assert.equal(result.status, 'answered');
  assert.equal(result.log_id, 'log-1');
  const row = deps.logged[0];
  assert.equal(row.status, 'ok');
  assert.equal(row.workflow, 'notes-assistant');
  assert.deepEqual(row.cited_chunk_ids, ['a1']);
  assert.equal(row.retrieved_chunk_ids.length, 2);
  assert.equal(row.input_tokens, 5000);
  assert.equal(row.embed_tokens, 12);
  const expected = claudeCost('claude-haiku-5-5', { input_tokens: 5000, output_tokens: 400 }) + embedCost('mongodb/voyage-4', 12);
  assert.equal(row.cost_usd, Math.round(expected * 1e6) / 1e6);
  assert.ok(row.latency_ms >= 0);
});

test('a failed question is still logged with its error', async () => {
  const deps = fakeDeps({ generateAnswer: async () => { throw new Error('API down'); } });
  await assert.rejects(askNotes('q', { deps, source: 'test' }), /API down/);
  assert.equal(deps.logged[0].status, 'error');
  assert.equal(deps.logged[0].error, 'API down');
});

test('a logging failure does not lose the answer', async () => {
  const deps = fakeDeps({ logQuestion: async () => { throw new Error('db paused'); } });
  const result = await askNotes('q', { deps, source: 'test' });
  assert.equal(result.status, 'answered');
  assert.equal(result.log_id, null);
});

test('cost uses the published per-million prices', () => {
  assert.equal(claudeCost('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 100_000 }), 0.06);
  assert.equal(claudeCost('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 1_000_000 }), 10);
  assert.equal(claudeCost('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: 0 }), 0.1, 'prompts over 100K tokens use the higher rate');
  assert.equal(embedCost('mongodb/voyage-4', 1_000_000), 0.06);
});
