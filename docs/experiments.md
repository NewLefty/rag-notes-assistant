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

## What still goes wrong

- **Partial answers (4 to 6 per run on the default setup).** The answer is right but leaves out a second fact the expected answer lists, for example "no links allowed" alongside the 750-character Google Business Profile description limit. Haiku at low effort keeps answers short. Raising effort or asking for "every condition the passage states" is the next prompt experiment.
- **The near-miss refusal (Q30).** When the notes say "the sources don't cover this", Haiku sometimes explains that instead of returning a bare "not in my notes". The answer is honest, but the eval counts it as a missed refusal.
- **Q10 is still flaky on heading chunks** (answered 1 of 3 vector-only runs).

## Changelog

| Date | Change | Effect |
|---|---|---|
| 2026-12-04 | First run, question set v1, heading chunks, hybrid | 85.0% overall. Hand check found 4 correct answers marked "cited another note" because the expected-source list was too narrow, and Q18 asked about "a base" when Airtable's limits are per workspace |
| 2026-12-04 | Question set v1.1: added 7 source-summary notes as accepted sources, reworded Q18 | Eval fix, not a system change. All comparisons below use v1.1 |
| 2026-12-04 | Repeated each setup 3 times | Two identical runs differed by 3.3 points, so single runs could not separate the setups |
| 2026-12-04 | Fixed-size chunks (same average size) vs heading chunks, hybrid | 85.0% vs 82.8%, within noise |
| 2026-12-04 | Vector only vs hybrid, fixed chunks | 88.9% vs 85.0% |
| 2026-12-04 | Vector only, heading chunks | 89.4%, 6 of 6 refusals in every run. Made the default; baseline floor 86.7% |
