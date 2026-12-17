import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { blocksAfterFeedback, botIsIn, parseSlackEvent } from './slack-events.js';

// The instant front door for Slack. A Trigger.dev run takes 11 to 15 seconds to start (measured
// 2026-12-15), too slow for 👀 and for feedback clicks, so this answers those itself and passes every
// question on to Trigger.dev byte for byte. Trigger.dev then checks Slack's signature again and dedupes.

const MAX_AGE_S = 300;
// Slack wants an answer within 3 seconds and retries otherwise.
export const FORWARD_TIMEOUT_MS = 2500;
const FORWARDED_HEADERS = ['content-type', 'x-slack-signature', 'x-slack-request-timestamp', 'x-slack-retry-num', 'x-slack-retry-reason'];

// Slack's scheme: HMAC-SHA256 of "v0:timestamp:body" (docs.slack.dev, "Verifying requests from Slack").
export function verifySlack({ body, timestamp, signature, secret, now = Date.now() }) {
  if (!secret || !signature || !/^\d+$/.test(timestamp ?? '')) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_AGE_S) return false;
  const expected = Buffer.from(`v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}`);
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Button clicks arrive as a form field, everything else as JSON.
function readEvent(body, contentType = '') {
  try {
    return JSON.parse(contentType.includes('form-urlencoded') ? new URLSearchParams(body).get('payload') : body);
  } catch {
    return null;
  }
}

async function react(msg, { slack, warn }) {
  try {
    // Slack sends a mention inside a thread twice; the other copy gets the reaction.
    if (msg.mentionCopy) return;
    if (msg.needsBotInThread && !botIsIn(await slack.replies(msg.channel, msg.threadTs), msg)) return;
    await slack.react(msg.channel, msg.ts, 'eyes');
  } catch (err) {
    if (!err.message.includes('already_reacted')) warn(`Could not add the eyes reaction: ${err.message}`);
  }
}

// deps: secret, slack (slackApi), saveFeedback(logId, feedback), forward(body, headers) -> Response,
// background(promise) to keep working after the reply, warn(message).
export function createReceiver(deps) {
  const { secret, slack, saveFeedback, forward, background, warn } = deps;
  return async function receive(request) {
    if (request.method !== 'POST') return new Response('Not found', { status: 404 });
    const body = await request.text();
    const header = (name) => request.headers.get(name) ?? undefined;
    if (!verifySlack({ body, timestamp: header('x-slack-request-timestamp'), signature: header('x-slack-signature'), secret })) {
      return new Response('Bad signature', { status: 401 });
    }
    const event = readEvent(body, header('content-type'));
    if (!event) return new Response('Bad request', { status: 400 });
    if (event.type === 'url_verification') return Response.json({ challenge: event.challenge });

    const passOn = () => {
      const headers = Object.fromEntries(FORWARDED_HEADERS.map((n) => [n, header(n)]).filter(([, v]) => v));
      return forward(body, headers);
    };
    const parsed = parseSlackEvent(event);

    if (parsed.kind === 'feedback') {
      background(
        (async () => {
          try {
            await saveFeedback(parsed.logId, parsed.feedback);
            if (parsed.channel && parsed.messageTs && parsed.blocks.length) {
              await slack.update(parsed.channel, parsed.messageTs, blocksAfterFeedback(parsed.blocks, parsed.feedback));
            }
          } catch (err) {
            warn(`Feedback handed to Trigger.dev: ${err.message}`);
            const res = await passOn();
            if (!res.ok) warn(`Trigger.dev answered ${res.status} for a feedback click`);
          }
        })().catch((err) => warn(`Feedback click lost: ${err.message}`)),
      );
      return new Response('', { status: 200 });
    }

    if (parsed.kind === 'message') {
      background(react(parsed, deps));
      try {
        const res = await passOn();
        if (res.ok) return new Response('', { status: 200 });
        warn(`Trigger.dev answered ${res.status}`);
      } catch (err) {
        warn(`Could not reach Trigger.dev: ${err.message}`);
      }
      // Not a 2xx, so Slack sends the event again. Trigger.dev drops repeats by event ID.
      return new Response('Try again', { status: 502 });
    }

    return new Response('', { status: 200 });
  };
}
