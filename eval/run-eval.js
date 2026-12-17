#!/usr/bin/env node
// Runs the 30-question eval: asks every question, has Claude Sonnet 5.5 grade each answer against the
// expected answer with a rubric, prints a scorecard and saves the full results.
//
//   node eval/run-eval.js [--index heading-v1] [--mode vector-rare|vector|hybrid] [--label name]
//                         [--prompt v1|v2|v3] [--effort low|medium] [--rerank]
//                         [--questions eval/questions.json] [--check-baseline] [--only 1,2,3]
// Save a new baseline from finished runs with: node eval/compare.js --save-baseline <label>

import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { ANSWER_EFFORT, ANSWER_PROMPT, DEFAULT_INDEX, DEFAULT_MODE, MODELS, RERANK, ROOT } from '../src/config.js';
import { askNotes } from '../src/ask.js';
import { round6 } from '../src/cost.js';
import { judge } from './judge.js';
import { formatScorecard, scoreQuestion, summarize } from './score.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const has = (name) => args.includes(`--${name}`);

const indexName = opt('index', DEFAULT_INDEX);
const mode = opt('mode', DEFAULT_MODE);
const settings = { prompt: opt('prompt', ANSWER_PROMPT), effort: opt('effort', ANSWER_EFFORT), rerank: has('rerank') || RERANK };
const label = opt('label', `${indexName}-${mode}`);
const questionsFile = opt('questions', 'eval/questions.json');
const only = opt('only') ? opt('only').split(',').map(Number) : null;
const runId = `eval-${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`;

const { questions, version: questionsVersion } = JSON.parse(readFileSync(path.resolve(ROOT, questionsFile), 'utf8'));
const selected = only ? questions.filter((q) => only.includes(q.id)) : questions;

const rows = [];
let judgeCost = 0;
console.log(`Running ${selected.length} questions (${questionsVersion}) on ${indexName}, ${mode} retrieval, prompt ${settings.prompt}, effort ${settings.effort}${settings.rerank ? ', reranked' : ''} (run ${runId})`);
for (const q of selected) {
  let result = null;
  let verdict = null;
  let error = null;
  try {
    result = await askNotes(q.question, { indexName, mode, ...settings, source: 'eval', runId });
    if (q.answerable && result.status === 'answered') {
      verdict = await judge(q, result);
      judgeCost += verdict.cost_usd;
    }
  } catch (err) {
    error = err.message;
  }
  const score = scoreQuestion(q, result, verdict);
  rows.push({ question: q, result, verdict, score, error });
  const tag = q.answerable
    ? result?.status === 'answered' ? verdict?.verdict ?? 'no verdict' : 'refused'
    : result?.status === 'not_in_notes' ? 'correctly refused' : 'answered (should refuse)';
  console.log(`  Q${q.id}: ${error ? `error: ${error}` : tag}${score.citation_hit === false ? ' (cited another note)' : ''}`);
}

const summary = summarize(rows.map((r) => r.score), rows.map((r) => r.result));
summary.cost_usd = round6(summary.cost_usd + judgeCost);
summary.judge_cost_usd = round6(judgeCost);
console.log('\n' + formatScorecard(`${label} (${new Date().toISOString().slice(0, 10)})`, summary));

const out = { run_id: runId, label, index: indexName, mode, settings, date: new Date().toISOString(), models: MODELS, summary, rows };
mkdirSync(path.join(ROOT, 'eval/results'), { recursive: true });
writeFileSync(path.join(ROOT, `eval/results/${runId}.json`), JSON.stringify(out, null, 2));
console.log(`\nFull results: eval/results/${runId}.json`);
if (!only) {
  const line = { run_id: runId, label, index: indexName, mode, settings, date: out.date, questions_version: questionsVersion, models: MODELS, summary };
  appendFileSync(path.join(ROOT, 'eval/history.jsonl'), JSON.stringify(line) + '\n');
}

const baselineFile = path.join(ROOT, 'eval/baseline.json');
if (has('check-baseline') && existsSync(baselineFile)) {
  const base = JSON.parse(readFileSync(baselineFile, 'utf8'));
  if (base.questions_version !== questionsVersion) {
    console.error(`The baseline is for question set ${base.questions_version}, not ${questionsVersion}.`);
    process.exitCode = 1;
  } else if (summary.overall < base.floor_overall) {
    console.error(`Score dropped: ${summary.overall}% is below the baseline floor ${base.floor_overall}% (${base.label}, lowest of ${base.runs.length} runs).`);
    process.exitCode = 1;
  } else {
    console.log(`At or above the baseline floor (${base.floor_overall}%, ${base.label}).`);
  }
}
