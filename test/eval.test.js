import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { citationHit, scoreQuestion, summarize } from '../eval/score.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { questions } = JSON.parse(readFileSync(path.join(here, '../eval/questions.json'), 'utf8'));

test('the eval set has 30 questions, at least 6 of them unanswerable', () => {
  assert.equal(questions.length, 30);
  assert.ok(questions.filter((q) => !q.answerable).length >= 6);
  for (const q of questions.filter((x) => x.answerable)) assert.ok(q.expected_sources.length > 0, `Q${q.id} has no source`);
  assert.equal(new Set(questions.map((q) => q.id)).size, 30);
});

const q = { id: 1, answerable: true, expected_sources: [{ vault: 'Meta Brain', path: 'a.md' }] };
const unq = { id: 2, answerable: false, expected_sources: [] };
const answered = (p) => ({
  status: 'answered',
  citations: [{ vault: 'Meta Brain', path: p }],
  retrieved: [{ vault: 'Meta Brain', path: 'a.md' }],
  citations_valid: true,
  cost_usd: 0.001,
  latency_ms: 2000,
});
const refused = { status: 'not_in_notes', citations: [], retrieved: [{ vault: 'X', path: 'b.md' }], citations_valid: true, cost_usd: 0.001, latency_ms: 1000 };

test('citation counts only when it points at an expected note', () => {
  assert.equal(citationHit(q, answered('a.md')), true);
  assert.equal(citationHit(q, answered('other.md')), false);
  assert.equal(citationHit(unq, answered('a.md')), null);
});

test('answerable questions score by the judge verdict; refusing one scores zero', () => {
  assert.equal(scoreQuestion(q, answered('a.md'), { verdict: 'correct' }).points, 1);
  assert.equal(scoreQuestion(q, answered('a.md'), { verdict: 'partial' }).points, 0.5);
  const s = scoreQuestion(q, refused, null);
  assert.equal(s.points, 0);
  assert.equal(s.refused, true);
});

test('unanswerable questions score only when refused', () => {
  assert.equal(scoreQuestion(unq, refused, null).points, 1);
  assert.equal(scoreQuestion(unq, answered('a.md'), null).points, 0);
});

test('summary adds up', () => {
  const scores = [
    scoreQuestion(q, answered('a.md'), { verdict: 'correct' }),
    scoreQuestion({ ...q, id: 3 }, answered('other.md'), { verdict: 'partial' }),
    scoreQuestion(unq, refused, null),
    scoreQuestion({ ...unq, id: 4 }, answered('a.md'), null),
  ];
  const s = summarize(scores, [answered('a.md'), answered('other.md'), refused, answered('a.md')]);
  assert.equal(s.overall, 62.5);
  assert.equal(s.answer_accuracy, 75);
  assert.equal(s.citation_accuracy, 50);
  assert.equal(s.correct_refusals, '1/2');
  assert.equal(s.cost_usd, 0.004);
});

test('multi-turn cases need the right action, the right words in the rewrite, and the right answer', async () => {
  const { scoreConversation } = await import('../eval/score.js');
  const { cases } = JSON.parse(readFileSync(new URL('../eval/conversations.json', import.meta.url), 'utf8'));
  assert.ok(cases.length >= 8 && cases.length <= 10);
  const c5 = cases.find((c) => c.id === 'C5');
  const ok = scoreConversation(c5, { action: 'search', question: 'How long can a Facebook business page Intro be?' }, { status: 'answered' }, { verdict: 'partial' });
  assert.equal(ok.pass, true);
  const stale = scoreConversation(c5, { action: 'search', question: 'Is the Facebook intro limit the same as the Google Business Profile one?' }, { status: 'answered' }, { verdict: 'correct' });
  assert.equal(stale.checks.no_stale_topic, false);
  const c8 = cases.find((c) => c.id === 'C8');
  assert.equal(scoreConversation(c8, { action: 'clarify', clarifying_question: 'Fix what?' }).pass, true);
  assert.equal(scoreConversation(c8, { action: 'search', question: 'How do I fix it?' }, { status: 'not_in_notes' }).pass, false);
  const c7 = cases.find((c) => c.id === 'C7');
  assert.equal(scoreConversation(c7, { action: 'search', question: 'How do I set up Snapchat deduplication?' }, { status: 'not_in_notes' }).pass, true);
});
