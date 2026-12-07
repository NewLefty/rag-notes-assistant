import { createClient } from '@supabase/supabase-js';
import { requireEnv } from './config.js';

let client;
function db() {
  if (!client) {
    requireEnv('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY');
    client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });
  }
  return client;
}

function check({ data, error }, what) {
  if (error) throw new Error(`${what} failed: ${error.message}`);
  return data;
}

export async function upsertChunks(rows, batchSize = 100) {
  for (let i = 0; i < rows.length; i += batchSize) {
    check(await db().from('chunks').upsert(rows.slice(i, i + batchSize)), 'Saving chunks');
  }
}

export async function existingChunkIds(indexName) {
  const ids = [];
  for (let from = 0; ; from += 1000) {
    const page = check(
      await db().from('chunks').select('id').eq('index_name', indexName).order('id').range(from, from + 999),
      'Listing chunks',
    );
    ids.push(...page.map((r) => r.id));
    if (page.length < 1000) return ids;
  }
}

export async function deleteChunks(ids) {
  for (let i = 0; i < ids.length; i += 200) {
    check(await db().from('chunks').delete().in('id', ids.slice(i, i + 200)), 'Removing old chunks');
  }
}

export async function vectorSearch(embedding, indexName, count) {
  return check(
    await db().rpc('match_chunks_vector', { query_embedding: embedding, p_index_name: indexName, match_count: count }),
    'Vector search',
  );
}

export async function keywordSearch(text, indexName, count) {
  return check(
    await db().rpc('match_chunks_keyword', { query_text: text, p_index_name: indexName, match_count: count }),
    'Keyword search',
  );
}

export async function logQuestion(row) {
  return check(await db().from('question_log').insert(row).select('id').single(), 'Logging the question').id;
}

// Slack (Build 2b). Claims a message before any work, so a repeat delivery is answered once.
// Returns false when the key was already claimed.
export async function claimEvent(eventKey) {
  const { error } = await db().from('slack_events').insert({ event_key: eventKey });
  if (!error) return true;
  if (error.code === '23505') return false;
  throw new Error(`Claiming the Slack event failed: ${error.message}`);
}

// Frees a claim after a failed attempt, so the run's retry can answer the message.
export async function releaseEvent(eventKey) {
  check(await db().from('slack_events').delete().eq('event_key', eventKey), 'Releasing the Slack event');
}

export async function countRecentTurns(userHash, sinceMs) {
  const { count, error } = await db()
    .from('question_log')
    .select('id', { count: 'exact', head: true })
    .eq('slack_user_hash', userHash)
    .gte('created_at', new Date(Date.now() - sinceMs).toISOString());
  if (error) throw new Error(`Counting recent turns failed: ${error.message}`);
  return count ?? 0;
}

export async function setFeedback(logId, feedback) {
  check(
    await db().from('question_log').update({ feedback, feedback_at: new Date().toISOString() }).eq('id', logId),
    'Saving feedback',
  );
}
