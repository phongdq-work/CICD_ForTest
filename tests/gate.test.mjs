import test from 'node:test';
import assert from 'node:assert/strict';
import { REPOSITORY, REPOSITORY_ID, BASE_BRANCH, STATUS, isFullSha, assertFullSha,
  createPullRequestSnapshot, createCIResult, createSAReview,
  validatePullRequestRecord, validateCIResult, validateSAReview } from '../orchestrator/contracts.mjs';
import { validatePullRequest, verifyTest, verifyReview, sanitizeSummary } from '../orchestrator/gate.mjs';
const H = 'a'.repeat(40), B = 'b'.repeat(40), H2 = 'c'.repeat(40);
const pr = (patch = {}) => ({ repo: REPOSITORY, repoId: REPOSITORY_ID, number: 9,
  headRepo: REPOSITORY, baseRepo: REPOSITORY, baseBranch: BASE_BRANCH,
  headSha: H, baseSha: B, isFork: false, draft: false, state: 'open', ...patch });
const ci = (patch = {}) => ({ headSha: H, baseSha: B, status: 'PASS', runId: 'run-1', attempt: 1,
  command: 'node --test', environment: 'synthetic', evidence: { verified: true, reference: 'synthetic-run-1' }, ...patch });
const review = (patch = {}) => ({ headSha: H, baseSha: B, prNumber: 9, eventId: 'event-1',
  reviewId: 'review-1', roundId: 1, verdict: 'PASS', verified: true, reference: 'synthetic-review-1', findings: [], ...patch });
const finding = (patch = {}) => ({ stableFindingId: 'SA-001', severity: 'HIGH', resolved: false, ...patch });
const options = (history = [], patch = {}) => ({ currentBaseSha: B, expectedBaseSha: B, history, ...patch });
const changes = (patch = {}) => review({ verdict: 'CHANGES_REQUESTED', findings: [finding()], ...patch });
const second = (patch = {}) => changes({ eventId: 'event-2', reviewId: 'review-2', roundId: 2, ...patch });

test('allowlist and frozen statuses', () => {
  assert.equal(REPOSITORY, 'phongdq-work/CICD'); assert.equal(REPOSITORY_ID, 1489428725);
  assert.equal(BASE_BRANCH, 'integration'); assert.ok(Object.isFrozen(STATUS));
  assert.deepEqual(Object.keys(STATUS), ['PASS', 'FAIL', 'HOLD', 'STALE', 'WF15_STOP']);
});
for (const value of [undefined, null, 123, '', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40), 'g'.repeat(40), H + '\n']) {
  test(`invalid SHA ${String(value).slice(0, 12)}`, () => {
    assert.equal(isFullSha(value), false); assert.throws(() => assertFullSha(value), TypeError);
  });
}
test('valid SHA and builders clone records', () => {
  assert.equal(assertFullSha(H), H);
  for (const [build, record] of [[createPullRequestSnapshot, pr()], [createCIResult, ci()], [createSAReview, review()]]) {
    assert.deepEqual(build(record), record); assert.notEqual(build(record), record);
    assert.throws(() => build({}), TypeError);
  }
});
for (const patch of [{ repo: 'other/repo' }, { repoId: 1 }, { repoId: String(REPOSITORY_ID) },
  { baseBranch: 'main' }, { headRepo: 'fork/repo' }, { baseRepo: 'other/repo' }, { isFork: true },
  { draft: true }, { state: 'closed' }, { state: 'merged' }, { number: 0 }, { isFork: undefined },
  { headSha: H.slice(1) }, { baseSha: B.toUpperCase() }, { headSha: 'z'.repeat(40) }]) {
  test(`PR rejects ${JSON.stringify(patch)}`, () => assert.notEqual(validatePullRequest(pr(patch)).status, STATUS.PASS));
}
test('valid open same-repo PR', () => assert.equal(validatePullRequest(pr()).status, STATUS.PASS));
for (const input of [undefined, null, [], {}, 'untrusted']) {
  test(`malformed inputs ${JSON.stringify(input)}`, () => {
    assert.equal(validatePullRequestRecord(input), false);
    assert.equal(validateCIResult(input), false); assert.equal(validateSAReview(input), false);
    assert.notEqual(validatePullRequest(input).status, STATUS.PASS);
    assert.notEqual(verifyTest(pr(), input).status, STATUS.PASS);
    assert.notEqual(verifyReview(pr(), input, options()).status, STATUS.PASS);
  });
}
for (const status of ['PASS', 'success']) test(`CI passes ${status}`, () => assert.equal(verifyTest(pr(), ci({ status })).status, STATUS.PASS));
for (const status of ['fail', 'failure', 'canceled', 'cancelled', 'timed_out', 'timeout', 'skipped',
  'neutral', 'action_required', 'pending', undefined, 'pass', 'SUCCESS', 'unknown']) {
  test(`CI blocks ${status}`, () => assert.notEqual(verifyTest(pr(), ci({ status })).status, STATUS.PASS));
}
for (const patch of [{ evidence: undefined }, { evidence: { verified: false, reference: 'x' } },
  { evidence: { verified: true } }, { headSha: undefined }, { headSha: H2 }, { headSha: H.slice(1) },
  { headSha: H.toUpperCase() }, { baseSha: H2 }, { command: '' }, { environment: '' }, { runId: '' }, { attempt: 0 }]) {
  test(`CI evidence blocks ${JSON.stringify(patch)}`, () => assert.notEqual(verifyTest(pr(), ci(patch)).status, STATUS.PASS));
}
test('CI rejects denied PR', () => assert.equal(verifyTest(pr({ draft: true }), ci()).status, STATUS.HOLD));
test('review exact HEAD/base passes', () => assert.equal(verifyReview(pr(), review(), options()).status, STATUS.PASS));
for (const patch of [{ headSha: H2 }, { baseSha: H2 }]) test(`review drift ${JSON.stringify(patch)}`, () =>
  assert.equal(verifyReview(pr(), review(patch), options()).status, STATUS.STALE));
for (const patch of [{ currentBaseSha: H2 }, { expectedBaseSha: H2 }]) test(`base drift ${JSON.stringify(patch)}`, () =>
  assert.equal(verifyReview(pr(), review(), options([], patch)).status, STATUS.STALE));
for (const patch of [{ verified: false }, { reference: '' }, { eventId: '' }, { reviewId: '' },
  { roundId: 0 }, { prNumber: 10 }, { verdict: 'HOLD' }, { findings: [finding()] }]) test(`review denied ${JSON.stringify(patch)}`, () =>
  assert.notEqual(verifyReview(pr(), review(patch), options()).status, STATUS.PASS));
test('review requires explicit history and base evidence', () => {
  assert.equal(verifyReview(pr(), review()).status, STATUS.HOLD);
  assert.equal(verifyReview(pr(), review(), options([], { history: undefined })).status, STATUS.HOLD);
  assert.equal(verifyReview(pr(), review(), options([], { currentBaseSha: 'short' })).status, STATUS.HOLD);
});
test('first changes requested holds', () => assert.equal(verifyReview(pr(), changes(), options()).status, STATUS.HOLD));
test('duplicate event/review is idempotent', () => {
  const r = changes();
  assert.equal(verifyReview(pr(), r, options([r, r])).status, STATUS.HOLD);
  assert.equal(verifyReview(pr(), review(), options([review()])).status, STATUS.PASS);
});
test('conflicting duplicate event and review IDs fail closed', () => {
  for (const patch of [{ eventId: 'event-1' }, { reviewId: 'review-1' }]) {
    assert.equal(verifyReview(pr(), second(patch), options([changes()])).status, STATUS.HOLD);
  }
});
test('same unresolved finding in second distinct round stops', () =>
  assert.equal(verifyReview(pr(), second(), options([changes()])).status, STATUS.WF15_STOP));
test('HEAD changes do not reset WF15', () =>
  assert.equal(verifyReview(pr({ headSha: H2 }), second({ headSha: H2 }), options([changes()])).status, STATUS.WF15_STOP));
test('restart replay preserves STOP, later PASS cannot clear it', () => {
  const history = JSON.parse(JSON.stringify([changes(), second()]));
  assert.equal(verifyReview(pr(), review({ eventId: 'e3', reviewId: 'r3', roundId: 3 }), options(history)).status, STATUS.WF15_STOP);
});
test('different finding does not trigger same-finding STOP; omission cannot close unresolved finding', () => {
  assert.equal(verifyReview(pr(), second({ findings: [finding({ stableFindingId: 'SA-002' })] }), options([changes()])).status, STATUS.HOLD);
  assert.equal(verifyReview(pr(), review({ eventId: 'e2', reviewId: 'r2', roundId: 2 }), options([changes()])).status, STATUS.HOLD);
});
test('verified explicit closure permits PASS before STOP', () => {
  assert.equal(verifyReview(pr(), review({ eventId: 'e2', reviewId: 'r2', roundId: 2,
    findings: [finding({ resolved: true })] }), options([changes()])).status, STATUS.PASS);
});
test('out-of-order and ambiguous rounds HOLD', () => {
  assert.equal(verifyReview(pr(), second({ roundId: 1 }), options([changes()])).status, STATUS.HOLD);
  assert.equal(verifyReview(pr(), changes(), options([second({ findings: [] })])).status, STATUS.HOLD);
});
for (const patch of [{ severity: 'CRITICAL' }, { blockerType: 'security' }, { blockerType: 'permission' }, { blockerType: 'data' }]) {
  test(`immediate STOP ${JSON.stringify(patch)}`, () => {
    const r = changes({ findings: [finding(patch)] });
    const actual = verifyReview(pr(), r, options());
    assert.equal(actual.status, STATUS.HOLD); assert.match(actual.summary, /STOP/);
  });
}
test('sanitizer strips synthetic secrets and private paths, with bounded output', () => {
  const tokens = ['ghp_' + 'SYNTHETIC', 'github_pat_' + 'SYNTHETIC', 'sk-' + 'SYNTHETIC',
    'Bearer ' + 'SYNTHETIC', 'token=' + 'SYNTHETIC',
    'token="' + 'SYNTHETIC' + '"', "token='" + 'SYNTHETIC' + "'"];
  for (const value of [...tokens, '/' + 'Users/example/private.txt', '/' + 'Volumes/example/private.txt', 'C:' + '\\private\\example.txt']) {
    assert.doesNotMatch(sanitizeSummary(value), /SYNTHETIC|example|private/);
  }
  assert.equal(sanitizeSummary('x'.repeat(3000)).length, 2000);
  assert.equal(sanitizeSummary('x'.repeat(3000), -1).length, 2000);
  assert.equal(sanitizeSummary('safe summary'), 'safe summary');
});

for (const [value, header] of [
  ['Authorization: Basic U1lOVEhFVElDX09OTFk=', 'Authorization'],
  ['Proxy-Authorization: Basic U1lOVEhFVElDX09OTFk=', 'Proxy-Authorization'],
  ['Authorization=Basic U1lOVEhFVElDX09OTFk=', 'Authorization'],
  ['Proxy-Authorization=Basic U1lOVEhFVElDX09OTFk=', 'Proxy-Authorization'],
  ['Authorization: Bearer SYNTHETIC_ONLY', 'Authorization'],
  ['Proxy-Authorization: Bearer SYNTHETIC_ONLY', 'Proxy-Authorization'],
  ['Authorization: Token SYNTHETIC_ONLY', 'Authorization'],
  ['Authorization: ApiKey SYNTHETIC_ONLY', 'Authorization'],
  ['Authorization: Digest username="synth", response="SYNTHETIC_ONLY"', 'Authorization'],
  ['Authorization="Basic SYNTHETIC_ONLY"', 'Authorization'],
  ["Proxy-Authorization='Basic SYNTHETIC_ONLY'", 'Proxy-Authorization'],
  ['pRoXy-AuThOrIzAtIoN=Basic U1lOVEhFVElDX09OTFk=', 'pRoXy-AuThOrIzAtIoN'],
]) {
  test(`sanitizer fully redacts authorization value ${value}`, () => {
    const clean = sanitizeSummary(`Before ${value} after`);
    assert.equal(clean, `Before ${header}=[REDACTED] after`);
    assert.doesNotMatch(clean, /Basic|Bearer|Token|ApiKey|Digest|SYNTHETIC|U1lOVEhFVElDX09OTFk=/);
  });
}

test('sanitizer bounds Digest parameters and preserves ordinary Basic messages', () => {
  const digest = 'Digest username="synth", realm="r", nonce="n", response="SYNTHETIC_DIGEST"';
  for (const separator of ['\n', '; ']) {
    assert.equal(sanitizeSummary(`Before Authorization: ${digest}${separator}after`),
      `Before Authorization=[REDACTED]${separator}after`);
  }
  assert.equal(sanitizeSummary(`Before ${digest} after`), 'Before [REDACTED] after');
  assert.equal(sanitizeSummary('Before Basic U1lOVEhFVElDX09OTFk= after'), 'Before [REDACTED] after');
  assert.equal(sanitizeSummary('Basic check passed after gate review'), 'Basic check passed after gate review');
});

for (const value of [
  'ghp_SYNTHETIC_ONLY', 'gho_SYNTHETIC_ONLY', 'ghu_SYNTHETIC_ONLY',
  'ghs_SYNTHETIC_ONLY', 'ghr_SYNTHETIC_ONLY', 'github_pat_SYNTHETIC_ONLY',
  'sk-SYNTHETIC_ONLY', 'Bearer SYNTHETIC_ONLY', 'token=SYNTHETIC_ONLY',
  'secret=SYNTHETIC_ONLY', 'password=SYNTHETIC_ONLY', 'authorization:SYNTHETIC_ONLY',
  'Authorization: Bearer SYNTHETIC_ONLY', 'secret="SYNTHETIC ONLY"',
  "password='SYNTHETIC ONLY'",
]) {
  test(`sanitizer redacts synthetic auth ${value}`, () => {
    const clean = sanitizeSummary(`Before ${value} after`);
    assert.doesNotMatch(clean, /SYNTHETIC/);
    assert.match(clean, /\[REDACTED\]/);
    assert.ok(clean.startsWith('Before '));
    assert.ok(clean.endsWith(' after'));
  });
}

for (const value of [
  '/home/example/private.txt', '/tmp/example/private.txt', '/var/run/secret',
  ...['Users', 'Volumes', 'etc', 'opt', 'root', 'private', 'runner', 'github',
    'workspace', 'usr', 'proc', 'custom'].map(root => `/${root}/example/private.txt`),
  'C:\\Users\\example\\secret.txt', 'z:\\example\\secret.txt',
  '"/Volumes/My Passport/example/private.txt"', '"C:\\Program Files\\example\\secret.txt"',
]) {
  test(`sanitizer redacts absolute path ${value}`, () => {
    const clean = sanitizeSummary(`Before ${value} after`);
    assert.doesNotMatch(clean, /example|private\.txt|secret|My Passport|Program Files/);
    assert.match(clean, /\[PRIVATE_PATH\]/);
    assert.ok(clean.startsWith('Before '));
    assert.ok(clean.endsWith(' after'));
    assert.equal(sanitizeSummary(value + 'x'.repeat(3000)).length <= 2000, true);
  });
}

test('sanitizer preserves ordinary messages and enforces caller limits', () => {
  const message = 'Tests passed: 12/12; review complete.';
  assert.equal(sanitizeSummary(message), message);
  for (const limit of [undefined, -1, NaN, Infinity, 2001, 3000]) {
    assert.equal(sanitizeSummary('x'.repeat(3000), limit).length, 2000);
  }
  assert.equal(sanitizeSummary('safe summary', 0), '');
  assert.equal(sanitizeSummary('safe summary', 4), 'safe');
});

test('reopened stable finding requires reconciliation after verified closure', () => {
  const closure = review({ eventId: 'e2', reviewId: 'r2', roundId: 2,
    findings: [finding({ resolved: true })] });
  assert.equal(verifyReview(pr(), second({ eventId: 'e3', reviewId: 'r3', roundId: 3 }),
    options([changes(), closure])).status, STATUS.HOLD);
});
