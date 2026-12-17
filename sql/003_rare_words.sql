-- Rare-word search (2026-12-15). Finds chunks that contain the question's most unusual words, so a name
-- mentioned once in a long list ("Microsoft Teams") is found even when vector search ranks it too low.
-- Each word of the question counts by how few chunks contain it (inverse document frequency), so "Teams"
-- outweighs "Airtable". A chunk scores the sum for the words it contains; ties go to the shorter chunk.
-- Adds one function. Changes no table and no existing function.

create or replace function public.match_chunks_rare_words(query_text text, p_index_name text, match_count int)
returns table (id text, vault text, path text, heading text, content text, score float)
language sql stable security invoker set search_path = public, extensions
as $$
  with terms as (
    select to_tsquery('simple', quote_literal(lex)) as tsq
    from unnest(tsvector_to_array(to_tsvector('english', query_text))) as lex
  ),
  total as (select count(*)::float as n from public.chunks where index_name = p_index_name),
  weighted as (
    select t.tsq, ln(1 + (total.n - d.df + 0.5) / (d.df + 0.5)) as weight
    from terms t
    cross join total
    cross join lateral (
      select count(*)::float as df from public.chunks c where c.index_name = p_index_name and c.fts @@ t.tsq
    ) d
    where d.df > 0
  )
  select c.id, c.vault, c.path, c.heading, c.content, sum(w.weight)::float as score
  from public.chunks c
  join weighted w on c.fts @@ w.tsq
  where c.index_name = p_index_name
  group by c.id
  order by round(sum(w.weight)::numeric, 6) desc, length(c.content), c.id
  limit match_count;
$$;

revoke execute on function public.match_chunks_rare_words(text, text, int) from public, anon, authenticated;
