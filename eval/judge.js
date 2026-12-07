// Claude Sonnet 5.5 grades one answer against an expected answer. Shared by run-eval.js (30 questions)
// and run-conversations.js (multi-turn cases).

import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { anthropic } from '../src/answer.js';
import { MODELS } from '../src/config.js';
import { claudeCost, round6 } from '../src/cost.js';

const Verdict = z.object({
  verdict: z.enum(['correct', 'partial', 'wrong']),
  reason: z.string(),
});

export const JUDGE_RUBRIC = `You grade answers from a notes assistant against an expected answer written from the same notes.

- correct: states every key fact in the expected answer, with nothing that contradicts it. Extra accurate detail is fine. Different wording is fine.
- partial: gets the main point but misses a key fact, or adds a minor inaccuracy.
- wrong: misses the main point, contradicts the expected answer, or says the notes don't cover it.

Judge only against the expected answer, not your own knowledge. Give a one-sentence reason.`;

export async function judge(q, result) {
  const response = await anthropic().beta.messages.parse({
    model: MODELS.judge,
    max_tokens: 2000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: JUDGE_RUBRIC,
    messages: [
      {
        role: 'user',
        content: `Question: ${q.question}\n\nExpected answer: ${q.expected_answer}\n\nAssistant's answer: ${result.answer}`,
      },
    ],
    output_config: { effort: 'low', format: betaZodOutputFormat(Verdict) },
  });
  if (response.stop_reason === 'refusal' || !response.parsed_output) {
    throw new Error(`Judge gave no verdict (stop reason ${response.stop_reason})`);
  }
  return { ...response.parsed_output, cost_usd: round6(claudeCost(MODELS.judge, response.usage)) };
}
