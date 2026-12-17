import { createHash } from 'node:crypto';
import { askNotes, defaultDeps } from './ask.js';
import { DEFAULT_INDEX, DEFAULT_MODE, MODELS, requireEnv } from './config.js';
import { rewriteQuestion } from './conversation.js';
import { claudeCost, round6 } from './cost.js';
import { claimEvent, countRecentTurns, logQuestion, releaseEvent, setFeedback } from './store.js';
import { FEEDBACK_ACTION, blocksAfterFeedback, botIsIn, cleanText, parseSlackEvent, slackApi } from '../supabase/functions/slack-receiver/slack-events.js';

export { blocksAfterFeedback, cleanText, parseSlackEvent, slackApi };

// The Slack side of the notes assistant (Build 2b, demo). Trigger.dev's hosted endpoint checks Slack's
// signature, answers Slack within its 3 seconds and drops Slack's retries before any of this runs.
// This module decides what to do with a verified event: answer, ask a clarifying question, save feedback.

export const RATE_LIMIT_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;
const HISTORY_LIMIT = 10;

// Checked by Trigger.dev before a run starts, so ordinary channel chatter costs nothing: button clicks,
// @mentions, direct messages, and replies inside threads (the code then answers only threads it is in).
export const SLACK_FILTER =
  "event.type == 'block_actions' || event.event.type == 'app_mention' || (event.event.type == 'message' && event.event.bot_id == null && event.event.subtype == null && (event.event.channel_type == 'im' || event.event.thread_ts != null))";

export const hashUser = (userId, salt) => createHash('sha256').update(`${salt}:${userId}`).digest('hex');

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

// Slack's own thumbs up / thumbs down control (docs.slack.dev, feedback buttons element, read 2026-12-15).
export function feedbackBlock(logId) {
  const button = (feedback, text, label) => ({ text: { type: 'plain_text', text }, value: `${feedback}:${logId}`, accessibility_label: label });
  return {
    type: 'context_actions',
    block_id: 'feedback',
    elements: [
      {
        type: 'feedback_buttons',
        action_id: FEEDBACK_ACTION,
        positive_button: button('up', 'Helpful', 'Mark this answer as helpful'),
        negative_button: button('down', 'Not helpful', 'Mark this answer as not helpful'),
      },
    ],
  };
}

// "Automations Basics, Airtable" instead of "Airtable Brain / automations/automations-basics.md".
// The first part of a chunk's heading trail is the note's title; a note without one falls back to its file name.
export function noteName({ vault, path, heading }) {
  const file = path.replace(/\.md$/, '').split('/').pop();
  let title = (heading ?? '').split(' > ')[0].replace(/^Source:\s*/i, '').trim();
  if (!title || title === file) title = file.replace(/-/g, ' ').replace(/^./, (ch) => ch.toUpperCase());
  return `${clip(title, 100)}, ${vault.replace(/ Brain$/, '')}`;
}

// Takes the markdown out of a quote for display: bold markers, line breaks, and the outer pipes of a table row.
export const cleanQuote = (quote) =>
  quote.replace(/\*\*/g, '').replace(/\s+/g, ' ').replace(/^[\s|>]+|[\s|]+$/g, '');

// A container holds at most 10 child blocks (docs.slack.dev, container block, read 2026-12-15).
const MAX_CONTAINER_BLOCKS = 10;

// The closed "Sources (3), quotes checked" section: one block per note, its quotes underneath.
// Only citations that passed the quote check reach this point, so the title is always true.
export function sourcesBlock(citations) {
  const notes = new Map();
  for (const c of citations) {
    const key = `${c.vault}/${c.path}`;
    if (!notes.has(key)) notes.set(key, { name: noteName(c), quotes: [] });
    const { quotes } = notes.get(key);
    const quote = cleanQuote(c.quote);
    if (!quotes.includes(quote)) quotes.push(quote);
  }
  const all = [...notes.values()];
  const shown = all.length > MAX_CONTAINER_BLOCKS ? all.slice(0, MAX_CONTAINER_BLOCKS - 1) : all;
  const children = shown.map(({ name, quotes }) => ({
    type: 'section',
    text: { type: 'mrkdwn', text: clip([`*${escapeSlack(name)}*`, ...quotes.map((q) => `> "${escapeSlack(q)}"`)].join('\n')) },
  }));
  if (shown.length < all.length) {
    children.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `And ${all.length - shown.length} more notes.` }] });
  }
  return {
    type: 'container',
    block_id: 'sources',
    title: { type: 'plain_text', text: `Sources (${all.length}), ${citations.length === 1 ? 'quote' : 'quotes'} checked` },
    width: 'full',
    is_collapsible: true,
    default_collapsed: true,
    child_blocks: children,
  };
}

// The reply for one answered (or refused) question: the answer, what was searched if the question was
// reworded, the closed sources section, and the feedback buttons. Returns { text, blocks }; text is the
// notification fallback.
export function answerBlocks(result, { message, rewritten }) {
  const blocks = [];
  let text;
  if (result.status === 'not_in_notes') {
    text = 'Not in my notes.';
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Not in my notes.* The ${result.retrieved.length} closest passages don't answer this.` } });
  } else {
    text = result.answer.replace(/\*\*/g, '');
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: clip(toMrkdwn(result.answer)) } });
  }
  if (rewritten && rewritten !== message) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: clip(`Searched for: ${escapeSlack(rewritten)}`) }] });
  }
  if (result.status !== 'not_in_notes') blocks.push(sourcesBlock(result.citations));
  if (result.log_id) blocks.push(feedbackBlock(result.log_id));
  return { text, blocks };
}

// Puts 👀 on the person's message so they can see the bot has it and is working. It is only a signal:
// a failed reaction (missing permission, already there after a retry) must never stop the answer.
async function acknowledge(msg, deps) {
  try {
    await deps.slack.react(msg.channel, msg.ts, 'eyes');
  } catch (err) {
    // Usual case in the cloud: the instant receiver got there first.
    if (!err.message.includes('already_reacted')) deps.warn?.(`Could not add the eyes reaction: ${err.message}`);
  }
}

// Tells the person their question failed, instead of leaving them with 👀 and silence. Runs while
// something is already broken, so its own failure is only logged.
async function apologise(msg, err, deps) {
  try {
    if (msg.mentionCopy) return;
    if (msg.needsBotInThread && !botIsIn(await deps.slack.replies(msg.channel, msg.threadTs), msg)) return;
    const text =
      err.name === 'DatabaseError'
        ? "I can't reach my notes right now, so I can't answer this. Please ask again in a few minutes."
        : 'Something went wrong on my side, so I have no answer for this one. Please ask again in a few minutes.';
    await deps.slack.post(msg.channel, msg.threadTs, text);
  } catch (e) {
    deps.warn?.(`Could not post the failure message: ${e.message}`);
  }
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
  const started = Date.now();
  let claimed = false;
  let replied = false;
  try {
    claimed = await deps.claim(msg.eventKey);
    if (!claimed) return { outcome: 'duplicate', eventKey: msg.eventKey };
    const userHash = hashUser(msg.user, deps.salt);
    const reply = async (text, blocks) => {
      await deps.slack.post(msg.channel, msg.threadTs, text, blocks);
      replied = true;
    };

    const replies = msg.threadTs === msg.ts ? [] : await deps.slack.replies(msg.channel, msg.threadTs);
    if (msg.needsBotInThread && !botIsIn(replies, msg)) {
      return { outcome: 'ignored', reason: 'thread the bot is not in' };
    }
    await acknowledge(msg, deps);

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
    // Once a reply is out the claim stays, so a retry can't answer twice.
    if (!replied) {
      let canRetry = !deps.lastAttempt;
      if (claimed) {
        try {
          await deps.release(msg.eventKey);
        } catch (e) {
          // The retry would see this message as already claimed and stay silent.
          canRetry = false;
          deps.warn?.(`Could not free the claim: ${e.message}`);
        }
      }
      if (!canRetry) await apologise(msg, err, deps);
    }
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
    warn: console.warn,
  };
}
