# Decision log

Newest first. Each entry: what was decided, the options considered, and why.

## 2026-12-15: An instant receiver in front of Trigger.dev

- **Problem:** once the bot ran in the cloud, 👀 and feedback clicks took up to 17 seconds. The bot's own work for a click was 0.5 seconds. The rest was Trigger.dev starting a run: 11 to 15 seconds in every run measured.
- **Options:** (a) accept it; (b) move the whole bot to a Supabase Edge Function; (c) put a small always-ready function in front that handles only 👀 and feedback, and passes questions on. **Chose (c).** It keeps Trigger.dev's retries, run history and schedules for the slow part. Trigger.dev's docs gave no setting that promises to remove the wait (read 2026-12-15).
- **How it stays safe:** the function checks Slack's signature itself. It forwards the request byte for byte, so Trigger.dev checks the same signature again and drops repeats by event ID. If Trigger.dev can't take a question, Slack gets an error and sends it again. If a click can't be saved, it goes to Trigger.dev, which still handles clicks.
- **Result:** the function answered Slack in about 0.2 seconds, and a click took about 0.6 seconds from arriving to "Feedback saved". Answers are no faster.
- **Trade-off:** Slack now depends on Supabase before anything else. If the project is paused, the bot is silent, where before it could say it couldn't reach the notes.

## 2026-12-15: The Slack bot runs in Trigger.dev's cloud

- **Before:** development mode only, so the bot answered only while a program ran on my laptop.
- **Deployed** to the free plan ($5 of usage a month, no credit card; trigger.dev/pricing, read 2026-12-15). Keys are production environment variables set by hand in the dashboard. The built bundle was scanned: no keys and none of the private redaction terms are in it.
- **Say so when it fails.** An error used to leave 👀 and silence. Now the thread gets one message on the last attempt: "I can't reach my notes right now" for the database, a general one otherwise. Database calls give up after 20 seconds so there is time to say it.
- **Keeping the free database awake.** Supabase pauses a free project with low activity over 7 days and says a few database requests a day is typically enough to prevent it (supabase.com/docs/guides/platform/free-project-pausing, read 2026-12-15). A scheduled task makes 2 small reads every 6 hours. Supabase doesn't promise this works.

## 2026-12-15: Find rare names, and stop rejecting correct quotes

- **Problem:** "What about Microsoft Teams?" got "Not in my notes", though one note lists it as an Airtable integration. Two causes. The passage ranked 14th by vector similarity and only 8 are read. And when it was read, the quote check often threw the correct answer away.
- **Quote check:** it turned bold markers into spaces, so "**Slack**, **Outlook**" never matched a quote of "Slack, Outlook". Markers are now removed instead. Replayed over 955 logged questions, 60 of the 84 quotes it had rejected now pass, and none that passed now fail.
- **Search options:** more vector results (10 or 12), fusing in keyword search, or keeping the 8 vector results and adding a few that contain the question's rarest words. **Chose the last, adding 2** (`sql/003_rare_words.sql`, mode `vector-rare`). Earlier keyword search hurt because fusion pushed good passages out and common words counted as much as rare ones. Here nothing is pushed out, and a word counts by how few passages contain it.
- **Result:** `docs/experiments.md`, round 4. 91.7% against 89.4%, at the cost of one refusal.

## 2026-12-15: Slack replies lead with the answer

- **Problem:** long Sources and Quotes lists repeated the same file paths and were hard to read on a phone.
- **Chose** the answer, then one closed `container` block ("Sources (3), quotes checked") with each note once, by title, and its quotes under it. The block holds at most 10 children (docs.slack.dev, container block, read 2026-12-15), so longer lists end with "And 4 more notes". "Searched for" appears only when the question was reworded.
- **Feedback** uses Slack's own `feedback_buttons` element. Buttons on older replies still work.
- Checked with Slack's `blocks.validate` and on a phone.

## 2026-12-15: Reword answers that mention passages, instead of changing the answer prompt

- **Problem:** some answers named the internal passages ("Passage 2 names Slack"), which means nothing to a reader.
- **Options:** (a) a new rule in the answer prompt (v3); (b) delete the phrase with a text pattern; (c) a second small Claude call that rewords only the answers that mention a passage. Results in `docs/experiments.md`, item 9.
- **Chose (c).** (a) fixed the wording but dropped the eval from 90.0% to 85.0% and broke a refusal in every run. (b) would leave broken sentences. (c) leaves every other answer untouched and scored 89.4% with every refusal held.
- **Safety:** quotes are checked before the reword and never change. If the reword fails or still mentions a passage, the original answer is sent. The original stays in the log row (`answer.raw`), and the extra tokens count in the logged cost.
- **Known risk:** the reworded text itself is not checked against the notes again. The instructions are to change nothing but the wording.

## 2026-12-15: 👀 reaction as the "got it" signal in Slack

- **Problem:** an answer takes several seconds, and when the local task isn't running nothing comes back at all. Both look the same to the person asking.
- **Options:** (a) post a "working on it" message and edit it later; (b) react to the question with an emoji. **Chose (b):** it adds no clutter to the thread and no extra notification.
- **Where it runs:** inside the task, after the duplicate check and after the bot confirms the thread is one it answers in. So 👀 means the bot is running and has the message. No 👀 means the task isn't running.
- **A failed reaction is logged and ignored**, so a missing permission or a retry never blocks the answer.
- **Needs the `reactions:write` bot scope** (docs.slack.dev, `reactions.add`, read 2026-12-15), so an app installed before this change must add the scope and be reinstalled.

## 2026-12-08: Harder questions go in a separate set; no graph search or corrective retry

- **Why:** the 30 questions mostly need one passage, and retrieval found an expected note for all of them. Harder questions test whether search still holds up when an answer needs facts from 2 or 3 linked notes.
- **Options:** (a) add them to `eval/questions.json` as v1.2; (b) keep them in their own file. **Chose (b)**, `eval/questions-multihop.json` (version `multihop-v1`): adding them to the main set would make every earlier score incomparable. `run-eval.js --questions` picks the file, `compare.js --questions multihop-v1` compares its runs, and the CI floor stays on v1.1.
- **Questions:** 7 answerable questions written from the notes, each with an expected answer and every note it needs, plus 2 the notes can't answer (one off-topic but close to the Meta deduplication notes, one asking for a price the notes say isn't published). The owner approved all 9 on 2026-12-08.
- **Result on the default setup:** 88.9% (83.3 to 94.4), no wrong answers, both refusals every run, at least one needed note in the top 8 for all 7. The misses were partial answers, not search misses (`docs/experiments.md`, item 8).
- **Graph search (following Obsidian links from the top hits) and notes-first hierarchical search: not started.** They fix notes that search fails to find, and the harder set showed none that cost points. They would also need the indexer to keep link targets, which it strips today.
- **Corrective retry (search again when the first search looks weak): skipped** for the same reason. Retrieval found a needed note for every answerable question in all 30-question runs and all harder-set runs, so a retry would have nothing to correct.
- **Next lever if quality matters more:** the answer step. Q20 and Q107 leave out a second fact that sits in a retrieved passage.

## 2026-12-08: No reranker

- **Tried:** vector search for the 30 closest chunks, Voyage `rerank-3` scores them against the question, the best 8 go to Claude (`src/rerank.js`, switch `--rerank` or `NOTES_RERANK=1`).
- **Provider:** OpenRouter serves `mongodb/rerank-3` on its `/api/v1/rerank` endpoint with the existing key, so no Voyage account was needed. Listed at $0.05 per million tokens (OpenRouter rerank catalog, `openrouter.ai/api/v1/rerank/models`, read 2026-12-08). Voyage's own page lists the same price with the first 200 million tokens free (docs.voyageai.com/docs/pricing, read 2026-12-04); that free allowance belongs to a direct Voyage account, and OpenRouter's catalog shows no free tier, so cost was counted at the list price.
- **Result:** 87.2% against 90.0% without it (3 runs each). It fixed Q10 in every run and broke the Q30 refusal in every run, and doubled the cost per question ($0.0013 against $0.0007). Retrieval recall was already 100%, so a reranker could only reorder passages that were already found. **Not adopted.** The code stays, off by default, for the harder question set or a larger index.

## 2026-12-08: Answer prompt v2 becomes the default; effort stays low

- **Problem:** 4 to 6 answers per run were right but partial: they gave the headline fact and left out a second condition the passage states.
- **Options:** (a) prompt v2, which asks for every condition, limit, exception, unit or recommendation the passage gives that bears on the question, and drops the two-to-five-sentence cap; (b) effort `medium` instead of `low` with the old prompt; (c) both. Each was measured on its own, 3 runs (`docs/experiments.md`, round 2). (c) was not run because (b) made things worse.
- **Chose (a).** 90.0% (88.3 to 91.7) against 89.4% (86.7 to 93.3), 6 of 6 refusals every run, partial answers down to 3 to 5 per run, cost per question $0.00067 against $0.00064. The gain is inside run-to-run noise, so this is "no worse and a better worst run", not a proven improvement. Median latency rose from 1.6 to 2.2 seconds because answers are longer. Effort `medium` scored 87.2%, missed a refusal once, cost 27% more and took 3.1 seconds.
- **Switches:** `--prompt v1|v2` and `--effort` on `run-eval.js`, or `NOTES_PROMPT` and `NOTES_EFFORT`; every history line records the settings it ran with. `eval/baseline.json` now holds the prompt v2 runs: mean 90.0%, CI floor 88.3%.
- **Slack bot (Build 2b):** it calls the same `askNotes`, so it picks up prompt v2 the next time its code is loaded. It has only ever run in Trigger.dev's development mode, which runs the local code, so a restarted `trigger dev` uses v2 at once. There is no production deployment to update; a future deploy would include v2. The 10 multi-turn cases passed 10 of 10 on the new default.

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

- **Scope (decided by the owner):** the `wiki/` folder of four Obsidian vaults: Google (ads, GA4 and Google Tag Manager tracking), Meta, Airtable, and local AI visibility. Not `raw/`, which holds copied articles and transcripts. 792 notes, about 580,000 words.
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
- **Anthropic directly rather than through OpenRouter for Claude:** the official SDK, structured JSON output guaranteed by the API, and exact usage numbers for the cost log. The owner approved a $5 credit purchase for it.

## 2026-12-04: Answers are JSON, and code checks every citation

- **Shape:** `{status: "answered" | "not_in_notes", answer, citations: [{passage, quote}]}`, enforced by the API's structured output (`output_config.format` with a zod schema).
- **Check:** a citation counts only if its passage number is one of the 8 retrieved and its quote appears in that passage (ignoring case, spacing and markdown symbols). Bad citations are dropped and flagged.
- **An answer with no valid citation is withheld** and returned as "Not in my notes", because nothing shows it came from the notes. This trades some correct answers for never showing an unsupported one; the eval reports how often it happens.
- **The prompt tells Claude to refuse when the passages cover the topic but not the exact fact**, which is the hard case (eval question 30).

## 2026-12-04: Every question writes one log row, shaped for a shared run log

- `question_log` stores the question, retrieved and cited chunk IDs, the answer JSON, refusal, citation check result, model, tokens in and out, embedding tokens, cost in dollars, latency and status. Failed questions are logged with their error. A logging failure prints a warning and never loses the answer.
- The column names (`workflow`, `status`, `error`, `cost_usd`, `latency_ms`, `input_tokens`, `output_tokens`, `model`) match what the planned observability build needs, so it can read this table directly or copy rows into a shared one.

## 2026-12-04: Eval design

- 30 questions approved by the owner: 24 with answers written from specific notes, 6 that should get "not in my notes" (5 off-topic, 1 near miss where the notes say their sources don't cover it).
- Some facts live in more than one note (for example Airtable's plan limits). Those questions list every note that states the fact, so citing any of them counts.
- Scores: answer accuracy (Claude judge, correct 1, partial 0.5, wrong 0, wrongly refused 0), whether a citation points to an expected note, whether an expected note was retrieved at all (separates search misses from answer misses), and correct refusals. The overall score is points out of 30.
- `--check-baseline` exits with an error if the overall score falls below `eval/baseline.json`, for use in CI once the repo is on GitHub.
