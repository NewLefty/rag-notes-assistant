import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createReceiver, verifySlack } from '../supabase/functions/slack-receiver/receiver.js';
import { feedbackBlock } from '../src/slack.js';

const SECRET = 'test-secret';
const sign = (body, ts, secret = SECRET) => `v0=${createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')}`;

function setup(over = {}) {
  const calls = { reactions: [], updates: [], feedback: [], forwarded: [], warnings: [] };
  const work = [];
  const receive = createReceiver({
    secret: SECRET,
    slack: {
      react: async (...a) => calls.reactions.push(a),
      update: async (...a) => calls.updates.push(a),
      replies: async () => over.replies ?? [],
    },
    saveFeedback: async (...a) => calls.feedback.push(a),
    forward: async (body, headers) => (calls.forwarded.push({ body, headers }), new Response('', { status: 200 })),
    background: (p) => work.push(p),
    warn: (m) => calls.warnings.push(m),
    ...over,
  });
  const send = async (event, { form = false, secret, ts = Math.floor(Date.now() / 1000) } = {}) => {
    const body = form ? new URLSearchParams({ payload: JSON.stringify(event) }).toString() : JSON.stringify(event);
    const res = await receive(
      new Request('https://example.test/slack', {
        method: 'POST',
        body,
        headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', 'x-slack-request-timestamp': String(ts), 'x-slack-signature': sign(body, ts, secret) },
      }),
    );
    await Promise.all(work);
    return { res, body };
  };
  return { calls, send };
}

const envelope = (event) => ({ type: 'event_callback', team_id: 'T1', event_id: 'Ev1', authorizations: [{ user_id: 'UBOT' }], event });
const mention = envelope({ type: 'app_mention', channel: 'C1', user: 'U1', text: '<@UBOT> How many runs?', ts: '100.1' });
const threadReply = (text) => envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text, ts: '101.1', thread_ts: '100.1' });
const click = { type: 'block_actions', actions: [{ action_id: 'feedback', value: 'up:log-1' }], channel: { id: 'C1' }, container: { message_ts: '100.2' }, message: { blocks: [{ type: 'section' }, feedbackBlock('log-1')] } };

test('the receiver accepts only requests Slack signed in the last 5 minutes', async () => {
  // Slack's published example (docs.slack.dev, "Verifying requests from Slack").
  const example = {
    secret: '8f742231b10e8888abcd99yyyzzz85a5',
    timestamp: '1531420618',
    signature: 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503',
    body: 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c',
  };
  assert.equal(verifySlack({ ...example, now: 1531420618_000 }), true);
  assert.equal(verifySlack({ ...example, now: 1531420618_000 + 301_000 }), false);
  assert.equal(verifySlack({ ...example, secret: '', now: 1531420618_000 }), false);
  const { calls, send } = setup();
  assert.equal((await send(mention, { secret: 'wrong' })).res.status, 401);
  assert.equal((await send(mention, { ts: 1 })).res.status, 401);
  assert.deepEqual([calls.forwarded.length, calls.reactions.length], [0, 0]);
});

test("Slack's address check is answered with the challenge", async () => {
  const { res } = await setup().send({ type: 'url_verification', challenge: 'abc' });
  assert.deepEqual(await res.json(), { challenge: 'abc' });
});

test('a question gets 👀 at once and is passed on unchanged, with the headers Trigger.dev checks', async () => {
  const { calls, send } = setup();
  const { res, body } = await send(mention);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.reactions, [['C1', '100.1', 'eyes']]);
  assert.equal(calls.forwarded[0].body, body);
  assert.match(calls.forwarded[0].headers['x-slack-signature'], /^v0=/);
  assert.ok(calls.forwarded[0].headers['x-slack-request-timestamp']);
});

test('👀 goes on thread replies only where the bot is, and once for a mention in a thread', async () => {
  const inThread = setup({ replies: [{ bot_id: 'B1' }] });
  await inThread.send(threadReply('and Team?'));
  await inThread.send(threadReply('<@UBOT> and Team?'));
  assert.equal(inThread.calls.reactions.length, 1);
  const elsewhere = setup({ replies: [{ user: 'U2' }] });
  await elsewhere.send(threadReply('pizza'));
  assert.equal(elsewhere.calls.reactions.length, 0);
});

test('if Trigger.dev cannot take the question, Slack is asked to send it again', async () => {
  for (const forward of [async () => new Response('', { status: 503 }), async () => { throw new Error('timeout'); }]) {
    const { calls, send } = setup({ forward });
    assert.equal((await send(mention)).res.status, 502);
    assert.equal(calls.warnings.length, 1);
  }
});

test('a feedback click is saved and shown here, without a Trigger.dev run', async () => {
  const { calls, send } = setup();
  assert.equal((await send(click, { form: true })).res.status, 200);
  assert.deepEqual(calls.feedback, [['log-1', 'up']]);
  assert.match(JSON.stringify(calls.updates[0][2]), /Feedback saved/);
  assert.equal(calls.forwarded.length, 0);
});

test('a feedback click that cannot be saved is handed to Trigger.dev', async () => {
  const { calls, send } = setup({ saveFeedback: async () => { throw new Error('database down'); } });
  assert.equal((await send(click, { form: true })).res.status, 200);
  assert.equal(calls.forwarded.length, 1);
});

test("the bot's own messages and channel chatter go nowhere", async () => {
  const { calls, send } = setup();
  await send(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', bot_id: 'B1', text: 'answer', ts: '1.1', thread_ts: '1.0' }));
  await send(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'lunch?', ts: '2.2' }));
  assert.deepEqual([calls.forwarded.length, calls.reactions.length], [0, 0]);
});
