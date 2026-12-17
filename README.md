# RAG notes assistant

**Portfolio project, not production.** A question-answering assistant over my own marketing knowledge base: about 800 Obsidian notes on Google Ads, GA4 and Google Tag Manager tracking, Meta ads and the Conversions API, Airtable, and local AI visibility. Every answer cites the note and heading it came from, with a quote that code checks against the notes. When the notes don't cover a question, it says "Not in my notes" instead of guessing.

The command-line tool runs locally and as an MCP tool (`ask_notes`) that Claude Code or Claude Desktop can call, and as a Slack bot demo that holds a conversation in a thread and runs in the cloud (see [Use it in Slack](#use-it-in-slack-demo)). It is not a production service.

## Status

- **Built and tested 2026-12-04** (command line, MCP tool and Slack conversation). Search and answer settings were re-tested on 2026-12-08 and 2026-12-15.
- **Running in the cloud since 2026-12-15:** the Slack bot answers from Supabase and Trigger.dev, both on free plans, with nothing running on my laptop. It is a demo in one test workspace and only I use it.
- **Real:** the notes, the index (Supabase Postgres with pgvector), the Claude and voyage-4 API calls, the eval runs and their scores.
- **Not included in this repo:** the notes themselves, the private redaction list, `.env`, and per-run eval result files. No CI yet.

```mermaid
flowchart LR
    N["792 notes"] --> C["Split at headings"] --> V[("Supabase<br/>pgvector")]
    Q["Question<br/>CLI, MCP or Slack"] --> R["Find up to<br/>10 passages"]
    V --> R --> A["Claude answers<br/>with quotes"] --> K{"Quotes found<br/>in the notes?"}
    K -- yes --> S["Answer with sources"]
    K -- no --> X["Not in my notes"]
```


```
$ node src/cli.js ask "How long does Meta's deduplication window last for browser and server events?"
Meta deduplicates a server or browser event if it is received within 48 hours of the first event carrying that event_id.

Sources
1. Meta Brain / tracking/event-deduplication.md > Event Deduplication

Quotes
- "deduplicated if received within 48 hours of the first event carrying that event_id." (tracking/event-deduplication.md)

$ node src/cli.js ask "How do I set up an abandoned cart flow in Klaviyo?"
Not in my notes. The 8 closest passages don't answer this.
```

## Results

Measured on 30 questions written from the notes (24 with known answers, 6 the notes can't answer), each setup run 3 times. Full write-up and changelog: [docs/experiments.md](docs/experiments.md).

| Setup | Overall | Correct "not in my notes" (of 6) |
|---|---|---|
| Heading chunks, hybrid search | 82.8% | 6.0 |
| Fixed-size chunks, hybrid search | 85.0% | 5.3 |
| Fixed-size chunks, vector only | 88.9% | 5.3 |
| Heading chunks, vector only | 89.4% | 6 every run |
| Same, with the "answer completely" prompt (default 2026-12-08 to 2026-12-15) | 90.0% | 6 every run |
| **Same, plus 2 rare-word matches and a fixed quote check (default since 2026-12-15)** | **91.7%** | **5 every run** |
| Same, with effort medium instead of the new prompt | 87.2% | 5.7 |
| Same, with the new prompt and a reranker | 87.2% | 5.0 |

What it showed:
- Splitting notes at their headings made no measurable difference compared with fixed-size chunks of the same average size. Retrieval found an expected note for every answerable question either way.
- Adding keyword search to vector search lowered scores by 4 to 7 points on these notes, because common words pulled in loosely related passages.
- No answer was graded wrong in any of the 21 comparison runs. Misses were partial answers that left out a second fact, plus a few refusals.
- Asking for every condition and limit the passage gives cut partial answers from 4 to 6 per run to 3 to 5. The gain (0.6 points) is inside run-to-run noise, but its worst run was better, so it became the default.
- On 9 harder questions that need facts from 2 or 3 linked notes, the default scored 88.9% (83.3 to 94.4) with no wrong answers and both refusals held. Search still found a needed note every time, so link-following search wasn't built.
- Adding 2 passages that contain the question's rarest words, and fixing a quote check that rejected correct quotes from bold lists, raised answer accuracy from 86.8% to 93.8%. It also lost one refusal: on a near-miss question the assistant now explains that the notes don't cover it instead of saying only "Not in my notes".
- Letting Claude think more (effort medium) and reranking 30 candidates with Voyage rerank-3 both scored lower. The reranker fixed one question and made the assistant answer one it should refuse, at twice the cost per question.

## How it works

1. **Ingest.** Reads the `wiki/` folder of four Obsidian vaults (792 notes, about 580,000 words), drops working-cache files, removes client names listed in a private redaction file, strips frontmatter and link syntax.
2. **Chunk.** Splits each note at its headings, merging short sections and splitting long ones (300 to 800 estimated tokens, about 60 tokens of overlap), with the heading trail written at the top of each chunk. A fixed-size chunker is kept for comparison.
3. **Embed and store.** voyage-4 embeddings (1,024 numbers per chunk) in Supabase Postgres with pgvector, plus a full-text index for hybrid search.
4. **Retrieve.** The 8 closest chunks by vector similarity, plus up to 2 more that contain the question's rarest words, so a name mentioned once in a long list is still found. Hybrid mode fuses vector and keyword results with reciprocal rank fusion.
5. **Answer.** Claude Haiku 5.5 (effort low) answers from those passages only, told to include every condition and limit the passages give for what was asked, and returns JSON (status, answer, citations with passage number and quote), enforced by the API's structured output. Code drops any citation whose quote isn't in the cited passage. If an answer mentions the internal passage numbers, a second small call rewords it. An answer with no valid citation is withheld and returned as "Not in my notes".
6. **Log.** Every question writes one row to `question_log`: retrieved and cited chunk IDs, the answer, tokens in and out, cost in dollars, latency, and status or error.

Design choices and the options considered are in [docs/decisions.md](docs/decisions.md).

## Cost

Prices read 2026-12-04 from Anthropic's and OpenRouter's pricing pages.

| Item | Cost |
|---|---|
| One question (Claude Haiku 5.5 plus the query embedding) | about $0.0007 |
| Round 2 experiments: 12 eval runs on the 30 questions, 3 on the harder set, 1 multi-turn run (2026-12-08) | $0.77 |
| One full index build (about 900,000 tokens to voyage-4) | about $0.06 |
| One 30-question eval run (answers plus Claude Sonnet 5.5 as judge) | about $0.065 |
| Everything spent building and testing this (2 index builds, 13 eval runs, 394 questions) | $0.97 |
| One Slack turn (rewrite plus answer), measured on the live test | $0.0001 to $0.001 |
| Building and testing the Slack conversation (4 multi-turn eval runs, 1 regression run, 4 live Slack turns) | $0.13 |
| New Slack layout, search fix, cloud deployment (2026-12-15): 4 eval runs, 1 multi-turn run, 160 test questions, live Slack turns | about $0.44 |
| Trigger.dev | $0 (Free plan, $5 of compute credits a month; a cloud turn used $0.0001 to $0.0004 of it) |
| Supabase | $0 (free plan) |

Median time to answer: 1.6 to 1.8 seconds.

## Install

Needs Node 20.12 or later.

```bash
git clone https://github.com/NewLefty/rag-notes-assistant.git
cd rag-notes-assistant
npm install
npm test
```

`npm test` runs 67 tests offline: chunking, redaction, citation checks, rank fusion, cost math, logging, eval scoring, prompt and effort switches, rare-word search, reranking, the MCP server, the Slack conversation (signature scheme, repeat deliveries, follow-up rewriting, clarifying questions, reply layout, feedback, failure messages), and the instant receiver. They never call a paid API.

## Set up your own copy

1. Create a Supabase project and run [sql/schema.sql](sql/schema.sql), then [sql/003_rare_words.sql](sql/003_rare_words.sql), in its SQL editor.
2. Copy `.env.example` to `.env` and fill in an Anthropic API key, an OpenRouter key (for voyage-4 embeddings), the Supabase URL and its service-role key. `.env` is ignored by git.
3. Copy `redactions.example.json` to `redactions.local.json` and list any text that must never reach the index. Indexing refuses to run without it and stops before saving anything if a banned term survives.
4. Point `NOTES_HOME` at the folder holding your vaults, or edit `VAULTS` in `src/config.js`.
5. Build the index: `node src/cli.js index` (add `--dry-run` to see chunk counts and estimated cost first).

## Use it from the command line

```bash
node src/cli.js ask "What triggers the Smart Bidding learning period?"
node src/cli.js ask "..." --mode hybrid --index fixed-v1 --json
```

## Use it from Claude Code

```bash
claude mcp add --scope user notes-assistant -- node /full/path/to/rag-notes-assistant/src/mcp-server.js
```

Then ask Claude something like "Check my notes: what's the character limit for a Google Business Profile description?" Claude calls `ask_notes` and gets the answer, the sources and the quotes.

## Use it from Claude Desktop

Add this to Claude Desktop's config file (on a Mac: `~/Library/Application Support/Claude/claude_desktop_config.json`), then quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "notes-assistant": {
      "command": "node",
      "args": ["/full/path/to/rag-notes-assistant/src/mcp-server.js"]
    }
  }
}
```

## Use it in Slack (demo)

**Demo, one test workspace.** Mention the bot in a channel or message it directly, and it answers in a thread: the answer first, then one closed "Sources" section that opens to show each note with its quotes. Follow-ups in the same thread understand what came before, so they don't need another mention. When a message is too vague, it asks one clarifying question instead of guessing.

```
You:   @notes-assistant How many automation runs does Airtable's Free plan include?
Bot:   The Free plan includes 100 automation runs per month per workspace. ...
       Sources (1), quote checked [closed]   👍 / 👎
You:   Okay what about teams and business plans?
Bot:   Team includes 25,000 automation runs per workspace per month, and Business includes 100,000 ...
       Searched for: How many automation runs do Airtable's Team and Business plans include per month?
You:   Okay how do I fix it?
Bot:   What would you like fixed? For example, automation runs exceeding the Team or Business limit,
       failed runs counting against the allowance, or something else?
```

(From the live test on 2026-12-04, shown in the layout used since 2026-12-15. Answers trimmed.)

How it works:

1. **Slack sends every event to a small Supabase Edge Function** (`slack-receiver`), which checks Slack's signature, puts 👀 on the question and handles 👍 / 👎 clicks itself. It passes questions on to Trigger.dev unchanged. A Trigger.dev run takes 11 to 15 seconds to start, so without this step the 👀 came that late too.
2. **A Trigger.dev hosted webhook endpoint takes the question.** Trigger.dev checks Slack's signature (HMAC-SHA256 over the raw body, 5 minute window), acknowledges at once (Slack wants a reply within 3 seconds), and drops Slack's retries by event ID. A filter skips channel messages that aren't for the bot before any run starts.
3. **A Trigger.dev task (`answer-slack-message`) does the work.** It claims the message once in `slack_events`, reads the thread with `conversations.replies`, and rewrites the new message into one standalone question with Claude Haiku 5.5, or decides to ask a clarifying question (`src/conversation.js`).
4. **The existing pipeline answers the rewritten question unchanged:** up to 10 passages, Claude Haiku 5.5, every quote checked, "Not in my notes" when nothing backs the answer.
5. **The reply goes into the thread** with the closed sources section, what was searched if the question was reworded, and 👍 / 👎 buttons. A click saves `feedback` on that turn's log row. If the database or a model can't be reached, the thread gets a message saying so.
6. **Each turn writes one `question_log` row** with the thread ID, the rewritten question, the action (answer, clarify or rate_limited), rewrite tokens, total cost, feedback, and a salted SHA-256 of the Slack user ID (never the raw ID). A person can ask 30 questions an hour.

A scheduled Trigger.dev task (`keep-database-awake`) makes 8 small database reads a day, because Supabase pauses free projects that see little use.

Measured in the cloud on 2026-12-15 (6 questions and 4 feedback clicks, with nothing running on my laptop): 18 to 25 seconds from question to answer, of which 11 to 15 is Trigger.dev starting the run. After the receiver was added, it answered Slack in about 0.2 seconds and a feedback click took about 0.6 seconds from arriving to "Feedback saved", instead of 17.

Measured on 2026-12-04, in development mode: 10 multi-turn eval cases (follow-ups, a topic switch, a follow-up the notes don't cover, vague messages) passed 10 of 10 in each of 4 runs. The 30-question eval scored 88.3% afterwards, above its 86.7% floor. In the live test, the logged time per turn was 1.9 to 3.8 seconds, Trigger.dev runs took 2.7 to 6.8 seconds including startup, and each turn cost $0.0001 to $0.001.

To set up your own copy:

1. Create a free Trigger.dev project and put its ref in `trigger.config.mjs`.
2. Run `sql/002_slack.sql` in the Supabase SQL editor.
3. In the Trigger.dev dashboard, add the six keys from `.env.example` as Production environment variables. Deploy with `npx trigger.dev deploy --env prod` and copy the `slack` endpoint's webhook URL from the Webhooks page. (To try it without deploying, `npx trigger.dev dev` runs the task on your own machine for as long as it stays open.)
4. Create a Slack app from [slack/manifest.json](slack/manifest.json), and paste its Signing Secret into the Trigger.dev endpoint's **Set signing secret**.
5. Deploy `supabase/functions/slack-receiver` to your Supabase project with JWT checking off, and set its secrets: `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN` and `TRIGGER_SLACK_URL` (the webhook URL from step 3). Put the function's URL in both Slack request URLs: Event Subscriptions and Interactivity. (Without the function, put the Trigger.dev URL there instead. Everything works, with a slower 👀.)
6. Install the app, add `SLACK_BOT_TOKEN` and a random `SLACK_USER_HASH_SALT` to `.env`, and invite the bot to a channel.

Run the multi-turn eval with `node eval/run-conversations.js`.

## Run the eval

```bash
node eval/run-eval.js                       # default setup, prints a scorecard
node eval/run-eval.js --mode hybrid --label heading-hybrid
node eval/run-eval.js --prompt v1 --effort medium --rerank --label test   # try other answer settings
node eval/run-eval.js --questions eval/questions-multihop.json --label multihop   # the harder set
node eval/run-eval.js --check-baseline      # exits with an error below the baseline floor (for CI)
node eval/compare.js                        # table of every setup in eval/history.jsonl
node eval/run-conversations.js              # the 10 multi-turn cases for the Slack conversation
```

Scoring: Claude Sonnet 5.5 grades each answer against the expected answer with a rubric (correct, partial, wrong); a citation counts if it points to a note that states the fact; unanswerable questions count only if refused. The first run's judgments were checked by hand, which led to the fixes in question set v1.1.

## Limits

- Answers only from the indexed notes, and only as current as they are. The index is rebuilt by hand with `node src/cli.js index`.
- 30 questions is a small eval. Differences under about 3 points are inside run-to-run noise, which is why each setup runs 3 times.
- Long reference tables are split across chunks, so a question about one row can miss it.
- Answers can still leave out a second condition the note states (3 to 5 of 24 per eval run).
- Supabase pauses free projects that see little use for a week. The scheduled reads are meant to prevent that but don't guarantee it. If it happens, the Slack bot goes silent until the project is restored from the Supabase dashboard.
- A fact the notes mention only in passing can still be missed: on 160 test questions about such details, the right passage reached the answer step for 149.
- The Slack bot is a demo in one test workspace, running on Trigger.dev's and Supabase's free plans. It stops if a plan's monthly allowance runs out. It is a plain bot that answers in threads, not one of Slack's AI agent apps, which Slack lists for paid plans.
- The multi-turn eval fixes the earlier turns as text, so it tests one rewrite at a time, not a whole live conversation.
- No web page yet. Not used by anyone but me, not production.

## Files

| Path | What it is |
|---|---|
| `src/notes.js`, `src/chunk.js` | Reading, redacting and chunking notes |
| `src/build-index.js`, `src/embed.js`, `src/store.js` | Embedding and storing chunks; database calls |
| `src/retrieve.js`, `src/rerank.js`, `src/answer.js`, `src/ask.js` | Retrieval, optional reranking, the Claude call with its prompt versions and citation check, the full question flow and its log row |
| `src/mcp-server.js`, `src/cli.js` | The `ask_notes` MCP tool and the command line |
| `src/conversation.js`, `src/slack.js` | Follow-up rewriting and clarifying questions; Slack events, replies, feedback and the turn log |
| `trigger/slack.js`, `trigger/keep-awake.js`, `trigger.config.mjs`, `slack/manifest.json` | The Trigger.dev endpoint and tasks, and the Slack app manifest |
| `supabase/functions/slack-receiver/` | The instant receiver, and the Slack event code it shares with `src/slack.js` |
| `eval/conversations.json`, `eval/run-conversations.js` | The 10 multi-turn cases and their runner; summaries in `eval/conversation-history.jsonl` |
| `eval/questions.json` | The 30 eval questions with expected answers and source notes |
| `eval/questions-multihop.json` | Harder questions that need 2 or 3 linked notes, kept separate so earlier scores stay comparable |
| `eval/run-eval.js`, `eval/score.js`, `eval/compare.js` | Running, scoring and comparing evals |
| `eval/history.jsonl`, `eval/baseline.json` | Every run's summary, and the default setup's baseline |
| `sql/schema.sql`, `sql/002_slack.sql`, `sql/003_rare_words.sql` | Tables, indexes and search functions; the Slack columns and claim table; rare-word search |
| `docs/decisions.md`, `docs/experiments.md` | Decision log, experiment results and score changelog |
