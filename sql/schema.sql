-- Supabase Postgres schema for notes-assistant. Applied 2026-12-04 to a new free project.
-- Row level security is on with no policies: only the service-role key (used locally) can read or write.

create extension if not exists vector with schema extensions;

create table public.chunks (
  id text primary key,
  index_name text not null,
  vault text not null,
  path text not null,
  heading text not null,
  content text not null,
  token_estimate int not null,
  embedding extensions.vector(1024) not null,
  fts tsvector generated always as (to_tsvector('english', heading || ' ' || content)) stored,
  created_at timestamptz not null default now()
);
create index chunks_index_name_idx on public.chunks (index_name);
create index chunks_fts_idx on public.chunks using gin (fts);
alter table public.chunks enable row level security;

-- One row per question. Shaped so a later shared run log can read it: workflow, status, tokens, cost, latency, error.
create table public.question_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workflow text not null default 'notes-assistant',
  source text not null,
  run_id text,
  question text not null,
  index_name text not null,
  retrieval_mode text not null,
  retrieved_chunk_ids text[] not null default '{}',
  cited_chunk_ids text[] not null default '{}',
  answer jsonb,
  refused boolean,
  citations_valid boolean,
  model text,
  input_tokens int,
  output_tokens int,
  embed_tokens int,
  cost_usd numeric(12,6),
  latency_ms int,
  status text not null,
  error text
);
create index question_log_created_idx on public.question_log (created_at desc);
alter table public.question_log enable row level security;

-- Exact nearest-neighbour search (no approximate index: a few thousand rows per index scan in milliseconds).
create or replace function public.match_chunks_vector(query_embedding extensions.vector(1024), p_index_name text, match_count int)
returns table (id text, vault text, path text, heading text, content text, score float)
language sql stable security invoker set search_path = public, extensions
as $$
  select c.id, c.vault, c.path, c.heading, c.content, 1 - (c.embedding <=> query_embedding) as score
  from public.chunks c
  where c.index_name = p_index_name
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

-- Keyword search. The question's words are OR-ed (any word can match) and ranked by ts_rank_cd,
-- because AND-ing every word of a natural question finds almost nothing.
create or replace function public.match_chunks_keyword(query_text text, p_index_name text, match_count int)
returns table (id text, vault text, path text, heading text, content text, score float)
language sql stable security invoker set search_path = public, extensions
as $$
  with q as (
    select nullif(replace(plainto_tsquery('english', query_text)::text, '&', '|'), '')::tsquery as tsq
  )
  select c.id, c.vault, c.path, c.heading, c.content, ts_rank_cd(c.fts, q.tsq) as score
  from public.chunks c, q
  where c.index_name = p_index_name and q.tsq is not null and c.fts @@ q.tsq
  order by score desc
  limit match_count;
$$;

revoke execute on function public.match_chunks_vector(extensions.vector, text, int) from public, anon, authenticated;
revoke execute on function public.match_chunks_keyword(text, text, int) from public, anon, authenticated;
