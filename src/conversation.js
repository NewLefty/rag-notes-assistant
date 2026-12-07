import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { anthropic } from './answer.js';
import { MODELS } from './config.js';

// Turns the latest message of a conversation into one standalone question for retrieval, or decides to
// ask one clarifying question. One Claude Haiku call with a JSON shape. Retrieval and answering stay
// in ask.js, unchanged: this step only decides what to search for.

export const RewriteSchema = z.object({
  action: z.enum(['search', 'clarify']),
  question: z.string(),
  clarifying_question: z.string(),
});

export const REWRITE_PROMPT = `You prepare questions for a search over the user's own notes. The notes cover Google Ads, GA4 and Google Tag Manager tracking, Meta ads and the Conversions API, Airtable, and local AI visibility (Google Business Profile, Bing Places, reviews, schema).

You get the earlier turns of a chat thread and the user's latest message. Decide one of two actions.

search: turn the latest message into one standalone question that makes sense with no thread around it.
- Resolve words like "it", "that", "the other one", "what about X?" and "and on Team?" from the earlier turns.
- If the latest message is already standalone, return it unchanged.
- If the latest message changes topic, do not carry the old topic into the new question.
- Keep the user's wording and scope. Never answer the question and never add facts.
- Use search for questions outside the topics above too. The search step will say the notes don't cover them.

clarify: only when the latest message cannot be pinned to one specific question, even with the earlier turns. For example "how do I fix it?" or "what's the limit?" with nothing earlier that says what "it" or "the limit" is. Ask one short question, under 25 words. Offer at most three likely meanings, taken from the earlier turns when there are any.

Return the question in "question" for search (and "" in clarifying_question), or the clarifying question in "clarifying_question" for clarify (and "" in question).`;

const MAX_TURNS = 10;
const MAX_TURN_CHARS = 800;

// history: [{ role: 'user' | 'assistant', text }], oldest first.
export function buildRewriteMessage(history, message) {
  const turns = history
    .slice(-MAX_TURNS)
    .map((t) => `${t.role === 'assistant' ? 'Assistant' : 'User'}: ${t.text.slice(0, MAX_TURN_CHARS)}`)
    .join('\n\n');
  return `<earlier_turns>\n${turns || '(none, this is the first message)'}\n</earlier_turns>\n\n<latest_message>\n${message}\n</latest_message>`;
}

// Makes sure the reply is usable whatever the model put in the unused field.
export function normalizeRewrite(parsed, message) {
  if (parsed.action === 'clarify' && parsed.clarifying_question.trim()) {
    return { action: 'clarify', question: null, clarifying_question: parsed.clarifying_question.trim() };
  }
  return { action: 'search', question: parsed.question.trim() || message, clarifying_question: null };
}

export async function rewriteQuestion(history, message, { model = MODELS.answer } = {}) {
  const response = await anthropic().messages.parse({
    model,
    max_tokens: 1000,
    system: REWRITE_PROMPT,
    messages: [{ role: 'user', content: buildRewriteMessage(history, message) }],
    output_config: { effort: 'low', format: zodOutputFormat(RewriteSchema) },
  });
  if (response.stop_reason === 'refusal') {
    throw new Error(`Model declined the rewrite (${response.stop_details?.category ?? 'no category'})`);
  }
  if (!response.parsed_output) throw new Error('Rewrite reply did not match the schema');
  return { ...normalizeRewrite(response.parsed_output, message), usage: response.usage, model };
}
