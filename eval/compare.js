#!/usr/bin/env node
// Prints a markdown table comparing every setup in eval/history.jsonl: the average of its runs, with the
// lowest and highest run in brackets. Only runs on the current question set are compared.
//
//   node eval/compare.js [--questions v1.1] [--save-baseline <setup label>]
//
// --save-baseline writes eval/baseline.json from that setup's runs. The CI floor is its lowest run, so
// normal run-to-run variation does not fail the check, while a real drop does.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.js';

const args = process.argv.slice(2);
const i = args.indexOf('--questions');
const { version } = JSON.parse(readFileSync(path.join(ROOT, 'eval/questions.json'), 'utf8'));
const want = i === -1 ? version : args[i + 1];

const runs = readFileSync(path.join(ROOT, 'eval/history.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((r) => r.questions_version === want);

const groups = new Map();
for (const r of runs) {
  if (!groups.has(r.label)) groups.set(r.label, []);
  groups.get(r.label).push(r.summary);
}

const stat = (xs) => {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return { mean, min: Math.min(...xs), max: Math.max(...xs) };
};
const fmt = (xs, digits = 1, unit = '%') => {
  const s = stat(xs);
  const f = (n) => n.toFixed(digits);
  return xs.length > 1 ? `${f(s.mean)}${unit} (${f(s.min)} to ${f(s.max)})` : `${f(s.mean)}${unit}`;
};
const refusals = (s) => Number(s.correct_refusals.split('/')[0]);
const refusalsOf = runs.length ? runs[0].summary.correct_refusals.split('/')[1] : '?';

console.log(`Question set ${want}, ${runs.length} runs\n`);
console.log(`| Setup | Runs | Overall | Answer accuracy | Correct refusals (of ${refusalsOf}) | Cites expected note | Expected note retrieved | Cost per run | Median latency |`);
console.log('|---|---|---|---|---|---|---|---|---|');
for (const [label, sums] of groups) {
  console.log(
    `| ${label} | ${sums.length} | ${fmt(sums.map((s) => s.overall))} | ${fmt(sums.map((s) => s.answer_accuracy))} | ${fmt(sums.map(refusals), 1, '')} | ${fmt(sums.map((s) => s.citation_accuracy))} | ${fmt(sums.map((s) => s.retrieval_recall))} | $${stat(sums.map((s) => s.cost_usd)).mean.toFixed(3)} | ${Math.round(stat(sums.map((s) => s.median_latency_ms)).mean)} ms |`,
  );
}

const b = args.indexOf('--save-baseline');
if (b !== -1) {
  const label = args[b + 1];
  const chosen = runs.filter((r) => r.label === label);
  if (!chosen.length) throw new Error(`No runs labelled ${label} on question set ${want}`);
  const overall = chosen.map((r) => r.summary.overall);
  const baseline = {
    label,
    index: chosen[0].index,
    mode: chosen[0].mode,
    questions_version: want,
    models: chosen[0].models,
    runs: chosen.map((r) => ({ run_id: r.run_id, date: r.date, summary: r.summary })),
    mean_overall: Math.round((overall.reduce((a, c) => a + c, 0) / overall.length) * 10) / 10,
    floor_overall: Math.min(...overall),
  };
  writeFileSync(path.join(ROOT, 'eval/baseline.json'), JSON.stringify(baseline, null, 2) + '\n');
  console.log(`\nSaved eval/baseline.json from ${chosen.length} ${label} runs: mean ${baseline.mean_overall}%, floor ${baseline.floor_overall}%.`);
}
