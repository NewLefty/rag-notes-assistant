#!/usr/bin/env node
import { DEFAULT_INDEX, DEFAULT_MODE } from './config.js';
import { askNotes, toMarkdown } from './ask.js';
import { buildIndex } from './build-index.js';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = rest[i + 1];
  rest.splice(i, v && !v.startsWith('--') ? 2 : 1);
  return v && !v.startsWith('--') ? v : true;
};

const usage = `Usage:
  node src/cli.js index [--index heading-v1|fixed-v1] [--dry-run]
  node src/cli.js ask "question" [--index heading-v1] [--mode vector-rare|vector|hybrid] [--json]`;

try {
  if (cmd === 'index') {
    const indexName = flag('index') || DEFAULT_INDEX;
    const dryRun = Boolean(flag('dry-run'));
    console.log(JSON.stringify(await buildIndex(indexName, { dryRun }), null, 2));
  } else if (cmd === 'ask') {
    const indexName = flag('index') || DEFAULT_INDEX;
    const mode = flag('mode') || DEFAULT_MODE;
    const json = Boolean(flag('json'));
    const question = rest.join(' ').trim();
    if (!question) throw new Error(usage);
    const result = await askNotes(question, { indexName, mode, source: 'cli' });
    console.log(json ? JSON.stringify(result, null, 2) : toMarkdown(result));
    if (!json) console.log(`\n(${result.latency_ms} ms, $${result.cost_usd.toFixed(5)}, ${indexName}, ${mode})`);
  } else {
    console.log(usage);
    process.exitCode = cmd ? 1 : 0;
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
