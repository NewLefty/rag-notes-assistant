# Decision log

Newest first. Each entry: what was decided, the options considered, and why.

## 2026-12-04: Slack conversation on Trigger.dev (Build 2b, demo)

- **Goal:** ask the notes assistant in a test Slack workspace and have follow-ups understand the thread. One workspace, one test channel and direct messages. Not distributed, not production.
- **Receiving Slack's events. Options:** (a) Trigger.dev's hosted webhook endpoint with the Slack source from `@trigger.dev/slack`; (b) a small receiver of our own (for example a Netlify function) that checks the signature and calls `tasks.trigger()`; (c) Trigger.dev's `slack()` agent connector. **Chose (a).** Before our code runs it checks Slack's HMAC signature over the raw body with a 5 minute timestamp window, answers Slack's URL check, stores the delivery and acknowledges at once (Slack wants a 2xx "within three seconds"), and drops Slack's retries by `event_id` (Trigger.dev docs, webhooks pages updated 2026-11-17 and 2026-11-30, and the verifier config in `@trigger.dev/core` 4.9.3). Button clicks, which Slack sends as a form field, arrive on the same URL as parsed JSON. (b) needs a second host. (c) builds on Slack's agent surfaces (`agent_view`, split view), which Slack lists as "Available on paid plans" (Slack help center, "Manage AI agents and assistants in Slack", read 2026-12-04); the free test workspace gets a plain bot that answers in threads. A free workspace may install up to 10 apps, custom apps included (Slack help center, "Usage limits for free workspaces", read 2026-12-04).
- **`@trigger.dev/slack` imports the AI SDK (`ai`)** through the Trigger.dev SDK, so `ai` is installed even though this code never calls it.
- **Follow-ups. Options:** send the whole thread to the answer model; embed the last few turns with the new message; rewrite the new message into one standalone question first. **Chose the rewrite** (`src/conversation.js`, one Claude Haiku 5.5 call with a JSON shape: `search` with a question, or `clarify` with one question back). Retrieval sees one clean question, so the existing pipeline, its citation check and its eval stay unchanged, and the log shows exactly what was searched. The reply shows "Searched my notes for: ..." when the rewrite changed the wording. Cost about $0.0001 a turn.
- **Repeat deliveries.** Trigger.dev drops Slack's retries, but a run that fails is retried and Slack sends both an `app_mention` and a `message` event for a mention inside a thread. Each message is claimed in `slack_events` under one key (team, channel, message timestamp) before any work; a failed attempt frees its claim so the retry can answer.
- **Which messages get answered:** @mentions, direct messages, and replies inside threads the bot already answered in (so follow-ups don't need another @mention). Trigger.dev's subscriber filter drops other channel messages before a run starts, so they cost nothing.
- **Log:** one `question_log` row per turn, with `thread_id`, `rewritten_question`, `turn_action` (answer, clarify, rate_limited), rewrite tokens, `feedback` and a salted SHA-256 of the Slack user ID (`sql/002_slack.sql`). The rewrite's cost is added to `cost_usd`. Thumbs up and down buttons write `feedback` and replace themselves with a note of what was saved.
- **Limits:** 30 questions per person per hour, counted from the log. Retries capped at 2 attempts, 120 seconds per run.
- **Eval:** 10 multi-turn cases (`eval/conversations.json`): five follow-ups, one topic switch, one follow-up the notes don't cover, three vague messages that need a clarifying question. Each fixes the earlier turns as text, so a case tests one rewrite plus the unchanged answer pipeline. The 30-question eval still gates the answer pipeline itself.

## 2026-12-04: Default to heading chunks with vector-only search

- **Options:** the four combinations of heading or fixed chunks with hybrid or vector-only search, each run 3 times on the 30-question eval (results in `docs/experiments.md`).
- **Chose heading chunks, vector only.** It tied for the best average (89.4%, against 88.9% for fixed chunks, vector only) and was the only setup that refused all 6 unanswerable questions in every run. Hybrid search scored 4 to 7 points lower: the keyword half fills with chunks that share common words and pushes the exact passage out of the top 8. Hybrid stays available (`--mode hybrid`) for a later reranker experiment.

## 2026-12-04: Repeat every eval setup 3 times and gate CI on the lowest run

- **Problem:** two identical runs scored 85.0% and 81.7%. Haiku answers borderline questions differently from run to run, and the judge grades some answers partial one time and correct the next.
- **Chose:** compare setups on the average of 3 runs and report the range. `eval/baseline.json` records the default setup's runs; `--check-baseline` fails a run below the lowest of them (86.7%). Using the average as the bar would fail CI on normal variation. 3 runs cost about $0.20, so this is cheap.
- **Every run's summary is appended to `eval/history.jsonl`**, which is committed; `eval/compare.js` rebuilds the results table from it. Full per-question results stay in the ignored `eval/results/` folder.

## 2026-12-04: Fix the eval once, after a hand check, before any experiment

- The first run marked 4 correct answers as "cited another note": they cited source-summary notes (`wiki/sources/...`) that state the same fact as the note the question named. Each was checked by hand and added as an accepted source. Q18 was reworded from "a Free Airtable base" to "Airtable's Free plan", because the limits are per workspace and the judge marked a correct answer partial for saying so.
- This became question set v1.1, and every comparison uses it. The first run (v1) is kept in the history and the changelog, not mixed into the comparison.

## 2026-12-04: Known limit: long tables are split across chunks

- A note's long reference table (for example the Google Business Profile field table) is longer than one chunk, so it is split into pieces that share one heading. A question about one row can retrieve a neighbouring piece instead. Vector-only search handled the eval's table question; hybrid search did not. Repeating the table's header row in each piece, or one chunk per row for field tables, is the fix to try if this shows up again.

## 2026-12-04: Client names live in a private file, not in the code

- **Problem:** four lines in the notes name clients or describe private ad accounts. The redaction rules have to contain those names to remove them, and this repo is meant to be public.
- **Options:** (a) list the redactions in `src/config.js`; (b) leave the four notes out entirely; (c) keep the rules in an ignored local file.
- **Chose (c).** `redactions.local.json` is in `.gitignore`; `redactions.example.json` shows its shape. Indexing refuses to run without it, stops if a rule no longer matches its note (the note changed), and stops before saving anything if a banned term survives in any chunk. Tests use a fixture rule set, so they run without the private file.

## 2026-12-04: Index only the wiki/ folders, and skip each vault's hot.md

- **Scope (decided by Donald):** the `wiki/` folder of four Obsidian vaults: Google (ads, GA4 and Google Tag Manager tracking), Meta, Airtable, and local AI visibility. Not `raw/`, which holds copied articles and transcripts. 792 notes, about 580,000 words.
- **Scan before indexing:** every note was searched for client names, keys and tokens, account IDs, emails, phone numbers and private links, and every hit was read by hand. No secrets were found. `hot.md` in each vault is a working cache about the last update run, not knowledge, so it is excluded.

## 2026-12-04: Two chunkers, so the eval can say whether the note structure helps

- **Heading-based (`heading-v1`):** one chunk per heading section, with the heading trail ("Consent Mode v2 > Basic vs Advanced mode") written at the top of the chunk so both search methods see it. Sections under 300 estimated tokens merge with the next one; sections over 800 split at paragraph breaks with about 60 tokens of overlap. Result: 2,574 chunks, average 374 tokens.
- **Fixed-size (`fixed-v1`):** the note as one stream of words, cut every 420 estimated tokens with 60 tokens of overlap, headings ignored (the nearest heading is kept only as a citation label). Result: 2,856 chunks, average 371 tokens.
- **Why the sizes match:** the experiment should change one thing, how chunks are cut, not how big they are. The merge threshold was tuned (150, 250, 300, 350 tried) until the heading chunks averaged close to the fixed ones.
- **Token counts are estimates** (characters divided by 4), which is enough for sizing. Real token counts for cost come from the API's usage fields.

## 2026-12-04: Supabase Postgres with pgvector, exact search, a new free project

- **Options:** Pinecone or another vector database; pgvector in the existing license-lookup demo project; a new free Supabase project.
- **Chose a new project (`notes-assistant`).** Postgres holds the vectors, a full-text index and the question log in one place, which keeps hybrid search to two SQL functions and lets the log be queried with plain SQL later. A separate project keeps the demos apart. Cost $0 on the free plan; the index uses about 40 MB of 500 MB.
- **No approximate vector index.** Each search scans one index's 2,500 to 2,900 rows exactly, which takes milliseconds and never misses a match. HNSW would be the next step at around 100,000 rows.
- **Row level security on, no policies:** only the service-role key, kept in a local `.env`, can read or write.

## 2026-12-04: Hybrid retrieval with reciprocal rank fusion

- **Hybrid mode:** the top 24 by vector similarity and the top 24 by keyword rank are merged with reciprocal rank fusion (k = 60), and the top 8 go to Claude. Fusion uses ranks, not raw scores, because cosine similarity and keyword rank are on different scales.
- **Keyword query:** the question's words are OR-ed, not AND-ed. Postgres's default ANDs every word, which finds almost nothing for a full sentence.
- **Vector-only mode** stays available so the eval can measure what the keyword half adds. No reranker yet; it is the next experiment if retrieval misses.

## 2026-12-04: Models and providers

- **Answers:** Claude Haiku 5.5 (`claude-haiku-5-5`) through the Anthropic API, effort `low`. Answering from 8 short passages is grounded extraction, not hard reasoning, and Haiku costs $0.10 / $0.50 per million input / output tokens (platform.claude.com pricing page, read 2026-12-04), about $0.001 a question.
- **Judge:** Claude Sonnet 5.5 (`claude-sonnet-5-5`), $2 / $10 per million, a stronger model than the one it grades. It uses Anthropic's server-side fallback (`fallbacks: "default"`), so a rare safety decline is retried on another model instead of losing the verdict.
- **Embeddings:** voyage-4 (1,024 numbers per chunk) through OpenRouter at $0.06 per million tokens (OpenRouter embeddings catalog, read 2026-12-04), about $0.06 per full index build. OpenRouter was used because the key already existed, so no new account was needed.
- **Anthropic directly rather than through OpenRouter for Claude:** the official SDK, structured JSON output guaranteed by the API, and exact usage numbers for the cost log. Donald approved a $5 credit purchase for it.

## 2026-12-04: Answers are JSON, and code checks every citation

- **Shape:** `{status: "answered" | "not_in_notes", answer, citations: [{passage, quote}]}`, enforced by the API's structured output (`output_config.format` with a zod schema).
- **Check:** a citation counts only if its passage number is one of the 8 retrieved and its quote appears in that passage (ignoring case, spacing and markdown symbols). Bad citations are dropped and flagged.
- **An answer with no valid citation is withheld** and returned as "Not in my notes", because nothing shows it came from the notes. This trades some correct answers for never showing an unsupported one; the eval reports how often it happens.
- **The prompt tells Claude to refuse when the passages cover the topic but not the exact fact**, which is the hard case (eval question 30).

## 2026-12-04: Every question writes one log row, shaped for a shared run log

- `question_log` stores the question, retrieved and cited chunk IDs, the answer JSON, refusal, citation check result, model, tokens in and out, embedding tokens, cost in dollars, latency and status. Failed questions are logged with their error. A logging failure prints a warning and never loses the answer.
- The column names (`workflow`, `status`, `error`, `cost_usd`, `latency_ms`, `input_tokens`, `output_tokens`, `model`) match what the planned observability build needs, so it can read this table directly or copy rows into a shared one.

## 2026-12-04: Eval design

- 30 questions approved by Donald: 24 with answers written from specific notes, 6 that should get "not in my notes" (5 off-topic, 1 near miss where the notes say their sources don't cover it).
- Some facts live in more than one note (for example Airtable's plan limits). Those questions list every note that states the fact, so citing any of them counts.
- Scores: answer accuracy (Claude judge, correct 1, partial 0.5, wrong 0, wrongly refused 0), whether a citation points to an expected note, whether an expected note was retrieved at all (separates search misses from answer misses), and correct refusals. The overall score is points out of 30.
- `--check-baseline` exits with an error if the overall score falls below `eval/baseline.json`, for use in CI once the repo is on GitHub.
