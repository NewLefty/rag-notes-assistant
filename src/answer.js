import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { ANSWER_EFFORT, ANSWER_PROMPT, MODELS, requireEnv } from './config.js';

export const NOT_IN_NOTES = 'Not in my notes.';

export const AnswerSchema = z.object({
  status: z.enum(['answered', 'not_in_notes']),
  answer: z.string(),
  citations: z.array(
    z.object({
      passage: z.number().int(),
      quote: z.string(),
    }),
  ),
});

export const SYSTEM_PROMPT = `You answer questions using only the numbered passages from the user's notes that come with each question.

Rules:
- Use only facts stated in the passages. Do not add anything from your own knowledge, even if you are sure it is true.
- If the passages do not answer the question, set status to "not_in_notes", set answer to "${NOT_IN_NOTES}", and return no citations. Do this when the passages cover the topic but not the specific fact asked for.
- If they answer only part of it, answer that part and say what the notes do not cover.
- Every fact in the answer needs a citation: the passage number and a short quote copied word for word from that passage (5 to 25 words, no ellipses, no changes).
- Keep answers short and plain: two to five sentences, or a short list.
- If passages disagree, say so and cite both.`;

// v2 (2026-12-08 experiment): asks for every condition and limit the passage gives, because the eval's
// misses were answers that stopped at the headline fact.
export const SYSTEM_PROMPT_V2 = SYSTEM_PROMPT.replace(
  '- Keep answers short and plain: two to five sentences, or a short list.',
  `- Answer completely: when a passage gives a condition, limit, exception, unit or recommendation that bears on what was asked, include it (for example a character limit and what the field must not contain, or which of two options is recommended). Leave out details that don't bear on the question.
- Keep the wording plain: two to six sentences, or a short list.`,
);

// v3 (2026-12-15 experiment, not the default): tells Claude to keep passage numbers out of the answer,
// after Slack replies said "Passage 2 names Slack". It worked but cost accuracy; see rewordAnswer.
export const SYSTEM_PROMPT_V3 = `${SYSTEM_PROMPT_V2}
- The reader never sees the passages or their numbers. Put passage numbers only in the citations. In the answer, state the facts directly, and write "the notes" if you need to refer to the source.`;

export const PROMPTS = { v1: SYSTEM_PROMPT, v2: SYSTEM_PROMPT_V2, v3: SYSTEM_PROMPT_V3 };

// True when an answer mentions the passages themselves ("Passage 2", "the automations basics passage").
export const mentionsPassages = (answer = '') => /\bpassages?\b/i.test(answer);

export function formatPassages(chunks) {
  return chunks
    .map((c, i) => `[Passage ${i + 1}] ${c.vault} / ${c.path} / ${c.heading}\n${c.content}`)
    .join('\n\n---\n\n');
}

export function buildUserMessage(question, chunks) {
  return `Passages from my notes:\n\n${formatPassages(chunks)}\n\n---\n\nQuestion: ${question}`;
}

// Bold, italic and code markers are removed, not turned into spaces: "**Slack**, **Outlook**" has to match a
// quote of "Slack, Outlook" (fixed 2026-12-15; a space before the comma made correct quotes fail).
const normalize = (s) =>
  s
    .toLowerCase()
    .replace(/[*_`]/g, '')
    .replace(/[#>|]/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();

// Checks every citation against the passages that were actually retrieved. A citation is valid when its
// passage number exists and its quote appears in that passage. An "answered" reply with no valid citation
// is turned into "not in my notes", because nothing shows the answer came from the notes.
export function checkCitations(parsed, chunks) {
  const checked = parsed.citations.map((c) => {
    const chunk = chunks[c.passage - 1];
    const quoteFound = Boolean(chunk && c.quote.trim() && normalize(chunk.content).includes(normalize(c.quote)));
    return {
      passage: c.passage,
      quote: c.quote,
      valid: Boolean(chunk) && quoteFound,
      chunk_id: chunk?.id ?? null,
      vault: chunk?.vault ?? null,
      path: chunk?.path ?? null,
      heading: chunk?.heading ?? null,
    };
  });
  const valid = checked.filter((c) => c.valid);
  const allValid = checked.every((c) => c.valid);
  if (parsed.status === 'not_in_notes') {
    return { status: 'not_in_notes', answer: NOT_IN_NOTES, citations: [], citationsValid: checked.length === 0, downgraded: false, rejected: checked.filter((c) => !c.valid) };
  }
  if (!valid.length) {
    return { status: 'not_in_notes', answer: NOT_IN_NOTES, citations: [], citationsValid: false, downgraded: true, rejected: checked };
  }
  return { status: 'answered', answer: parsed.answer, citations: valid, citationsValid: allValid, downgraded: false, rejected: checked.filter((c) => !c.valid) };
}

let client;
export function anthropic() {
  if (!client) {
    requireEnv('ANTHROPIC_API_KEY');
    client = new Anthropic();
  }
  return client;
}

// One Claude call. Returns the parsed reply and the usage block for cost logging.
export function buildAnswerRequest(question, chunks, { model = MODELS.answer, prompt = ANSWER_PROMPT, effort = ANSWER_EFFORT } = {}) {
  if (!PROMPTS[prompt]) throw new Error(`Unknown prompt version ${prompt}`);
  return {
    model,
    max_tokens: 4000,
    system: PROMPTS[prompt],
    messages: [{ role: 'user', content: buildUserMessage(question, chunks) }],
    output_config: { effort, format: zodOutputFormat(AnswerSchema) },
  };
}

export async function generateAnswer(question, chunks, opts = {}) {
  const request = buildAnswerRequest(question, chunks, opts);
  const { model } = request;
  const response = await anthropic().messages.parse(request);
  if (response.stop_reason === 'refusal') {
    throw new Error(`Model declined the request (${response.stop_details?.category ?? 'no category'})`);
  }
  if (response.stop_reason === 'max_tokens') throw new Error('Answer was cut off at max_tokens');
  if (!response.parsed_output) throw new Error('Model reply did not match the answer schema');
  return { parsed: response.parsed_output, usage: response.usage, model };
}

const REWORD_PROMPT = `You edit one answer written from someone's notes. The reader never sees the numbered passages it was written from, so the answer must not mention passages or their numbers.

Rewrite only the wording that mentions them: state the fact directly, or say "the notes". Keep every fact, number, name, limit and caveat, and change nothing else. Add nothing.`;

// Rewords an answer that mentions the internal passages. Used only when mentionsPassages() finds one,
// so every other answer goes out exactly as the answer step wrote it.
export async function rewordAnswer(answer, { model = MODELS.answer } = {}) {
  const response = await anthropic().messages.parse({
    model,
    max_tokens: 2000,
    system: REWORD_PROMPT,
    messages: [{ role: 'user', content: answer }],
    output_config: { effort: 'low', format: zodOutputFormat(z.object({ answer: z.string() })) },
  });
  return { answer: response.parsed_output?.answer?.trim() || null, usage: response.usage, model };
}
