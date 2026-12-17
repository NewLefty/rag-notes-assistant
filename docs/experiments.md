# Experiments and score changelog

Every number here comes from `eval/history.jsonl` and can be reprinted with `node eval/compare.js`. Each setup ran the same 30 questions 3 times, because two identical runs scored 85.0% and 81.7%: Claude Haiku answers a borderline question differently from run to run, and the judge sometimes grades the same answer partial one time and correct the next. Ranges in brackets are the lowest and highest run.

Models in every run: Claude Haiku 5.5 answers (effort low), Claude Sonnet 5.5 judges, voyage-4 embeddings, top 8 passages.

## Results (question set v1.1, 2026-12-04)

| Setup | Overall | Answer accuracy (24) | Correct refusals (of 6) | Expected note retrieved | Cost per run | Median latency |
|---|---|---|---|---|---|---|
| Heading chunks, hybrid search | 82.8% (81.7 to 85.0) | 78.5% | 6.0 every run | 100% | $0.068 | 1.8 s |
| Fixed chunks, hybrid search | 85.0% (83.3 to 86.7) | 84.0% | 5.3 | 100% | $0.065 | 1.8 s |
| Fixed chunks, vector only | 88.9% (86.7 to 90.0) | 88.9% | 5.3 | 100% | $0.064 | 1.7 s |
| **Heading chunks, vector only (default)** | **89.4% (86.7 to 93.3)** | **86.8%** | **6.0 every run** | **100%** | **$0.064** | **1.6 s** |

Cost per run includes the 30 answers and the judge. One question costs about $0.0007 to answer.

## What the experiments showed

**1. Does splitting notes at their headings beat fixed-size chunks? No measurable difference.**
Heading-based and fixed-size chunks were built at the same average size (374 and 371 estimated tokens), so only the way they were cut differed. With hybrid search, fixed chunks scored 2.2 points higher; with vector-only search, heading chunks scored 0.5 points higher. Both gaps are inside the run-to-run range. The retrieval step found an expected note for all 24 answerable questions in every setup, so the Obsidian heading structure was not what limited quality. The one question where chunking clearly mattered (Q10, UK lawyers and Local Services Ads) was retrieved by both chunkers; the fixed chunk carried more surrounding text, and with it Haiku made the connection.

**2. Does adding keyword search to vector search help? On these notes it hurt, by about 4 to 7 points.**
Hybrid search fuses the vector top 24 with a keyword top 24. Questions here repeat common words ("Google Business Profile", "Airtable", "Meta"), so the keyword list fills with loosely related chunks and pushes the exact passage out of the top 8. The clearest case was Q21 ("How many service areas can a Google Business Profile list?"): hybrid search refused it in all 6 runs, vector-only answered it correctly in all 6. Keyword search earns its place on exact identifiers (error codes, parameter names); a reranker or an AND-style keyword query could recover that without the noise, and is the next experiment.

**3. Default chosen: heading chunks with vector-only search.** It tied for the best overall score and is the only setup that refused all 6 unanswerable questions in every run. The CI check fails a run below 86.7%, the lowest of its three runs (`eval/baseline.json`).

## Round 2: the answer step (question set v1.1, 2026-12-08)

Round 1 showed search was not the bottleneck: an expected note was in the top 8 for every answerable question in every run. The misses were partial answers (a second fact left out), Q10 refused although its passage was retrieved, and the Q30 near-miss refusal. So round 2 changed the answer step, one thing at a time, each setup 3 runs. All rows use heading chunks and vector search.

| Setup | Overall | Answer accuracy (24) | Correct refusals (of 6) | Partial answers per run | Cost per question | Median latency |
|---|---|---|---|---|---|---|
| Prompt v1, effort low (old default) | 89.4% (86.7 to 93.3) | 86.8% | 6.0 every run | 4, 5, 6 | $0.00064 | 1.6 s |
| **Prompt v2, effort low (new default)** | **90.0% (88.3 to 91.7)** | **87.5%** | **6.0 every run** | **3, 4, 5** | **$0.00067** | **2.2 s** |
| Prompt v1, effort medium | 87.2% (85.0 to 88.3) | 85.4% | 5.7 | 7, 7, 7 | $0.00081 | 3.1 s |
| Prompt v2, effort low, rerank-3 (30 candidates, keep 8) | 87.2% (86.7 to 88.3) | 88.2% | 5.0 every run | 6, 6, 5 | $0.00132 | 2.8 s |

Cost per question is the answer step only (Claude Haiku 5.5 plus the query embedding, plus reranking where used), from logged tokens times published prices. The judge is extra.

**4. Does asking for every condition and limit help? A little, inside the noise.**
Prompt v2 replaces "keep answers short: two to five sentences" with "answer completely: include every condition, limit, exception, unit or recommendation the passage gives that bears on the question" (`src/answer.js`). The average rose 0.6 points and the lowest run rose from 86.7% to 88.3%; partial answers fell from 4 to 6 per run to 3 to 5. Q3 (Advanced consent mode is the default recommendation) went from partial in all 4 earlier runs to partial in 1 of 3. Q20 (the 750-character limit and "no links") stayed partial in all 3 runs, though both facts sit in the same table row. Refusals stayed 6 of 6 and quotes failed the citation check about as often as before (1 to 3 answers a run, against 1 to 2). The gain is smaller than the 3.3-point gap between two identical runs, so it is not proven better, only no worse at nearly the same cost. It was made the default because it met the bar set for this round (higher average, refusals and citation check intact) and because its worst run is better.

**5. Does more thinking (effort medium) help? No.**
Medium effort scored 2.2 points lower, missed the Q30 refusal once, and left 7 partial answers in every run. It wrote about three times as many output tokens (181 to 192 a question on average at low effort with the same prompt, 457 to 587 at medium), costing 27% more per question, and took 3.1 seconds instead of 2.2. More reasoning did not make Haiku include the second fact.

**6. Does a reranker help? No: it fixed one question and broke another.**
Vector search took the 30 closest chunks, Voyage rerank-3 (through OpenRouter, with the existing key) scored them against the question, and the best 8 went to Claude. Answer accuracy was the highest of any setup (88.2%), mainly because Q10 (UK lawyers and Local Services Ads) was answered in all 3 runs. But Q30, the near-miss question about interface-only collaborators and the Free plan's editor cap, was answered instead of refused in all 3 runs: the reranked passages discuss that cap closely enough that Haiku answered from them. With refusals at 5 of 6 the overall score fell 2.8 points, and reranking about 10,800 tokens a question doubled the cost per question. Not adopted. Retrieval recall was already 100%, so the reranker could only reorder passages that were already found.

**7. The Slack conversation still passes.** After prompt v2 became the default, the 10 multi-turn cases passed 10 of 10 (one run, $0.017).

**8. Harder questions that need 2 or 3 linked notes (question set multihop-v1, approved by the owner 2026-12-08).**
9 questions in `eval/questions-multihop.json`: 7 whose answer combines facts from 2 or 3 linked notes (Meta match quality and CRM keys, Google offline imports and Local Services Ads, Airtable plan limits and portals, Yelp for Siri and ChatGPT) and 2 the notes can't answer. Scored on the new default, 3 runs ($0.029 a run, `node eval/compare.js --questions multihop-v1`):

| Setup | Overall | Answer accuracy (7) | Correct refusals (of 2) | At least one needed note retrieved | Every needed note retrieved | Median latency |
|---|---|---|---|---|---|---|
| Prompt v2, effort low, no rerank (default) | 88.9% (83.3 to 94.4) | 85.7% | 2 every run | 7 of 7 | 4 of 7, the same 4 every run | 4.0 s |

No answer was graded wrong and both refusals held in every run. The misses were partial answers: Q107 (Yelp) left out "optimize Yelp first" in all 3 runs although all 3 of its notes were retrieved; Q101 and Q103 were partial once each. Three questions (101, 104, 105) never got one of their listed notes into the top 8, but the missing note repeats a fact that a retrieved note also states, and those answers were graded correct in 8 of 9 runs. So the harder set shows no retrieval miss that cost points. Search still isn't the bottleneck, and graph or hierarchical search (step 4 of this round) was not started. Answers take longer (4.0 s median) because they combine more facts.

## Round 3: passage numbers in Slack answers (2026-12-15)

Slack replies said things like "Passage 2 names Slack". Readers never see the numbered passages. The 30-question eval did not show it (0 of 69 prompt v2 answers), so it was measured on the question that triggered it, asked 30 times per version.

| Setup | Answers that mention a passage | Overall on the 30 questions | Correct refusals (of 6) |
|---|---|---|---|
| Prompt v2 (before) | 11 of 29 | 90.0% (88.3 to 91.7) | 6.0 every run |
| Prompt v3: v2 plus "keep passages out of the answer" | 0 of 28 | 85.0% (83.3 to 88.3) | 5.0 every run |
| **Prompt v2, then reword only answers that mention a passage (default)** | **0 of 30 (6 reworded)** | **89.4% (88.3 to 90.0)** | **6.0 every run** |

**9. One extra prompt rule fixed the wording and cost accuracy.** Prompt v3 scored 5 points lower and answered Q30, the near-miss refusal, in all 3 runs. A separate reword step touches only the answers that need it, so the rest are unchanged. `eval/wording-check.js` repeats the wording test.

## Round 4: facts mentioned in passing (2026-12-15)

A live Slack question about Microsoft Teams was refused although one note names it, once, in a list. The 30 questions never showed this, because they ask about each note's main points. So 160 new questions were written by Claude Haiku from random passages: 80 about a small detail, 80 about one name in the middle of a list. They measure search only: does the right passage reach the answer step?

| Search | Small details (80) | Names in lists (80) |
|---|---|---|
| 8 by vector similarity (before) | 70 | 73 |
| **The same 8, plus 2 by rarest words (default)** | **71** | **78** |

Then the full eval, with the quote check fixed at the same time, so the two effects are not separated:

| Setup | Overall | Answer accuracy (24) | Correct refusals (of 6) | Wrongly refused |
|---|---|---|---|---|
| Before (prompt v2, reword step) | 89.4% (88.3 to 90.0) | 86.8% | 6.0 every run | 1 |
| **Rare-word matches and fixed quote check (default)** | **91.7% (90.0 to 93.3)** | **93.8%** | **5.0 every run** | **0** |

**10. Better answers, one refusal lost.** Q10, refused in all 6 earlier runs with prompt v2 at low effort, is now answered correctly in all 3. Q30, the near-miss refusal, is answered in all 3 runs: the answer says the notes don't cover the point and quotes the line that says so. Nothing is made up, but it still counts as a miss. Three ways of asking about Microsoft Teams went from mostly refused to answered 15 of 15 times. Multi-turn cases: 10 of 10. Harder multi-note set: 83.3% in one run, the bottom of its earlier range (83.3 to 94.4).

The 160 questions were written by a model that saw the passage, so they may share its wording and flatter a word-based search. The live Teams question is the only one that came from real use.

## What still goes wrong

- **A fact mentioned only in passing can still be missed.** 11 of the 160 questions above. A live example: "What are the reasons for custom dimensions in Tag Manager?" missed two passages that say they make parameters show up in reports.

- **Partial answers (3 to 5 per run on the default setup, down from 4 to 6).** The answer is right but leaves out a second fact the expected answer lists, for example "no links allowed" alongside the 750-character Google Business Profile description limit. Prompt v2 helped a little (answers grew from about 185 to about 225 output tokens); effort medium did not (round 2).
- **The near-miss refusal (Q30), in every run since round 4.** When the notes say "the sources don't cover this", Haiku sometimes explains that instead of returning a bare "not in my notes". The answer is honest, but the eval counts it as a missed refusal.
- **Q10 was refused although its passage was retrieved (answered since round 4).** The fact ("lawyers are eligible in the US and not in the UK") is in the top-ranked chunk, inside a note callout. Prompt v2 refused it in all 3 runs; with reranking it was answered in all 3. This is an answer-step miss, not a search miss.

## Changelog

| Date | Change | Effect |
|---|---|---|
| 2026-12-04 | First run, question set v1, heading chunks, hybrid | 85.0% overall. Hand check found 4 correct answers marked "cited another note" because the expected-source list was too narrow, and Q18 asked about "a base" when Airtable's limits are per workspace |
| 2026-12-04 | Question set v1.1: added 7 source-summary notes as accepted sources, reworded Q18 | Eval fix, not a system change. All comparisons below use v1.1 |
| 2026-12-04 | Repeated each setup 3 times | Two identical runs differed by 3.3 points, so single runs could not separate the setups |
| 2026-12-04 | Fixed-size chunks (same average size) vs heading chunks, hybrid | 85.0% vs 82.8%, within noise |
| 2026-12-04 | Vector only vs hybrid, fixed chunks | 88.9% vs 85.0% |
| 2026-12-04 | Vector only, heading chunks | 89.4%, 6 of 6 refusals in every run. Made the default; baseline floor 86.7% |
| 2026-12-08 | Prompt v2 ("answer completely": every condition, limit and recommendation the passage gives), effort low | 90.0% (88.3 to 91.7) vs 89.4% (86.7 to 93.3), inside noise; partials 3 to 5 per run; 6 of 6 refusals. Made the default; baseline floor 88.3% |
| 2026-12-08 | Effort medium, prompt v1 | 87.2%, one missed refusal, 27% more per question, 3.1 s median. Not adopted |
| 2026-12-08 | Voyage rerank-3 through OpenRouter: 30 candidates, keep 8, prompt v2 | 87.2%: fixed Q10 in 3 of 3 runs, broke the Q30 refusal in 3 of 3, cost per question doubled. Not adopted |
| 2026-12-08 | Multi-turn Slack cases on the new default | 10 of 10 |
| 2026-12-08 | New question set multihop-v1 (7 multi-hop, 2 unanswerable), approved by the owner; default setup, 3 runs | 88.9% (83.3 to 94.4), 0 wrong, 2 of 2 refusals; at least one needed note retrieved for 7 of 7. No retrieval miss, so graph search and corrective retry not started |
| 2026-12-15 | Prompt v3: rule against mentioning passages | Wording fixed (0 of 28), but 85.0% and 5 of 6 refusals. Not adopted |
| 2026-12-15 | Reword step for answers that mention a passage, prompt v2 unchanged | 0 of 30 mention a passage; 89.4% (88.3 to 90.0), 6 of 6 refusals. Made the default; baseline floor stays 88.3% |
| 2026-12-15 | 2 rare-word matches added to the 8 vector results, and the quote check fixed for bold lists | 91.7% (90.0 to 93.3), 5 of 6 refusals. Made the default; baseline floor 90.0% |
| 2026-12-15 | Multi-turn Slack cases and multihop-v1 on the new default, 1 run each | 10 of 10, and 83.3% |

Round 4 spend (2026-12-15): about $0.44, from logged tokens times published prices: 5 eval runs $0.27, writing the test questions $0.04, trying setups $0.12, live Slack turns $0.01.

Round 3 spend (2026-12-15): about $0.53, from logged tokens times published prices: 6 eval runs $0.40, wording tests $0.12.

Round 2 spend (2026-12-08): $0.77 in all, from logged tokens times published prices: 15 eval runs plus a 2-question smoke test $0.76 (judge $0.47), 1 multi-turn run $0.02. Estimate was under $2.
