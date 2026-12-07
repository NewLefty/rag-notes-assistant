#!/usr/bin/env node
// Runs the multi-turn cases for the Slack conversation: the rewrite step on each case's thread, then the
// unchanged answer pipeline on the rewritten question, graded by the same Claude Sonnet 5.5 judge.
//
//   node eval/run-conversations.js [--only C1,C8]

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODELS, ROOT } from '../src/config.js';
import { askNotes } from '../src/ask.js';
import { rewriteQuestion } from '../src/conversation.js';
import { claudeCost, round6 } from '../src/cost.js';
import { judge } from './judge.js';
import { scoreConversation } from './score.js';

const args = process.argv.slice(2);
const i = args.indexOf('--only');
const only = i === -1 ? null : args[i + 1].split(',');
const runId = `conv-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const { cases, version } = JSON.parse(readFileSync(path.join(ROOT, 'eval/conversations.json'), 'utf8'));
const selected = only ? cases.filter((c) => only.includes(c.id)) : cases;

const rows = [];
let cost = 0;
console.log(`Running ${selected.length} multi-turn cases (run ${runId})`);
for (const c of selected) {
  let rewrite = null;
  let result = null;
  let verdict = null;
  let error = null;
  try {
    rewrite = await rewriteQuestion(c.history, c.message);
    cost += claudeCost(rewrite.model, rewrite.usage);
    if (rewrite.action === 'search') {
      result = await askNotes(rewrite.question, { source: 'eval-conversation', runId });
      cost += result.cost_usd;
      if (c.answerable && result.status === 'answered') {
        verdict = await judge({ question: rewrite.question, expected_answer: c.expected_answer }, result);
        cost += verdict.cost_usd;
      }
    }
  } catch (err) {
    error = err.message;
  }
  const score = scoreConversation(c, rewrite, result, verdict);
  rows.push({ case: c, rewrite: rewrite && { action: rewrite.action, question: rewrite.question, clarifying_question: rewrite.clarifying_question }, result, verdict, score, error });
  const said = rewrite?.action === 'clarify' ? `clarify: "${rewrite.clarifying_question}"` : `searched: "${rewrite?.question}"`;
  const failed = Object.entries(score.checks).filter(([, v]) => !v).map(([k]) => k);
  console.log(`  ${c.id} ${score.pass ? 'PASS' : 'FAIL'} (${c.kind}) ${error ? `error: ${error}` : said}${result ? ` -> ${result.status}${verdict ? `, ${verdict.verdict}` : ''}` : ''}${failed.length ? ` [failed: ${failed.join(', ')}]` : ''}`);
}

const passed = rows.filter((r) => r.score.pass).length;
const summary = { passed, total: rows.length, pass_rate: Math.round((1000 * passed) / rows.length) / 10, cost_usd: round6(cost) };
console.log(`\n${passed} of ${rows.length} cases passed. Cost $${summary.cost_usd.toFixed(4)} (rewrites, answers, judge).`);
mkdirSync(path.join(ROOT, 'eval/results'), { recursive: true });
writeFileSync(path.join(ROOT, `eval/results/${runId}.json`), JSON.stringify({ run_id: runId, version, models: MODELS, summary, rows }, null, 2));
if (!only) {
  appendFileSync(path.join(ROOT, 'eval/conversation-history.jsonl'), JSON.stringify({ run_id: runId, date: new Date().toISOString(), cases_version: version, models: MODELS, summary, failed: rows.filter((r) => !r.score.pass).map((r) => r.case.id) }) + '\n');
}
if (passed < rows.length) process.exitCode = 1;
