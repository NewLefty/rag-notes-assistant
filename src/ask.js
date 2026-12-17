import { ANSWER_EFFORT, ANSWER_PROMPT, DEFAULT_INDEX, DEFAULT_MODE, MODELS, RERANK, TOP_K } from './config.js';
import { checkCitations, generateAnswer, mentionsPassages, rewordAnswer } from './answer.js';
import { claudeCost, embedCost, round6 } from './cost.js';
import { embed } from './embed.js';
import { rerank } from './rerank.js';
import { retrieve } from './retrieve.js';
import { keywordSearch, logQuestion, rareWordSearch, vectorSearch } from './store.js';

export const defaultDeps = {
  embedQuery: async (q) => {
    const { vectors, tokens } = await embed([q]);
    return { vector: vectors[0], tokens };
  },
  vectorSearch,
  keywordSearch,
  rareWordSearch,
  rerank,
  generateAnswer,
  rewordAnswer,
  logQuestion,
};

// Answers one question end to end and writes one row to question_log, whether it succeeds or fails.
// The row shape (workflow, status, tokens, cost_usd, latency_ms, error) is meant to be shared with
// other builds' run logs.
export async function askNotes(question, opts = {}) {
  const {
    indexName = DEFAULT_INDEX,
    mode = DEFAULT_MODE,
    k = TOP_K,
    prompt = ANSWER_PROMPT,
    effort = ANSWER_EFFORT,
    rerank: useRerank = RERANK,
    source = 'cli',
    runId = null,
    deps = defaultDeps,
    log = true,
  } = opts;
  const started = Date.now();
  const row = {
    workflow: 'notes-assistant',
    source,
    run_id: runId,
    question,
    index_name: indexName,
    retrieval_mode: mode,
    model: MODELS.answer,
  };
  let result;
  try {
    const { chunks, embedTokens, rerankTokens = 0 } = await retrieve(question, { indexName, mode, k, rerank: useRerank, deps });
    const { parsed, usage: answerUsage, model } = await deps.generateAnswer(question, chunks, { prompt, effort });
    const checked = checkCitations(parsed, chunks);
    const reworded = await hidePassages(checked, deps);
    const usage = {
      input_tokens: answerUsage.input_tokens + (reworded?.usage.input_tokens ?? 0),
      output_tokens: answerUsage.output_tokens + (reworded?.usage.output_tokens ?? 0),
    };
    const cost = claudeCost(model, usage) + embedCost(MODELS.embed, embedTokens) + embedCost(MODELS.rerank, rerankTokens);
    result = {
      question,
      status: checked.status,
      answer: checked.answer,
      citations: checked.citations,
      citations_valid: checked.citationsValid,
      downgraded: checked.downgraded,
      reworded: Boolean(reworded),
      rejected_citations: checked.rejected,
      retrieved: chunks.map((c) => ({ id: c.id, vault: c.vault, path: c.path, heading: c.heading, score: c.score })),
      usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, embed_tokens: embedTokens, rerank_tokens: rerankTokens },
      settings: { prompt, effort, rerank: useRerank },
      cost_usd: round6(cost),
      latency_ms: Date.now() - started,
    };
    Object.assign(row, {
      retrieved_chunk_ids: chunks.map((c) => c.id),
      cited_chunk_ids: [...new Set(checked.citations.map((c) => c.chunk_id))],
      answer: { status: checked.status, answer: checked.answer, citations: checked.citations, raw: parsed },
      refused: checked.status === 'not_in_notes',
      citations_valid: checked.citationsValid,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      embed_tokens: embedTokens,
      cost_usd: round6(cost),
      latency_ms: result.latency_ms,
      status: 'ok',
    });
  } catch (err) {
    Object.assign(row, { status: 'error', error: String(err.message || err).slice(0, 1000), latency_ms: Date.now() - started });
    if (log) await safeLog(deps, row);
    throw err;
  }
  if (log) result.log_id = await safeLog(deps, row);
  return result;
}

// Answers sometimes say "Passage 2 names Slack", which means nothing to a reader. Those get one reword.
// The quotes are already checked and stay as they are. If the reword fails, the original answer is kept.
async function hidePassages(checked, deps) {
  if (checked.status !== 'answered' || !mentionsPassages(checked.answer)) return null;
  try {
    const out = await deps.rewordAnswer(checked.answer);
    if (out.answer && !mentionsPassages(out.answer)) checked.answer = out.answer;
    return out;
  } catch (err) {
    process.stderr.write(`Warning: could not reword the answer: ${err.message}\n`);
    return null;
  }
}

async function safeLog(deps, row) {
  try {
    return await deps.logQuestion(row);
  } catch (err) {
    process.stderr.write(`Warning: could not write the question log row: ${err.message}\n`);
    return null;
  }
}

export function toMarkdown(result) {
  if (result.status === 'not_in_notes') {
    return `**Not in my notes.** The ${result.retrieved.length} closest passages don't answer this.${result.downgraded ? ' (The model drafted an answer but could not back it with a quote from the notes, so it was withheld.)' : ''}`;
  }
  const sources = [];
  for (const c of result.citations) {
    const label = `${c.vault} / ${c.path} > ${c.heading}`;
    if (!sources.includes(label)) sources.push(label);
  }
  const lines = [result.answer, '', '**Sources**'];
  sources.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  lines.push('', '**Quotes**');
  for (const c of result.citations) lines.push(`- "${c.quote}" (${c.path})`);
  if (!result.citations_valid) lines.push('', '_Some citations did not match the passages and were removed._');
  return lines.join('\n');
}
