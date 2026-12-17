import { createClient } from '@supabase/supabase-js';
import { requireEnv } from './config.js';

// Any failed database call, so the Slack bot can tell "my notes are unreachable" from other errors.
export class DatabaseError extends Error {
  name = 'DatabaseError';
}

// A database that is down can leave a request hanging. Give up in time to say so in the thread.
const TIMEOUT_MS = 20_000;
const fetchWithTimeout = (url, init = {}) => {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
};

let client;
function db() {
  if (!client) {
    requireEnv('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY');
    client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
      global: { fetch: fetchWithTimeout },
    });
  }
  return client;
}

function check({ data, error }, what) {
  if (error) throw new DatabaseError(`${what} failed: ${error.message}`);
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

export async function rareWordSearch(text, indexName, count) {
  return check(
    await db().rpc('match_chunks_rare_words', { query_text: text, p_index_name: indexName, match_count: count }),
    'Rare-word search',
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
  throw new DatabaseError(`Claiming the Slack event failed: ${error.message}`);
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
  if (error) throw new DatabaseError(`Counting recent turns failed: ${error.message}`);
  return count ?? 0;
}

export async function setFeedback(logId, feedback) {
  check(
    await db().from('question_log').update({ feedback, feedback_at: new Date().toISOString() }).eq('id', logId),
    'Saving feedback',
  );
}

// Two small reads, run on a schedule (trigger/keep-awake.js) so the free Supabase project isn't paused.
export async function pingDatabase() {
  const chunks = check(await db().from('chunks').select('id').limit(1), 'Reading a note');
  const turns = check(await db().from('question_log').select('created_at').order('created_at', { ascending: false }).limit(1), 'Reading the log');
  return { notes_found: chunks.length > 0, last_question_at: turns[0]?.created_at ?? null };
}
