import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { MODELS, requireEnv } from './config.js';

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

export function formatPassages(chunks) {
  return chunks
    .map((c, i) => `[Passage ${i + 1}] ${c.vault} / ${c.path} / ${c.heading}\n${c.content}`)
    .join('\n\n---\n\n');
}

export function buildUserMessage(question, chunks) {
  return `Passages from my notes:\n\n${formatPassages(chunks)}\n\n---\n\nQuestion: ${question}`;
}

const normalize = (s) =>
  s
    .toLowerCase()
    .replace(/[*_`#>|]/g, ' ')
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
export async function generateAnswer(question, chunks, { model = MODELS.answer } = {}) {
  const response = await anthropic().messages.parse({
    model,
    max_tokens: 4000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: buildUserMessage(question, chunks) }],
    output_config: { effort: 'low', format: zodOutputFormat(AnswerSchema) },
  });
  if (response.stop_reason === 'refusal') {
    throw new Error(`Model declined the request (${response.stop_details?.category ?? 'no category'})`);
  }
  if (response.stop_reason === 'max_tokens') throw new Error('Answer was cut off at max_tokens');
  if (!response.parsed_output) throw new Error('Model reply did not match the answer schema');
  return { parsed: response.parsed_output, usage: response.usage, model };
}
