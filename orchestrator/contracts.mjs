/** Synthetic/provider-adapted records; verified flags require independent caller readback. */
export const REPOSITORY = 'phongdq-work/CICD';
export const REPOSITORY_ID = 1489428725;
export const BASE_BRANCH = 'integration';
export const STATUS = Object.freeze(Object.fromEntries(
  ['PASS', 'FAIL', 'HOLD', 'STALE', 'WF15_STOP'].map(value => [value, value])));
export const isFullSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
export function assertFullSha(value) {
  if (!isFullSha(value)) throw new TypeError('Invalid full commit SHA');
  return value;
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
export function validatePullRequestRecord(pr) {
  return object(pr) && pr.repo === REPOSITORY && pr.repoId === REPOSITORY_ID &&
    pr.headRepo === REPOSITORY && pr.baseRepo === REPOSITORY &&
    pr.baseBranch === BASE_BRANCH && Number.isSafeInteger(pr.number) && pr.number > 0 &&
    typeof pr.isFork === 'boolean' && typeof pr.draft === 'boolean' &&
    text(pr.state) && isFullSha(pr.headSha) && isFullSha(pr.baseSha);
}
export function validateCIResult(ci) {
  return object(ci) && isFullSha(ci.headSha) && isFullSha(ci.baseSha) &&
    text(ci.status) && object(ci.evidence) && ci.evidence.verified === true &&
    text(ci.evidence.reference) && text(ci.command) && text(ci.environment) &&
    text(ci.runId) && Number.isSafeInteger(ci.attempt) && ci.attempt > 0;
}
export function validateSAReview(review) {
  return object(review) && isFullSha(review.headSha) && isFullSha(review.baseSha) &&
    text(review.eventId) && text(review.reviewId) && Number.isSafeInteger(review.roundId) &&
    review.roundId > 0 && Number.isSafeInteger(review.prNumber) && review.prNumber > 0 &&
    ['PASS', 'CHANGES_REQUESTED', 'HOLD'].includes(review.verdict) &&
    review.verified === true && text(review.reference) && Array.isArray(review.findings) &&
    review.findings.every(finding => object(finding) && text(finding.stableFindingId) &&
      ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(finding.severity) &&
      typeof finding.resolved === 'boolean' &&
      (finding.blockerType === undefined || ['security', 'permission', 'data', 'none'].includes(finding.blockerType))) &&
    new Set(review.findings.map(f => f.stableFindingId)).size === review.findings.length &&
    (review.verdict !== 'PASS' || review.findings.every(f => f.resolved));
}
function build(value, validate, label) {
  if (!validate(value)) throw new TypeError(`Invalid ${label} record`);
  return structuredClone(value);
}
export const createPullRequestSnapshot = value => build(value, validatePullRequestRecord, 'PR');
export const createCIResult = value => build(value, validateCIResult, 'CI');
export const createSAReview = value => build(value, validateSAReview, 'SA');
