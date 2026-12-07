# RAG notes assistant

**Portfolio project, not production.** A question-answering assistant over my own marketing knowledge base: about 800 Obsidian notes on Google Ads, GA4 and Google Tag Manager tracking, Meta ads and the Conversions API, Airtable, and local AI visibility. Every answer cites the note and heading it came from, with a quote that code checks against the notes. When the notes don't cover a question, it says "Not in my notes" instead of guessing.

It runs locally as a command-line tool and as an MCP tool (`ask_notes`) that Claude Code or Claude Desktop can call, and as a Slack bot demo that holds a conversation in a thread (see [Use it in Slack](#use-it-in-slack-demo)). It is not a production service.

## Status

- **Built and tested 2026-12-04** (command line and MCP tool), with the Slack conversation added and tested the same day.
- **Real:** the notes, the index (Supabase Postgres with pgvector, free plan), the Claude and voyage-4 API calls, the eval runs and their scores, and one live Slack test in a test workspace on 2026-12-04.
- **Not deployed:** the Slack bot's Trigger.dev task ran in development mode on my laptop during the live test. It was never deployed to Trigger.dev's cloud.
- **Not included in this repo:** the notes themselves, the private redaction list, `.env`, and per-run eval result files. Only I use it. No CI yet.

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
| **Heading chunks, vector only (default)** | **89.4%** | **6 every run** |

What it showed:
- Splitting notes at their headings made no measurable difference compared with fixed-size chunks of the same average size. Retrieval found an expected note for every answerable question either way.
- Adding keyword search to vector search lowered scores by 4 to 7 points on these notes, because common words pulled in loosely related passages.
- No answer was graded wrong in any of the 12 comparison runs. Misses were partial answers that left out a second fact, plus a few refusals.

## How it works

1. **Ingest.** Reads the `wiki/` folder of four Obsidian vaults (792 notes, about 580,000 words), drops working-cache files, removes client names listed in a private redaction file, strips frontmatter and link syntax.
2. **Chunk.** Splits each note at its headings, merging short sections and splitting long ones (300 to 800 estimated tokens, about 60 tokens of overlap), with the heading trail written at the top of each chunk. A fixed-size chunker is kept for comparison.
3. **Embed and store.** voyage-4 embeddings (1,024 numbers per chunk) in Supabase Postgres with pgvector, plus a full-text index for hybrid search.
4. **Retrieve.** The 8 closest chunks by vector similarity. Hybrid mode fuses vector and keyword results with reciprocal rank fusion.
5. **Answer.** Claude Haiku 5.5 answers from those 8 passages only and returns JSON (status, answer, citations with passage number and quote), enforced by the API's structured output. Code drops any citation whose quote isn't in the cited passage. An answer with no valid citation is withheld and returned as "Not in my notes".
6. **Log.** Every question writes one row to `question_log`: retrieved and cited chunk IDs, the answer, tokens in and out, cost in dollars, latency, and status or error.

Design choices and the options considered are in [docs/decisions.md](docs/decisions.md).

## Cost

Prices read 2026-12-04 from Anthropic's and OpenRouter's pricing pages.

| Item | Cost |
|---|---|
| One question (Claude Haiku 5.5 plus the query embedding) | about $0.0007 |
| One full index build (about 900,000 tokens to voyage-4) | about $0.06 |
| One 30-question eval run (answers plus Claude Sonnet 5.5 as judge) | about $0.065 |
| Everything spent building and testing this (2 index builds, 13 eval runs, 394 questions) | $0.97 |
| One Slack turn (rewrite plus answer), measured on the live test | $0.0001 to $0.001 |
| Building and testing the Slack conversation (4 multi-turn eval runs, 1 regression run, 4 live Slack turns) | $0.13 |
| Trigger.dev | $0 (Free plan, $5 of compute credits a month) |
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

`npm test` runs 43 tests offline: chunking, redaction, citation checks, rank fusion, cost math, logging, eval scoring, the MCP server, and the Slack conversation (signature scheme, repeat deliveries, follow-up rewriting, clarifying questions, feedback). They never call a paid API.

## Set up your own copy

1. Create a Supabase project and run [sql/schema.sql](sql/schema.sql) in its SQL editor.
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

**Demo, one test workspace.** Mention the bot in a channel or message it directly, and it answers in a thread with sources and quotes. Follow-ups in the same thread understand what came before, so they don't need another mention. When a message is too vague, it asks one clarifying question instead of guessing.

```
You:   @notes-assistant How many automation runs does Airtable's Free plan include?
Bot:   The Free plan includes 100 automation runs per month per workspace. ...
       Sources, quotes, 👍 / 👎
You:   Okay what about teams and business plans?
Bot:   Team includes 25,000 automation runs per workspace per month, and Business includes 100,000 ...
       Searched my notes for: How many automation runs do Airtable's Team and Business plans include per month?
You:   Okay how do I fix it?
Bot:   What would you like fixed? For example, automation runs exceeding the Team or Business limit,
       failed runs counting against the allowance, or something else?
```

(From the live test on 2026-12-04. Answers trimmed.)

How it works:

1. **Slack sends the message to a Trigger.dev hosted webhook endpoint.** Trigger.dev checks Slack's signature (HMAC-SHA256 over the raw body, 5 minute window), answers Slack at once (Slack wants a reply within 3 seconds), and drops Slack's retries by event ID. A filter skips channel messages that aren't for the bot before any run starts.
2. **A Trigger.dev task (`answer-slack-message`) does the work.** It claims the message once in `slack_events`, reads the thread with `conversations.replies`, and rewrites the new message into one standalone question with Claude Haiku 5.5, or decides to ask a clarifying question (`src/conversation.js`).
3. **The existing pipeline answers the rewritten question unchanged:** 8 passages, Claude Haiku 5.5, every quote checked, "Not in my notes" when nothing backs the answer.
4. **The reply goes into the thread** with sources, quotes, what was searched, and 👍 / 👎 buttons. A click saves `feedback` on that turn's log row.
5. **Each turn writes one `question_log` row** with the thread ID, the rewritten question, the action (answer, clarify or rate_limited), rewrite tokens, total cost, feedback, and a salted SHA-256 of the Slack user ID (never the raw ID). A person can ask 30 questions an hour.

Measured: 10 multi-turn eval cases (follow-ups, a topic switch, a follow-up the notes don't cover, vague messages) passed 10 of 10 in each of 4 runs. The 30-question eval scored 88.3% afterwards, above its 86.7% floor. In the live test, the logged time per turn was 1.9 to 3.8 seconds, Trigger.dev runs took 2.7 to 6.8 seconds including startup, and each turn cost $0.0001 to $0.001.

To set up your own copy:

1. Create a free Trigger.dev project and put its ref in `trigger.config.mjs` (replace `proj_REPLACE_WITH_YOUR_PROJECT_REF`).
2. Run `sql/002_slack.sql` in the Supabase SQL editor.
3. Start the task with `npx trigger.dev dev` and copy the `slack` endpoint's webhook URL from the Trigger.dev dashboard.
4. Create a Slack app from [slack/manifest.json](slack/manifest.json), with that URL in both request URLs. Paste the app's Signing Secret into the endpoint's **Set signing secret**, then click Retry on Slack's Event Subscriptions page.
5. Install the app, add `SLACK_BOT_TOKEN` and a random `SLACK_USER_HASH_SALT` to `.env`, and invite the bot to a channel.

Run the multi-turn eval with `node eval/run-conversations.js`.

## Run the eval

```bash
node eval/run-eval.js                       # default setup, prints a scorecard
node eval/run-eval.js --mode hybrid --label heading-hybrid
node eval/run-eval.js --check-baseline      # exits with an error below the baseline floor (for CI)
node eval/compare.js                        # table of every setup in eval/history.jsonl
node eval/run-conversations.js              # the 10 multi-turn cases for the Slack conversation
```

Scoring: Claude Sonnet 5.5 grades each answer against the expected answer with a rubric (correct, partial, wrong); a citation counts if it points to a note that states the fact; unanswerable questions count only if refused. The first run's judgments were checked by hand, which led to the fixes in question set v1.1.

## Limits

- Answers only from the indexed notes, and only as current as they are. The index is rebuilt by hand with `node src/cli.js index`.
- 30 questions is a small eval. Differences under about 3 points are inside run-to-run noise, which is why each setup runs 3 times.
- Long reference tables are split across chunks, so a question about one row can miss it.
- Answers tend to be short and can leave out a second condition the note states.
- The free Supabase project pauses after a week without use; restore it from the Supabase dashboard.
- The Slack bot is a demo in one test workspace. During testing its task ran in Trigger.dev's development mode, so the work ran on my laptop. It is a plain bot that answers in threads, not one of Slack's AI agent apps, which Slack lists for paid plans.
- The multi-turn eval fixes the earlier turns as text, so it tests one rewrite at a time, not a whole live conversation.
- No web page yet. Not used by anyone but me, not production.

## Files

| Path | What it is |
|---|---|
| `src/notes.js`, `src/chunk.js` | Reading, redacting and chunking notes |
| `src/build-index.js`, `src/embed.js`, `src/store.js` | Embedding and storing chunks; database calls |
| `src/retrieve.js`, `src/answer.js`, `src/ask.js` | Retrieval, the Claude call and citation check, the full question flow and its log row |
| `src/mcp-server.js`, `src/cli.js` | The `ask_notes` MCP tool and the command line |
| `src/conversation.js`, `src/slack.js` | Follow-up rewriting and clarifying questions; Slack events, replies, feedback and the turn log |
| `trigger/slack.js`, `trigger.config.mjs`, `slack/manifest.json` | The Trigger.dev endpoint and task, and the Slack app manifest |
| `eval/conversations.json`, `eval/run-conversations.js` | The 10 multi-turn cases and their runner; summaries in `eval/conversation-history.jsonl` |
| `eval/questions.json` | The 30 eval questions with expected answers and source notes |
| `eval/run-eval.js`, `eval/score.js`, `eval/compare.js` | Running, scoring and comparing evals |
| `eval/history.jsonl`, `eval/baseline.json` | Every run's summary, and the default setup's baseline |
| `sql/schema.sql`, `sql/002_slack.sql` | Tables, indexes and search functions; the Slack columns and claim table |
| `docs/decisions.md`, `docs/experiments.md` | Decision log, experiment results and score changelog |
