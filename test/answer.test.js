import test from 'node:test';
import assert from 'node:assert/strict';
import { NOT_IN_NOTES, PROMPTS, buildAnswerRequest, buildUserMessage, checkCitations, mentionsPassages } from '../src/answer.js';
import { askNotes } from '../src/ask.js';
import { claudeCost, embedCost } from '../src/cost.js';
import { fuseRRF, retrieve } from '../src/retrieve.js';
import { applyRerank } from '../src/rerank.js';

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

test('a plain quote matches a list whose items are bold, and an item that is not in the list still fails', () => {
  const list = [{ ...chunks[0], content: '- Integrations: **Slack**, **Google Workspace**, **Microsoft Teams**, `Outlook`' }];
  const check = (quote) => checkCitations({ status: 'answered', answer: 'Yes.', citations: [{ passage: 1, quote }] }, list).status;
  assert.equal(check('Integrations: Slack, Google Workspace, Microsoft Teams, Outlook'), 'answered');
  assert.equal(check('Integrations: **Slack**, **Google Workspace**'), 'answered');
  assert.equal(check('Integrations: Slack, Discord'), 'not_in_notes');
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
    rareWordSearch: async () => [],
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

test('rare-word mode keeps every vector result in order and adds only chunks vector search missed', async () => {
  const c = (id) => ({ id });
  const asked = [];
  const deps = fakeDeps({
    vectorSearch: async () => [c('v1'), c('v2')],
    rareWordSearch: async (q, index, count) => (asked.push([q, index, count]), [c('v2'), c('r1'), c('r2'), c('r3')]),
  });
  const { chunks: got } = await retrieve('does it work with Teams?', { indexName: 'i', mode: 'vector-rare', k: 2, deps });
  assert.deepEqual(got.map((x) => x.id), ['v1', 'v2', 'r1', 'r2']);
  assert.deepEqual(asked, [['does it work with Teams?', 'i', 4]]);
});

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

test('only an answer that mentions a passage is reworded; its quotes, log and cost stay right', async () => {
  let rewords = 0;
  const rewordAnswer = async () => (rewords++, { answer: 'The notes give 48 hours.', usage: { input_tokens: 200, output_tokens: 40 }, model: 'claude-haiku-5-5' });
  const clean = await askNotes('q', { deps: fakeDeps({ rewordAnswer }), source: 'test' });
  assert.equal(clean.answer, '48 hours.');
  assert.equal(rewords, 0);

  const base = fakeDeps();
  const leaky = async (...a) => { const r = await base.generateAnswer(...a); r.parsed.answer = 'Passage 1 gives 48 hours.'; return r; };
  const deps = fakeDeps({ rewordAnswer, generateAnswer: leaky });
  const fixed = await askNotes('q', { deps, source: 'test' });
  assert.equal(fixed.answer, 'The notes give 48 hours.');
  assert.equal(fixed.citations.length, 1);
  assert.equal(fixed.reworded, true);
  assert.equal(deps.logged[0].answer.raw.answer, 'Passage 1 gives 48 hours.');
  assert.equal(deps.logged[0].input_tokens, 5200);
  assert.ok(fixed.cost_usd > clean.cost_usd);

  const broken = fakeDeps({ generateAnswer: leaky, rewordAnswer: async () => { throw new Error('API down'); } });
  assert.equal((await askNotes('q', { deps: broken, source: 'test' })).answer, 'Passage 1 gives 48 hours.');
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

test('the answer request uses prompt v2 at effort low by default, and the chosen version and effort when given', () => {
  const plain = buildAnswerRequest('q', chunks);
  assert.equal(plain.system, PROMPTS.v2);
  assert.equal(plain.output_config.effort, 'low');
  const tuned = buildAnswerRequest('q', chunks, { prompt: 'v1', effort: 'medium' });
  assert.equal(tuned.system, PROMPTS.v1);
  assert.equal(tuned.output_config.effort, 'medium');
  assert.throws(() => buildAnswerRequest('q', chunks, { prompt: 'v9' }), /Unknown prompt/);
});

test('prompt v3 keeps every v2 rule and keeps the passages out of the answer text', () => {
  assert.ok(PROMPTS.v3.startsWith(PROMPTS.v2));
  assert.match(PROMPTS.v3, /Put passage numbers only in the citations/);
  assert.equal(mentionsPassages('Passage 2 names Slack among the integrations.'), true);
  assert.equal(mentionsPassages('The automations basics passage lists Slack.'), true);
  assert.equal(mentionsPassages('The notes list Slack among the integrations.'), false);
});

test('prompt v2 asks for every condition and limit but keeps the refusal and citation rules', () => {
  assert.notEqual(PROMPTS.v2, PROMPTS.v1);
  assert.match(PROMPTS.v2, /Answer completely/);
  assert.doesNotMatch(PROMPTS.v2, /two to five sentences/);
  for (const rule of ['set status to "not_in_notes"', 'copied word for word', 'Do not add anything from your own knowledge']) {
    assert.ok(PROMPTS.v2.includes(rule), rule);
  }
});

test('reranking keeps the highest-scoring candidates, best first', () => {
  const candidates = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const out = applyRerank(candidates, [{ index: 0, relevance_score: 0.2 }, { index: 2, relevance_score: 0.9 }, { index: 1, relevance_score: 0.5 }], 2);
  assert.deepEqual(out.map((c) => c.id), ['c', 'b']);
  assert.equal(out[0].score, 0.9);
});

test('with reranking on, retrieval asks for 30 candidates and passes the reranker\'s top k on', async () => {
  let asked = 0;
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, content: `chunk ${i}` }));
  const deps = fakeDeps({
    vectorSearch: async (_v, _i, n) => ((asked = n), many.slice(0, n)),
    rerank: async (_q, cands, k) => ({ chunks: cands.slice(-k).reverse(), tokens: 900 }),
  });
  const out = await retrieve('q', { indexName: 'i', mode: 'vector', k: 8, rerank: true, deps });
  assert.equal(asked, 30);
  assert.equal(out.chunks.length, 8);
  assert.equal(out.chunks[0].id, 'c29');
  assert.equal(out.rerankTokens, 900);
  await assert.rejects(retrieve('q', { indexName: 'i', mode: 'hybrid', rerank: true, deps }), /only wired for vector/);
});

test('askNotes passes prompt and effort to the answer step and adds the rerank cost', async () => {
  let seen;
  const deps = fakeDeps({ rerank: async (_q, cands, k) => ({ chunks: cands.slice(0, k), tokens: 20_000 }) });
  const generate = deps.generateAnswer;
  deps.generateAnswer = async (q, c, opts) => ((seen = opts), generate(q, c));
  const result = await askNotes('q', { deps, mode: 'vector', prompt: 'v2', effort: 'medium', rerank: true, source: 'test' });
  assert.deepEqual(seen, { prompt: 'v2', effort: 'medium' });
  assert.deepEqual(result.settings, { prompt: 'v2', effort: 'medium', rerank: true });
  const expected = claudeCost('claude-haiku-5-5', { input_tokens: 5000, output_tokens: 400 }) + embedCost('mongodb/voyage-4', 12) + embedCost('mongodb/rerank-3', 20_000);
  assert.equal(result.cost_usd, Math.round(expected * 1e6) / 1e6);
});
