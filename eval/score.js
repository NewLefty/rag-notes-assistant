// Pure scoring helpers for the eval. No network calls, so they are unit tested offline.

export const VERDICT_POINTS = { correct: 1, partial: 0.5, wrong: 0 };

// Did any valid citation point to one of the notes the question expects?
export function citationHit(question, result) {
  if (!question.answerable || result.status !== 'answered') return null;
  return result.citations.some((c) =>
    question.expected_sources.some((s) => s.vault === c.vault && s.path === c.path),
  );
}

// Did the right answer come back in the retrieved passages at all? Separates search misses from answer misses.
export function retrievalHit(question, result) {
  if (!question.answerable) return null;
  return result.retrieved.some((r) => question.expected_sources.some((s) => s.vault === r.vault && s.path === r.path));
}

export function scoreQuestion(question, result, verdict) {
  if (!result) return { id: question.id, answerable: question.answerable, error: true, points: 0 };
  const refused = result.status === 'not_in_notes';
  if (!question.answerable) {
    return { id: question.id, answerable: false, refused, correct_refusal: refused, points: refused ? 1 : 0 };
  }
  const v = refused ? 'wrong' : verdict?.verdict ?? 'wrong';
  return {
    id: question.id,
    answerable: true,
    refused,
    verdict: v,
    points: VERDICT_POINTS[v],
    citation_hit: citationHit(question, result),
    retrieval_hit: retrievalHit(question, result),
    citations_valid: result.citations_valid,
  };
}

const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);

export function summarize(scores, results) {
  const ans = scores.filter((s) => s.answerable);
  const un = scores.filter((s) => !s.answerable);
  const answered = ans.filter((s) => !s.refused && !s.error);
  const ok = results.filter(Boolean);
  return {
    overall: pct(scores.reduce((a, s) => a + s.points, 0), scores.length),
    answer_accuracy: pct(ans.reduce((a, s) => a + s.points, 0), ans.length),
    correct: ans.filter((s) => s.verdict === 'correct').length,
    partial: ans.filter((s) => s.verdict === 'partial').length,
    wrong: ans.filter((s) => s.verdict === 'wrong' && !s.refused).length,
    wrongly_refused: ans.filter((s) => s.refused).length,
    citation_accuracy: pct(answered.filter((s) => s.citation_hit).length, answered.length),
    retrieval_recall: pct(ans.filter((s) => s.retrieval_hit).length, ans.length),
    correct_refusals: `${un.filter((s) => s.correct_refusal).length}/${un.length}`,
    refusal_accuracy: pct(un.filter((s) => s.correct_refusal).length, un.length),
    invalid_citation_answers: ok.filter((r) => r.citations_valid === false && r.status === 'answered').length,
    errors: scores.filter((s) => s.error).length,
    cost_usd: Math.round(ok.reduce((a, r) => a + r.cost_usd, 0) * 1e6) / 1e6,
    median_latency_ms: median(ok.map((r) => r.latency_ms)),
  };
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function formatScorecard(label, s) {
  return [
    `Scorecard: ${label}`,
    `  Overall score              ${s.overall}%`,
    `  Answer accuracy (${String(s.correct + s.partial + s.wrong + s.wrongly_refused).padEnd(2)})       ${s.answer_accuracy}%  (${s.correct} correct, ${s.partial} partial, ${s.wrong} wrong, ${s.wrongly_refused} wrongly refused)`,
    `  Citation points to note    ${s.citation_accuracy}% of answered`,
    `  Right note retrieved       ${s.retrieval_recall}%`,
    `  Correct refusals           ${s.correct_refusals}`,
    `  Answers with a bad quote   ${s.invalid_citation_answers}`,
    `  Errors                     ${s.errors}`,
    `  Cost (answers + judge)     $${s.cost_usd.toFixed(4)}`,
    `  Median latency             ${s.median_latency_ms} ms`,
  ].join('\n');
}

// Multi-turn case (eval/conversations.json). Passes when the rewrite step chose the expected action and,
// for a search, the rewritten question names what it must (and not what it mustn't), and the answer is
// correct or partial (answerable) or "not in my notes" (unanswerable).
export function scoreConversation(c, rewrite, result, verdict) {
  const checks = { action: rewrite?.action === c.expected_action };
  if (c.expected_action === 'search' && rewrite?.action === 'search') {
    const q = rewrite.question.toLowerCase();
    checks.mentions = (c.must_mention ?? []).every((t) => q.includes(t.toLowerCase()));
    checks.no_stale_topic = (c.must_not_mention ?? []).every((t) => !q.includes(t.toLowerCase()));
    checks.answer = c.answerable
      ? result?.status === 'answered' && ['correct', 'partial'].includes(verdict?.verdict)
      : result?.status === 'not_in_notes';
  }
  return { id: c.id, kind: c.kind, pass: Object.values(checks).every(Boolean), checks, verdict: verdict?.verdict ?? null };
}
