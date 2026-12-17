// Supabase Edge Function: the instant receiver for the notes assistant's Slack app (portfolio demo).
// JWT checking is off because Slack can't send one; receiver.js checks Slack's signature instead.
// Secrets to set in Supabase: SLACK_SIGNING_SECRET, SLACK_BOT_TOKEN, TRIGGER_SLACK_URL.
// Supabase provides SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY itself.
import { FORWARD_TIMEOUT_MS, createReceiver } from './receiver.js';
import { slackApi } from './slack-events.js';

// Provided by Supabase: keeps the function alive until the work is done, after Slack has its answer.
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

const env = (name: string) => Deno.env.get(name) ?? '';

async function saveFeedback(logId: string, feedback: string) {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/question_log?id=eq.${encodeURIComponent(logId)}`, {
    method: 'PATCH',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ feedback, feedback_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Saving feedback failed (${res.status})`);
}

Deno.serve(
  createReceiver({
    secret: env('SLACK_SIGNING_SECRET'),
    slack: slackApi(env('SLACK_BOT_TOKEN')),
    saveFeedback,
    forward: (body: string, headers: Record<string, string>) =>
      fetch(env('TRIGGER_SLACK_URL'), { method: 'POST', body, headers, signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS) }),
    background: (work: Promise<unknown>) => EdgeRuntime.waitUntil(work),
    warn: (message: string) => console.warn(message),
  }),
);
