import { createHash } from 'node:crypto';
import { askNotes, defaultDeps } from './ask.js';
import { DEFAULT_INDEX, DEFAULT_MODE, MODELS, requireEnv } from './config.js';
import { rewriteQuestion } from './conversation.js';
import { claudeCost, round6 } from './cost.js';
import { claimEvent, countRecentTurns, logQuestion, releaseEvent, setFeedback } from './store.js';

// The Slack side of the notes assistant (Build 2b, demo). Trigger.dev's hosted endpoint checks Slack's
// signature, answers Slack within its 3 seconds and drops Slack's retries before any of this runs.
// This module decides what to do with a verified event: answer, ask a clarifying question, save feedback.

export const RATE_LIMIT_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;
const HISTORY_LIMIT = 10;
const FEEDBACK_ACTIONS = { feedback_up: 'up', feedback_down: 'down' };

// Checked by Trigger.dev before a run starts, so ordinary channel chatter costs nothing: button clicks,
// @mentions, direct messages, and replies inside threads (the code then answers only threads it is in).
export const SLACK_FILTER =
  "event.type == 'block_actions' || event.event.type == 'app_mention' || (event.event.type == 'message' && event.event.bot_id == null && event.event.subtype == null && (event.event.channel_type == 'im' || event.event.thread_ts != null))";

export const hashUser = (userId, salt) => createHash('sha256').update(`${salt}:${userId}`).digest('hex');

export function cleanText(text = '', botUserId) {
  const mention = botUserId ? new RegExp(`<@${botUserId}(\\|[^>]*)?>`, 'g') : /^$/;
  return text.replace(mention, ' ').replace(/\s+/g, ' ').trim();
}

// Sorts a verified Slack event into a feedback click, a message to answer, or something to ignore.
export function parseSlackEvent(event) {
  if (event?.type === 'block_actions') {
    const action = event.actions?.find((a) => FEEDBACK_ACTIONS[a.action_id]);
    if (!action) return { kind: 'ignore', reason: 'not a feedback button' };
    return {
      kind: 'feedback',
      feedback: FEEDBACK_ACTIONS[action.action_id],
      logId: action.value,
      channel: event.channel?.id ?? event.container?.channel_id,
      messageTs: event.container?.message_ts ?? event.message?.ts,
      blocks: event.message?.blocks ?? [],
    };
  }
  if (event?.type !== 'event_callback' || !event.event) return { kind: 'ignore', reason: `event type ${event?.type}` };
  const e = event.event;
  const botUserId = event.authorizations?.[0]?.user_id ?? null;
  if (e.bot_id || e.subtype || !e.user || e.user === botUserId) return { kind: 'ignore', reason: 'bot message or edit' };
  const isMention = e.type === 'app_mention';
  const isDm = e.type === 'message' && e.channel_type === 'im';
  const isThreadReply = e.type === 'message' && !isDm && Boolean(e.thread_ts);
  if (!isMention && !isDm && !isThreadReply) return { kind: 'ignore', reason: 'not addressed to the bot' };
  const text = cleanText(e.text, botUserId);
  if (!text) return { kind: 'ignore', reason: 'empty message' };
  return {
    kind: 'message',
    teamId: event.team_id,
    channel: e.channel,
    user: e.user,
    text,
    ts: e.ts,
    threadTs: e.thread_ts ?? e.ts,
    botUserId,
    // A thread reply that doesn't mention the bot is answered only in threads the bot is already in.
    needsBotInThread: isThreadReply,
    // One key per Slack message. Slack's retries, Trigger.dev run retries and the app_mention plus
    // message events Slack sends for one message all map to it.
    eventKey: `${event.team_id}:${e.channel}:${e.ts}`,
  };
}

// Thread messages before the current one, as conversation turns for the rewrite step.
export function threadHistory(replies, { currentTs, botUserId }) {
  return replies
    .filter((m) => m.ts !== currentTs && m.text)
    .map((m) => {
      const fromBot = Boolean(m.bot_id) || (botUserId && m.user === botUserId);
      return { role: fromBot ? 'assistant' : 'user', text: fromBot ? m.text : cleanText(m.text, botUserId) };
    })
    .slice(-HISTORY_LIMIT);
}

const escapeSlack = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toMrkdwn = (s) => escapeSlack(s).replace(/\*\*(.+?)\*\*/g, '*$1*');
const clip = (s, n = 2900) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function feedbackBlock(logId) {
  return {
    type: 'actions',
    block_id: 'feedback',
    elements: [
      { type: 'button', action_id: 'feedback_up', text: { type: 'plain_text', text: '👍 Helpful', emoji: true }, value: String(logId) },
      { type: 'button', action_id: 'feedback_down', text: { type: 'plain_text', text: '👎 Not helpful', emoji: true }, value: String(logId) },
    ],
  };
}

// The reply for one answered (or refused) question: answer, sources with quotes, what was searched,
// and the feedback buttons. Returns { text, blocks }; text is the notification fallback.
export function answerBlocks(result, { message, rewritten }) {
  const blocks = [];
  let text;
  if (result.status === 'not_in_notes') {
    text = 'Not in my notes.';
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Not in my notes.* The ${result.retrieved.length} closest passages don't answer this.` } });
  } else {
    text = result.answer;
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: clip(toMrkdwn(result.answer)) } });
    const sources = [];
    for (const c of result.citations) {
      const label = `${c.vault} / ${c.path} > ${c.heading}`;
      if (!sources.includes(label)) sources.push(label);
    }
    const lines = ['*Sources*', ...sources.map((s, i) => `${i + 1}. ${escapeSlack(s)}`), '*Quotes*'];
    for (const c of result.citations) lines.push(`> "${escapeSlack(c.quote)}" (${escapeSlack(c.path)})`);
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: clip(lines.join('\n')) } });
  }
  const context = rewritten && rewritten !== message ? `Searched my notes for: _${escapeSlack(rewritten)}_ · ` : '';
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `${context}Portfolio demo. Answers come only from my notes.` }] });
  if (result.log_id) blocks.push(feedbackBlock(result.log_id));
  return { text, blocks };
}

// After a click: the same message, with the buttons swapped for a note of what was saved.
export function blocksAfterFeedback(blocks, feedback) {
  const kept = blocks.filter((b) => b.type !== 'actions');
  kept.push({ type: 'context', elements: [{ type: 'mrkdwn', text: feedback === 'up' ? 'Feedback saved: 👍 helpful. Thanks.' : 'Feedback saved: 👎 not helpful. Thanks.' }] });
  return kept;
}

const threadId = (msg) => `${msg.teamId}:${msg.channel}:${msg.threadTs}`;

function slackRow(msg, extra) {
  return {
    workflow: 'notes-assistant',
    source: 'slack',
    run_id: msg.eventKey,
    question: msg.text,
    index_name: DEFAULT_INDEX,
    retrieval_mode: DEFAULT_MODE,
    model: MODELS.answer,
    status: 'ok',
    thread_id: threadId(msg),
    ...extra,
  };
}

// One Slack event, end to end. Every outside call comes in through deps, so tests run offline.
export async function handleSlackEvent(event, deps) {
  const parsed = parseSlackEvent(event);
  if (parsed.kind === 'ignore') return { outcome: 'ignored', reason: parsed.reason };

  if (parsed.kind === 'feedback') {
    await deps.setFeedback(parsed.logId, parsed.feedback);
    if (parsed.channel && parsed.messageTs && parsed.blocks.length) {
      await deps.slack.update(parsed.channel, parsed.messageTs, blocksAfterFeedback(parsed.blocks, parsed.feedback));
    }
    return { outcome: 'feedback', feedback: parsed.feedback, logId: parsed.logId };
  }

  const msg = parsed;
  if (!(await deps.claim(msg.eventKey))) return { outcome: 'duplicate', eventKey: msg.eventKey };
  const started = Date.now();
  try {
    const userHash = hashUser(msg.user, deps.salt);
    const reply = (text, blocks) => deps.slack.post(msg.channel, msg.threadTs, text, blocks);

    const replies = msg.threadTs === msg.ts ? [] : await deps.slack.replies(msg.channel, msg.threadTs);
    if (msg.needsBotInThread && !replies.some((m) => m.bot_id || m.user === msg.botUserId)) {
      return { outcome: 'ignored', reason: 'thread the bot is not in' };
    }

    if ((await deps.countRecent(userHash, HOUR_MS)) >= deps.rateLimit) {
      await reply(`You've reached the demo limit of ${deps.rateLimit} questions an hour. Try again a bit later.`);
      await deps.logTurn(slackRow(msg, { slack_user_hash: userHash, turn_action: 'rate_limited', latency_ms: Date.now() - started }));
      return { outcome: 'rate_limited' };
    }

    const history = threadHistory(replies, { currentTs: msg.ts, botUserId: msg.botUserId });
    const rw = await deps.rewrite(history, msg.text);
    const rewriteCost = claudeCost(rw.model, rw.usage);
    const common = {
      slack_user_hash: userHash,
      rewrite_input_tokens: rw.usage.input_tokens,
      rewrite_output_tokens: rw.usage.output_tokens,
    };

    if (rw.action === 'clarify') {
      await reply(rw.clarifying_question);
      await deps.logTurn(
        slackRow(msg, {
          ...common,
          turn_action: 'clarify',
          answer: { status: 'clarify', clarifying_question: rw.clarifying_question },
          cost_usd: round6(rewriteCost),
          latency_ms: Date.now() - started,
        }),
      );
      return { outcome: 'clarify', clarifying_question: rw.clarifying_question };
    }

    const result = await deps.ask(rw.question, {
      runId: msg.eventKey,
      extra: { ...common, question: msg.text, rewritten_question: rw.question, turn_action: 'answer', thread_id: threadId(msg) },
      rewriteCost,
    });
    const { text, blocks } = answerBlocks(result, { message: msg.text, rewritten: rw.question });
    await reply(text, blocks);
    return { outcome: 'answered', status: result.status, rewritten: rw.question, logId: result.log_id };
  } catch (err) {
    await deps.release(msg.eventKey);
    throw err;
  }
}

// askNotes runs unchanged. Its log row gets the Slack fields merged in, and its cost includes the rewrite.
export function askForSlack(question, { runId, extra, rewriteCost }) {
  return askNotes(question, {
    source: 'slack',
    runId,
    deps: {
      ...defaultDeps,
      logQuestion: (row) => defaultDeps.logQuestion({ ...row, ...extra, cost_usd: round6((row.cost_usd ?? 0) + rewriteCost) }),
    },
  });
}

export function slackApi(token, fetchImpl = fetch) {
  async function call(method, body, httpMethod = 'POST') {
    const url = new URL(`https://slack.com/api/${method}`);
    const init = { method: httpMethod, headers: { Authorization: `Bearer ${token}` } };
    if (httpMethod === 'GET') {
      for (const [k, v] of Object.entries(body)) url.searchParams.set(k, String(v));
    } else {
      init.headers['Content-Type'] = 'application/json; charset=utf-8';
      init.body = JSON.stringify(body);
    }
    const res = await fetchImpl(url, init);
    const data = await res.json();
    if (!data.ok) throw new Error(`Slack ${method} failed: ${data.error}`);
    return data;
  }
  return {
    replies: async (channel, ts) => (await call('conversations.replies', { channel, ts, limit: 50 }, 'GET')).messages ?? [],
    post: (channel, threadTs, text, blocks) =>
      call('chat.postMessage', { channel, thread_ts: threadTs, text, ...(blocks ? { blocks } : {}), unfurl_links: false }),
    update: (channel, ts, blocks) => call('chat.update', { channel, ts, blocks }),
  };
}

export function productionDeps() {
  requireEnv('SLACK_BOT_TOKEN', 'SLACK_USER_HASH_SALT');
  return {
    slack: slackApi(process.env.SLACK_BOT_TOKEN),
    claim: claimEvent,
    release: releaseEvent,
    countRecent: countRecentTurns,
    setFeedback,
    rewrite: rewriteQuestion,
    ask: askForSlack,
    logTurn: logQuestion,
    salt: process.env.SLACK_USER_HASH_SALT,
    rateLimit: RATE_LIMIT_PER_HOUR,
  };
}
