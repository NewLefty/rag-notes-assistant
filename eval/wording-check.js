#!/usr/bin/env node
// Asks the question that made Slack replies say "Passage 2 names Slack", over and over, and counts how
// often the answer mentions the internal passages. The 30-question eval rarely triggers it.
//
//   node eval/wording-check.js [--prompts v2] [--times 30]

import { mentionsPassages } from '../src/answer.js';
import { askNotes } from '../src/ask.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const prompts = opt('prompts', 'v2').split(',');
const times = Number(opt('times', 30));

const QUESTION = 'Is there any direct integration between Airtable and Slack?';
const AT_ONCE = 5;

let cost = 0;
for (const prompt of prompts) {
  let leaks = 0;
  let answered = 0;
  let refused = 0;
  let reworded = 0;
  for (let done = 0; done < times; done += AT_ONCE) {
    const batch = Math.min(AT_ONCE, times - done);
    const results = await Promise.all(Array.from({ length: batch }, () => askNotes(QUESTION, { prompt, source: 'eval', runId: 'wording-check', log: false })));
    for (const r of results) {
      cost += r.cost_usd;
      if (r.status !== 'answered') refused++;
      else {
        answered++;
        if (r.reworded) reworded++;
        if (mentionsPassages(r.answer)) leaks++;
      }
    }
  }
  console.log(`prompt ${prompt}: ${leaks} of ${answered} answers mention the passages (${reworded} reworded, ${refused} refused)`);
}
console.log(`Cost $${cost.toFixed(4)}`);
