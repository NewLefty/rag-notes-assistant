import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { webhookSource } from '@trigger.dev/slack';
import { buildRewriteMessage, normalizeRewrite } from '../src/conversation.js';
import { answerBlocks, blocksAfterFeedback, cleanQuote, cleanText, handleSlackEvent, hashUser, noteName, parseSlackEvent, sourcesBlock, threadHistory } from '../src/slack.js';

const BOT = 'UBOT';
const envelope = (event, extra = {}) => ({
  type: 'event_callback',
  team_id: 'T1',
  event_id: 'Ev1',
  authorizations: [{ user_id: BOT }],
  event,
  ...extra,
});
const mention = (text, ts = '100.1', thread_ts) => envelope({ type: 'app_mention', channel: 'C1', user: 'U1', text: `<@${BOT}> ${text}`, ts, ...(thread_ts ? { thread_ts } : {}) });
const usage = { input_tokens: 400, output_tokens: 60 };

const answered = (logId = 'log-1') => ({
  status: 'answered',
  answer: 'Up to **100** runs per month per workspace.',
  citations: [{ vault: 'Airtable Brain', path: 'collaboration/plans-and-limits.md', heading: 'Automations', quote: '100 automation runs per month' }],
  retrieved: new Array(8).fill({}),
  log_id: logId,
});

// In-memory stand-ins for Slack, Claude and the database.
function fakeDeps(over = {}) {
  const claimed = new Set();
  const calls = { order: [], reactions: [], posts: [], updates: [], asks: [], rewrites: [], logs: [], feedback: [], released: [] };
  const deps = {
    calls,
    salt: 'test-salt',
    rateLimit: 30,
    claim: async (key) => (claimed.has(key) ? false : (claimed.add(key), true)),
    release: async (key) => (claimed.delete(key), calls.released.push(key)),
    countRecent: async () => 0,
    setFeedback: async (id, f) => calls.feedback.push([id, f]),
    rewrite: async (history, message) => (calls.rewrites.push({ history, message }), { action: 'search', question: message, clarifying_question: null, usage, model: 'claude-haiku-5-5' }),
    ask: async (question, opts) => (calls.asks.push({ question, opts }), answered()),
    logTurn: async (row) => (calls.logs.push(row), 'log-x'),
    slack: {
      replies: async () => [],
      post: async (channel, threadTs, text, blocks) => (calls.order.push('reply'), calls.posts.push({ channel, threadTs, text, blocks })),
      react: async (channel, ts, name) => (calls.order.push('react'), calls.reactions.push({ channel, ts, name })),
      update: async (channel, ts, blocks) => calls.updates.push({ channel, ts, blocks }),
    },
    ...over,
  };
  return deps;
}

test('the endpoint verifies Slack signatures the way Slack signs: HMAC-SHA256 of v0:timestamp:body, 5 minute window', () => {
  const { config, handshake } = webhookSource().verifier;
  assert.equal(config.signatureHeader, 'x-slack-signature');
  assert.equal(config.signingString.template, 'v0:{timestamp}:{body}');
  assert.equal(config.timestamp.source.name, 'x-slack-request-timestamp');
  assert.equal(config.timestamp.toleranceSeconds, 300);
  assert.equal(config.idempotencyField.name, 'event_id');
  assert.equal(handshake.matchValue, 'url_verification');
  // Slack's published example request (docs.slack.dev, "Verifying requests from Slack") signed with that template.
  const secret = '8f742231b10e8888abcd99yyyzzz85a5';
  const body = 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c';
  const sign = (s, b) => `${config.signature.field}=${createHmac('sha256', s).update(config.signingString.template.replace('{timestamp}', '1531420618').replace('{body}', b)).digest('hex')}`;
  assert.equal(sign(secret, body), 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503');
  assert.notEqual(sign('wrong-secret', body), 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503');
  assert.notEqual(sign(secret, body.replace('roadrunner', 'coyote')), 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503');
});

test('mentions, direct messages and thread replies are answered; bot messages and edits are not', () => {
  const m = parseSlackEvent(mention('How many runs?'));
  assert.equal(m.kind, 'message');
  assert.equal(m.text, 'How many runs?');
  assert.equal(m.threadTs, '100.1');
  assert.equal(m.needsBotInThread, false);

  const dm = parseSlackEvent(envelope({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'hi there', ts: '5.5' }));
  assert.equal(dm.kind, 'message');

  const reply = parseSlackEvent(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'and Team?', ts: '101.1', thread_ts: '100.1' }));
  assert.equal(reply.kind, 'message');
  assert.equal(reply.threadTs, '100.1');
  assert.equal(reply.needsBotInThread, true);

  assert.equal(parseSlackEvent(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'lunch?', ts: '1.1' })).kind, 'ignore');
  assert.equal(parseSlackEvent(envelope({ type: 'message', channel_type: 'im', channel: 'D1', bot_id: 'B1', user: BOT, text: 'answer', ts: '2.2' })).kind, 'ignore');
  assert.equal(parseSlackEvent(envelope({ type: 'message', subtype: 'message_changed', channel_type: 'im', channel: 'D1', user: 'U1', ts: '3.3' })).kind, 'ignore');
  assert.equal(parseSlackEvent(mention('')).kind, 'ignore');
});

test('a mention and the copy Slack sends as a message event share one key', () => {
  const a = parseSlackEvent(mention('How many runs?', '100.1'));
  const b = parseSlackEvent(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: `<@${BOT}> How many runs?`, ts: '100.1', thread_ts: '99.0' }, { event_id: 'Ev2' }));
  assert.equal(a.eventKey, b.eventKey);
});

test('a repeat delivery of the same message is answered once', async () => {
  const deps = fakeDeps();
  const first = await handleSlackEvent(mention('How many runs?'), deps);
  const second = await handleSlackEvent(mention('How many runs?'), deps);
  assert.equal(first.outcome, 'answered');
  assert.equal(second.outcome, 'duplicate');
  assert.equal(deps.calls.posts.length, 1);
  assert.equal(deps.calls.asks.length, 1);
});

test('a failed attempt frees its claim so the retry can answer', async () => {
  let fail = true;
  const deps = fakeDeps({
    ask: async () => {
      if (fail) throw new Error('Supabase paused');
      return answered();
    },
  });
  await assert.rejects(handleSlackEvent(mention('How many runs?'), deps), /Supabase paused/);
  assert.equal(deps.calls.released.length, 1);
  fail = false;
  const retry = await handleSlackEvent(mention('How many runs?'), deps);
  assert.equal(retry.outcome, 'answered');
  assert.equal(deps.calls.posts.length, 1);
});

const databaseDown = () => Object.assign(new Error('Claiming the Slack event failed: fetch failed'), { name: 'DatabaseError' });

test('when the database is down the thread is told once, on the last attempt, and the run still fails', async () => {
  const deps = fakeDeps({ claim: async () => { throw databaseDown(); } });
  await assert.rejects(handleSlackEvent(mention('How many runs?'), { ...deps, lastAttempt: false }), /fetch failed/);
  assert.equal(deps.calls.posts.length, 0);
  await assert.rejects(handleSlackEvent(mention('How many runs?'), { ...deps, lastAttempt: true }), /fetch failed/);
  assert.equal(deps.calls.posts.length, 1);
  assert.match(deps.calls.posts[0].text, /can't reach my notes right now/);
  assert.equal(deps.calls.posts[0].threadTs, '100.1');
  // Slack's second copy of a mention in a thread, and a thread the bot isn't in, stay quiet.
  const inThread = (text) => envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text, ts: '101.1', thread_ts: '100.1' });
  deps.slack.replies = async () => [{ ts: '100.2', bot_id: 'B1', text: 'answer' }];
  await assert.rejects(handleSlackEvent(inThread(`<@${BOT}> and Team?`), { ...deps, lastAttempt: true }));
  assert.equal(deps.calls.posts.length, 1);
  await assert.rejects(handleSlackEvent(inThread('and Team?'), { ...deps, lastAttempt: true }));
  assert.equal(deps.calls.posts.length, 2);
  deps.slack.replies = async () => [{ ts: '100.1', user: 'U2', text: 'team lunch?' }];
  await assert.rejects(handleSlackEvent(inThread('pizza'), { ...deps, lastAttempt: true }));
  assert.equal(deps.calls.posts.length, 2);
});

test('if the claim cannot be freed the person is told at once, because the retry would stay silent', async () => {
  const deps = fakeDeps({ ask: async () => { throw new Error('model overloaded'); }, release: async () => { throw databaseDown(); } });
  await assert.rejects(handleSlackEvent(mention('How many runs?'), { ...deps, lastAttempt: false }), /model overloaded/);
  assert.equal(deps.calls.posts.length, 1);
  assert.match(deps.calls.posts[0].text, /Something went wrong/);
});

test('a failure after the reply went out adds no apology and keeps the claim', async () => {
  const deps = fakeDeps({ countRecent: async () => 30, logTurn: async () => { throw databaseDown(); } });
  await assert.rejects(handleSlackEvent(mention('How many runs?'), { ...deps, lastAttempt: true }));
  assert.equal(deps.calls.posts.length, 1);
  assert.match(deps.calls.posts[0].text, /limit of 30/);
  assert.equal(deps.calls.released.length, 0);
});

test('a follow-up sends the thread to the rewrite step and searches the rewritten question', async () => {
  const replies = [
    { ts: '100.1', user: 'U1', text: `<@${BOT}> How many automation runs does Airtable's Free plan include?` },
    { ts: '100.2', user: BOT, bot_id: 'B1', text: '100 per month per workspace.' },
    { ts: '101.1', user: 'U1', text: 'What about Team?' },
  ];
  const deps = fakeDeps({
    slack: { ...fakeDeps().slack, replies: async () => replies, post: async (c, t, text, blocks) => deps.calls.posts.push({ text, blocks, t }) },
    rewrite: async (history, message) => {
      deps.calls.rewrites.push({ history, message });
      return { action: 'search', question: "How many automation runs does Airtable's Team plan include?", clarifying_question: null, usage, model: 'claude-haiku-5-5' };
    },
  });
  const out = await handleSlackEvent(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'What about Team?', ts: '101.1', thread_ts: '100.1' }), deps);
  assert.equal(out.outcome, 'answered');
  assert.deepEqual(deps.calls.rewrites[0].history, [
    { role: 'user', text: "How many automation runs does Airtable's Free plan include?" },
    { role: 'assistant', text: '100 per month per workspace.' },
  ]);
  assert.equal(deps.calls.asks[0].question, "How many automation runs does Airtable's Team plan include?");
  const extra = deps.calls.asks[0].opts.extra;
  assert.equal(extra.question, 'What about Team?');
  assert.equal(extra.thread_id, 'T1:C1:100.1');
  assert.equal(extra.slack_user_hash, hashUser('U1', 'test-salt'));
  assert.notEqual(extra.slack_user_hash, 'U1');
  assert.ok(deps.calls.asks[0].opts.rewriteCost > 0);
  assert.equal(deps.calls.posts[0].t, '100.1');
  assert.ok(JSON.stringify(deps.calls.posts[0].blocks).includes('Searched for: '));
});

test('the message gets an eyes reaction before the reply, once, and only when the bot will answer', async () => {
  const deps = fakeDeps();
  await handleSlackEvent(mention('How many runs?'), deps);
  await handleSlackEvent(mention('How many runs?'), deps);
  assert.deepEqual(deps.calls.reactions, [{ channel: 'C1', ts: '100.1', name: 'eyes' }]);
  assert.deepEqual(deps.calls.order, ['react', 'reply']);

  const other = fakeDeps();
  await handleSlackEvent(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'lunch?', ts: '9.2', thread_ts: '9.1' }), other);
  assert.equal(other.calls.reactions.length, 0);
});

test('a failed eyes reaction never stops the answer', async () => {
  const warnings = [];
  const deps = fakeDeps({ warn: (m) => warnings.push(m) });
  deps.slack.react = async () => { throw new Error('Slack reactions.add failed: missing_scope'); };
  const out = await handleSlackEvent(mention('How many runs?'), deps);
  assert.equal(out.outcome, 'answered');
  assert.equal(deps.calls.posts.length, 1);
  assert.equal(deps.calls.released.length, 0);
  assert.match(warnings[0], /missing_scope/);
});

test('a vague message gets one clarifying question, logged as a clarify turn', async () => {
  const deps = fakeDeps({
    rewrite: async () => ({ action: 'clarify', question: null, clarifying_question: 'Which limit: GBP description length, or Airtable automation runs?', usage, model: 'claude-haiku-5-5' }),
  });
  const out = await handleSlackEvent(mention("what's the limit?"), deps);
  assert.equal(out.outcome, 'clarify');
  assert.equal(deps.calls.asks.length, 0);
  assert.equal(deps.calls.posts[0].text, 'Which limit: GBP description length, or Airtable automation runs?');
  assert.equal(deps.calls.logs[0].turn_action, 'clarify');
  assert.ok(deps.calls.logs[0].cost_usd > 0);
});

test('thread replies in threads the bot is not in are ignored', async () => {
  const deps = fakeDeps({ slack: { ...fakeDeps().slack, replies: async () => [{ ts: '100.1', user: 'U2', text: 'team lunch?' }] } });
  const out = await handleSlackEvent(envelope({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'pizza', ts: '101.1', thread_ts: '100.1' }), deps);
  assert.equal(out.outcome, 'ignored');
  assert.equal(deps.calls.rewrites.length, 0);
});

test('past the hourly limit the bot says so and asks Claude nothing', async () => {
  const deps = fakeDeps({ countRecent: async () => 30 });
  const out = await handleSlackEvent(mention('How many runs?'), deps);
  assert.equal(out.outcome, 'rate_limited');
  assert.equal(deps.calls.rewrites.length, 0);
  assert.match(deps.calls.posts[0].text, /limit of 30/);
});

test('a thumbs-down click saves feedback and replaces the buttons', async () => {
  const deps = fakeDeps();
  const { blocks } = answerBlocks(answered('log-42'), { message: 'q', rewritten: 'q' });
  const click = { type: 'block_actions', actions: [{ type: 'feedback_buttons', action_id: 'feedback', value: 'down:log-42' }], channel: { id: 'C1' }, container: { message_ts: '100.2' }, message: { ts: '100.2', blocks } };
  const out = await handleSlackEvent(click, deps);
  assert.equal(out.outcome, 'feedback');
  assert.deepEqual(deps.calls.feedback, [['log-42', 'down']]);
  assert.equal(deps.calls.updates[0].blocks.some((b) => b.type === 'context_actions'), false);
  const old = parseSlackEvent({ ...click, actions: [{ action_id: 'feedback_up', value: 'log-7' }] });
  assert.deepEqual([old.feedback, old.logId], ['up', 'log-7']);
  assert.match(JSON.stringify(deps.calls.updates[0].blocks), /not helpful/);
  assert.deepEqual(deps.calls.updates[0].blocks.find((b) => b.type === 'container'), blocks[1]);
  assert.equal(blocksAfterFeedback(blocks, 'up').at(-1).elements[0].text.includes('helpful'), true);
});

test('answers become Slack blocks: answer first, one closed sources section, then buttons', () => {
  const { text, blocks } = answerBlocks(answered(), { message: 'What about Team?', rewritten: 'What about Team?' });
  assert.equal(text, 'Up to 100 runs per month per workspace.');
  assert.deepEqual(blocks.map((b) => b.type), ['section', 'container', 'context_actions']);
  assert.equal(blocks[0].text.text, 'Up to *100* runs per month per workspace.');
  assert.equal(blocks[1].is_collapsible, true);
  assert.equal(blocks[1].default_collapsed, true);
  assert.equal(blocks[1].title.text, 'Sources (1), quote checked');
  assert.equal(blocks.at(-1).elements[0].positive_button.value, 'up:log-1');
  const reworded = answerBlocks(answered(), { message: 'What about Team?', rewritten: 'How many runs on Team?' });
  assert.deepEqual(reworded.blocks.map((b) => b.type), ['section', 'context', 'container', 'context_actions']);
  const refused = answerBlocks({ status: 'not_in_notes', retrieved: new Array(8).fill({}), log_id: 'l' }, { message: 'Klaviyo?', rewritten: 'Klaviyo?' });
  assert.equal(refused.text, 'Not in my notes.');
  assert.deepEqual(refused.blocks.map((b) => b.type), ['section', 'context_actions']);
});

test('each note is listed once by its title, with its quotes under it and no raw markdown or file paths', () => {
  const basics = { vault: 'Airtable Brain', path: 'automations/automations-basics.md', heading: 'Automations Basics > Integrations' };
  const block = sourcesBlock([
    { ...basics, quote: 'Integrations: **Slack**, **Outlook**' },
    { ...basics, heading: 'Automations Basics', quote: '| Runs | 100 & up |' },
    { vault: 'Google Brain', path: 'sources/x.md', heading: 'Source: Set up consent mode', quote: 'before any\npage transition' },
  ]);
  assert.equal(block.title.text, 'Sources (2), quotes checked');
  assert.deepEqual(block.child_blocks.map((c) => c.text.text), [
    '*Automations Basics, Airtable*\n> "Integrations: Slack, Outlook"\n> "Runs | 100 &amp; up"',
    '*Set up consent mode, Google*\n> "before any page transition"',
  ]);
  assert.equal(noteName({ vault: 'Google Brain', path: 'queries/new-account.md', heading: 'new-account' }), 'New account, Google');
  assert.equal(cleanQuote('a **bold** word'), 'a bold word');
});

test('the sources section never passes 10 child blocks', () => {
  const cite = (n) => Array.from({ length: n }, (_, i) => ({ vault: 'Meta Brain', path: `n${i}.md`, heading: `Note ${i}`, quote: 'q' }));
  assert.equal(sourcesBlock(cite(10)).child_blocks.length, 10);
  const over = sourcesBlock(cite(13));
  assert.equal(over.child_blocks.length, 10);
  assert.match(over.child_blocks.at(-1).elements[0].text, /4 more notes/);
  assert.equal(over.title.text, 'Sources (13), quotes checked');
});

test('thread history keeps the last turns, strips the bot mention and drops the current message', () => {
  const replies = Array.from({ length: 14 }, (_, i) => ({ ts: `${i}`, user: i % 2 ? BOT : 'U1', ...(i % 2 ? { bot_id: 'B1' } : {}), text: `<@${BOT}> turn ${i}` }));
  const h = threadHistory(replies, { currentTs: '13', botUserId: BOT });
  assert.equal(h.length, 10);
  assert.equal(h.at(-1).text, 'turn 12');
  assert.equal(h.at(-1).role, 'user');
  assert.equal(cleanText(`<@${BOT}|notes>  what  about Meta?`, BOT), 'what about Meta?');
});

test('the rewrite prompt carries earlier turns and the latest message; a bad reply falls back to the message', () => {
  const msg = buildRewriteMessage([{ role: 'user', text: 'How does Google dedupe?' }, { role: 'assistant', text: 'By transaction ID.' }], 'What about Meta?');
  assert.match(msg, /User: How does Google dedupe\?\n\nAssistant: By transaction ID\./);
  assert.match(msg, /<latest_message>\nWhat about Meta\?\n<\/latest_message>/);
  assert.match(buildRewriteMessage([], 'hi'), /this is the first message/);
  assert.deepEqual(normalizeRewrite({ action: 'clarify', question: '', clarifying_question: '  ' }, 'tell me more'), { action: 'search', question: 'tell me more', clarifying_question: null });
  assert.equal(normalizeRewrite({ action: 'search', question: '', clarifying_question: '' }, 'x').question, 'x');
});
