// What the Trigger.dev task (src/slack.js) and the instant receiver (receiver.js) both need to know about
// Slack events. No packages, so it runs unchanged in Node and in a Supabase Edge Function.

export const FEEDBACK_ACTION = 'feedback';
// Replies sent before 2026-12-15 carry two plain buttons, which still work.
const OLD_FEEDBACK_ACTIONS = { feedback_up: 'up', feedback_down: 'down' };

export function cleanText(text = '', botUserId) {
  const mention = botUserId ? new RegExp(`<@${botUserId}(\\|[^>]*)?>`, 'g') : /^$/;
  return text.replace(mention, ' ').replace(/\s+/g, ' ').trim();
}

// Reads a feedback click. Slack sends the clicked button's value, written by feedbackBlock as "up:<log id>".
function parseFeedback(actions = []) {
  for (const a of actions) {
    if (OLD_FEEDBACK_ACTIONS[a.action_id]) return { feedback: OLD_FEEDBACK_ACTIONS[a.action_id], logId: a.value };
    const m = a.action_id === FEEDBACK_ACTION && /^(up|down):(.+)$/.exec(a.value ?? '');
    if (m) return { feedback: m[1], logId: m[2] };
  }
  return null;
}

// Sorts a verified Slack event into a feedback click, a message to answer, or something to ignore.
export function parseSlackEvent(event) {
  if (event?.type === 'block_actions') {
    const click = parseFeedback(event.actions);
    if (!click) return { kind: 'ignore', reason: 'not a feedback button' };
    return {
      kind: 'feedback',
      ...click,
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
    // Slack also sends a mention inside a thread as a plain message. That copy never apologises, so one
    // failure gives one apology.
    mentionCopy: isThreadReply && Boolean(botUserId) && (e.text ?? '').includes(`<@${botUserId}`),
    // One key per Slack message. Slack's retries, Trigger.dev run retries and the app_mention plus
    // message events Slack sends for one message all map to it.
    eventKey: `${event.team_id}:${e.channel}:${e.ts}`,
  };
}

// True when the bot has already posted in the thread.
export const botIsIn = (replies, msg) => replies.some((m) => m.bot_id || m.user === msg.botUserId);

// After a click: the same message, with the buttons swapped for a note of what was saved.
export function blocksAfterFeedback(blocks, feedback) {
  const kept = blocks.filter((b) => b.block_id !== 'feedback');
  kept.push({ type: 'context', elements: [{ type: 'mrkdwn', text: feedback === 'up' ? 'Feedback saved: 👍 helpful. Thanks.' : 'Feedback saved: 👎 not helpful. Thanks.' }] });
  return kept;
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
    react: (channel, ts, name) => call('reactions.add', { channel, timestamp: ts, name }),
  };
}
