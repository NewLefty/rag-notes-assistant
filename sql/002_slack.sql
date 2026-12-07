-- Build 2b: the notes assistant in Slack. Applied 2026-12-04 to the notes-assistant project.
-- One question_log row per Slack turn, plus a table that claims each Slack message once.

alter table public.question_log
  add column thread_id text,                -- Slack team:channel:thread_ts the turn belongs to
  add column slack_user_hash text,          -- SHA-256 of the Slack user ID with a private salt, never the raw ID
  add column rewritten_question text,       -- the standalone question sent to retrieval
  add column turn_action text,              -- answer, clarify or rate_limited
  add column rewrite_input_tokens int,
  add column rewrite_output_tokens int,
  add column feedback text check (feedback in ('up', 'down')),
  add column feedback_at timestamptz;

create index question_log_thread_idx on public.question_log (thread_id, created_at);
create index question_log_user_idx on public.question_log (slack_user_hash, created_at);

-- A message is claimed before any work starts. Slack retries, Trigger.dev run retries and the
-- app_mention and message events Slack sends for the same message all share one key
-- (team:channel:message ts), so each message is answered once.
create table public.slack_events (
  event_key text primary key,
  created_at timestamptz not null default now(),
  log_id uuid
);
alter table public.slack_events enable row level security;
