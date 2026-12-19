import { STATUS, isFullSha, validatePullRequestRecord, validateCIResult, validateSAReview } from './contracts.mjs';

export function sanitizeSummary(value, limit = 2000) {
  // Digest parameters may contain spaces and commas, but stop before prose or a new header.
  const digestParameter = String.raw`[\w-]+\s*=\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;<>]+)`;
  const digestValue = String.raw`Digest\s+${digestParameter}(?:[ \t]*,[ \t]*${digestParameter})*`;
  const authValue = String.raw`(?:"[^"\r\n]*"|'[^'\r\n]*'|${digestValue}|(?:Basic|Bearer|Token|ApiKey)[ \t]+[^\s;"'<>]+|[^\s;&<>]+)`;
  const clean = String(value)
    .replace(new RegExp(String.raw`\b((?:Proxy-)?Authorization)[ \t]*[:=][ \t]*${authValue}`, 'gi'), '$1=[REDACTED]')
    .replace(new RegExp(String.raw`\b${digestValue}`, 'gi'), '[REDACTED]')
    // A bare Basic value needs a credential-shaped token, not ordinary words like "Basic check".
    .replace(/\bBasic[ \t]+[A-Za-z0-9+/]{16,}={0,2}(?=$|[\s;"'<>])/gi, '[REDACTED]')
    .replace(/(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]+/gi, '[REDACTED]')
    .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(token|secret|password)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&<>]+(?:\s+\[REDACTED\])?)/gi, '$1=[REDACTED]')
    // Quoted paths can contain spaces; unquoted paths end at a message delimiter.
    .replace(/(["'`])(?:\/|[A-Za-z]:\\)[^\r\n]*?\1/g, '$1[PRIVATE_PATH]$1')
    .replace(/(^|[\s("'`=:[{,;])(?:\/(?!\/)|[A-Za-z]:\\)[^\s"'`<>),;\]}]*/g, '$1[PRIVATE_PATH]');
  return clean.slice(0, Number.isSafeInteger(limit) && limit >= 0 ? Math.min(limit, 2000) : 2000);
}
const result = (status, reason) => Object.freeze({ status, summary: sanitizeSummary(reason) });
export function validatePullRequest(pr) {
  if (!validatePullRequestRecord(pr)) return result(STATUS.HOLD, 'Invalid or non-allowlisted PR snapshot');
  if (pr.isFork || pr.headRepo !== pr.baseRepo) return result(STATUS.HOLD, 'Fork denied');
  if (pr.draft || pr.state !== 'open') return result(STATUS.HOLD, 'PR must be open and ready');
  return result(STATUS.PASS, 'PR snapshot accepted');
}
export function verifyTest(pr, ci) {
  if (validatePullRequest(pr).status !== STATUS.PASS) return result(STATUS.HOLD, 'PR denied');
  if (!validateCIResult(ci)) return result(STATUS.HOLD, 'Missing verified test evidence');
  if (ci.headSha !== pr.headSha || ci.baseSha !== pr.baseSha) return result(STATUS.STALE, 'Test source drift');
  if (!['PASS', 'success'].includes(ci.status)) return result(STATUS.FAIL, 'Test outcome is not explicit success');
  return result(STATUS.PASS, 'Verified tests match exact source');
}
/** History must contain all prior independently verified rounds for this PR, in order.
 * This pure predicate neither authenticates evidence nor persists history. No merge authority.
 * STOP is latched: reconciliation after STOP belongs to PM/PO, never an automatic reset.
 */
export function verifyReview(pr, review, { currentBaseSha, expectedBaseSha, history } = {}) {
  if (validatePullRequest(pr).status !== STATUS.PASS || !Array.isArray(history) ||
      !isFullSha(currentBaseSha) || !isFullSha(expectedBaseSha)) return result(STATUS.HOLD, 'Missing PR, base or review history');
  const events = new Map();
  const reviews = new Map();
  const rounds = new Set();
  const counts = new Map();
  const closed = new Set();
  let lastRound = 0;
  let latest;
  for (const entry of [...history, review]) {
    if (!validateSAReview(entry) || entry.prNumber !== pr.number) return result(STATUS.HOLD, 'Invalid or foreign review evidence');
    if (events.has(entry.eventId) || reviews.has(entry.reviewId)) {
      // Identical replay only: conflicting duplicate metadata must fail closed.
      const prior = events.get(entry.eventId) ?? reviews.get(entry.reviewId);
      if (JSON.stringify(prior) !== JSON.stringify(entry)) return result(STATUS.HOLD, 'Conflicting review replay');
      continue;
    }
    if (entry.roundId <= lastRound || rounds.has(entry.roundId)) return result(STATUS.HOLD, 'Out-of-order or ambiguous review round');
    events.set(entry.eventId, entry); reviews.set(entry.reviewId, entry); rounds.add(entry.roundId);
    lastRound = entry.roundId; latest = entry;
    for (const finding of entry.findings) {
      if (!finding.resolved && (finding.severity === 'CRITICAL' ||
          ['security', 'permission', 'data'].includes(finding.blockerType))) return result(STATUS.HOLD, 'Critical blocker: STOP and escalate');
      if (finding.resolved) {
        counts.delete(finding.stableFindingId);
        closed.add(finding.stableFindingId);
      }
      else {
        if (closed.has(finding.stableFindingId)) return result(STATUS.HOLD, 'Reopened finding requires SA/PM reconciliation');
        const count = (counts.get(finding.stableFindingId) ?? 0) + 1;
        counts.set(finding.stableFindingId, count);
        if (count >= 2) return result(STATUS.WF15_STOP, 'Second unresolved round: STOP and escalate');
      }
    }
  }
  if (latest !== undefined && (latest.eventId !== review.eventId || latest.reviewId !== review.reviewId)) return result(STATUS.STALE, 'Replayed older review');
  if (review.headSha !== pr.headSha || review.baseSha !== currentBaseSha ||
      pr.baseSha !== expectedBaseSha || currentBaseSha !== pr.baseSha) return result(STATUS.STALE, 'Review HEAD or base drift');
  if (review.verdict !== 'PASS' || counts.size > 0) return result(STATUS.HOLD, 'Unresolved review findings or non-PASS verdict');
  return result(STATUS.PASS, 'Verified review matches exact HEAD and base');
}
