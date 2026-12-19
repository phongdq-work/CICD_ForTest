import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { REPOSITORY, REPOSITORY_ID } from '../orchestrator/contracts.mjs';
import { QUEUE_STATE, evaluateMacMiniSlotGuard, computeAvailableSlots, rankReadyItems, deriveQueue, formatQueueStatus } from '../orchestrator/queue.mjs';
import { buildDedupKey, reconcileActiveWindow, MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS, MAX_ACTIVE_ITEMS_PER_PASS, MAX_READ_RETRIES } from '../orchestrator/reconcile.mjs';
const headSha = 'a'.repeat(40);
const slot = { occupancyState: 'IDLE', quotaState: 'AVAILABLE' };
const item = (overrides = {}) => ({ repo: REPOSITORY, repoId: REPOSITORY_ID, number: 7, headSha,
  state: 'READY_SIGNAL', dependencies: [], poAuthorized: true, verifiedPmPriority: 1,
  readyAt: '2026-12-13T01:00:00Z', nextRole: 'SA', nextAction: 'Review exact source',
  link: 'https://github.com/phongdq-work/CICD/issues/7', action: 'review', runId: 'run-1', attempt: 1,
  timestamp: '2026-12-13T01:00:00Z', sequence: 2, ...overrides });
const hint = (overrides = {}) => ({ ...item(), prNumber: 7, ...overrides });
const key = i => buildDedupKey({ ...i, prNumber: i.number });
const reconcile = (items = [item()], options = {}) => reconcileActiveWindow({ adapter: { listActiveItems: async () => ({ items }) }, slotContext: slot, sleep: async () => {}, ...options });

test('S09: frozen states and deterministic priority, FIFO, number; one signal only', () => {
  assert.ok(Object.isFrozen(QUEUE_STATE));
  assert.equal(Object.keys(QUEUE_STATE).length, 7);
  const tasks = [item({ number: 9, verifiedPmPriority: 2 }), item({ number: 8 }), item({ number: 6 }), item({ number: 5, readyAt: '2026-12-13T02:00:00Z' })];
  assert.deepEqual(rankReadyItems(tasks).map(i => i.number), [6, 8, 5, 9]);
  const q = deriveQueue(tasks, slot);
  assert.equal(q.nextActionable.number, 6);
  assert.equal(q.dispatchable.length, 1);
  assert.equal(q.items.find(i => i.number === 8).state, 'READY_SIGNAL');
  assert.equal(computeAvailableSlots(slot), 1);
  assert.equal(rankReadyItems([item({ readyAt: 0 })]).length, 1);
});
for (const [label, delta] of Object.entries({
  'FD P0': { flowdeskP0Active: true }, competing: { otherLocalSessionActive: true }, unknown: { occupancyState: 'UNKNOWN' },
  occupied: { occupancyState: 'OCCUPIED' }, missingOccupancy: { occupancyState: undefined }, invalidOccupancy: { occupancyState: false },
  unknownExit: { lastExitState: 'UNKNOWN', verifiedCompletion: true, exitState: 'CLEAN' },
  unconfirmedExit: { lastExitState: 'CLEAN', exitState: 'CLEAN' }, release: { releasingSlot: true },
  incompleteExit: { releasingSlot: true, verifiedCompletion: true, exitState: 'RUNNING' },
  pause: { poPaused: true }, kill: { killSwitch: true }, api: { openAiApiKeySet: true },
  env: { env: { OPENAI_API_KEY: 'synthetic-value' } }, unknownQuota: { quotaState: 'UNKNOWN' },
  exhausted: { quotaState: 'EXHAUSTED' }, missingQuota: { quotaState: undefined }, invalidQuota: { quotaState: 1 }
})) test(`S09/S12 slot guard: ${label}`, () => {
  const context = { ...slot, ...delta };
  assert.equal(evaluateMacMiniSlotGuard(context).status, 'HOLD');
  const q = deriveQueue([item(), item({ number: 8 })], context);
  assert.equal(q.availableSlots, 0); assert.equal(q.status, 'HOLD'); assert.equal(q.nextActionable, null); assert.deepEqual(q.dispatchable, []);
});
test('S09: release requires explicit verified clean completion', () => {
  for (const exitState of ['CLEAN', 'COMPLETED']) assert.equal(computeAvailableSlots({ ...slot, releasingSlot: true, verifiedCompletion: true, exitState }), 1);
  assert.equal(computeAvailableSlots(), 0);
  assert.equal(computeAvailableSlots(null), 0);
});
for (const [label, delta, expected] of [
  ['wrong repo', { repo: 'other/repo' }, 'HOLD'], ['wrong id', { repoId: 1 }, 'HOLD'],
  ['short sha', { headSha: 'abc123' }, 'HOLD'], ['invalid number', { number: 0 }, 'HOLD'],
  ['unknown state', { state: 'READY' }, 'HOLD'], ['cancelled', { cancelled: true }, 'HOLD'],
  ['stop', { state: 'WF15_STOP' }, 'HOLD'], ['stop flag', { wf15Stop: true }, 'HOLD'],
  ['hold', { state: 'HOLD' }, 'HOLD'], ['stale', { stale: true }, 'STALE'],
  ['missing dependency', { dependencies: undefined }, 'WAITING_DEPENDENCY'],
  ['unverified dependency', { dependencies: [{ state: 'DONE' }] }, 'WAITING_DEPENDENCY'],
  ['waiting po', { poAuthorized: false }, 'WAITING_PO'], ['explicit waiting po', { state: 'WAITING_PO' }, 'WAITING_PO'],
  ['running', { state: 'RUNNING', operatorConfirmed: true }, 'RUNNING'],
  ['unverified running', { state: 'RUNNING' }, 'HOLD'], ['done', { state: 'DONE', verifiedCompletion: true }, 'DONE'],
  ['unverified done', { state: 'DONE' }, 'HOLD'], ['invalid date', { readyAt: 'yesterday' }, 'HOLD'],
  ['priority unverified', { verifiedPmPriority: true }, 'HOLD'], ['priority fraction', { verifiedPmPriority: 1.5 }, 'HOLD'],
  ['priority zero', { verifiedPmPriority: 0 }, 'HOLD'], ['priority infinity', { verifiedPmPriority: Infinity }, 'HOLD']
]) test(`S09 exclusion: ${label}`, () => {
  const i = item(delta); assert.equal(rankReadyItems([i]).length, 0);
  assert.equal(deriveQueue([i], slot).items[0].state, expected);
});
test('S09: confirmed running item consumes the only slot', () => {
  assert.equal(deriveQueue([item(), item({ number: 8, state: 'RUNNING', operatorConfirmed: true })], slot).dispatchable.length, 0);
});
test('S10 constants and dedup canonical identities', () => {
  assert.deepEqual([MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS, MAX_ACTIVE_ITEMS_PER_PASS, MAX_READ_RETRIES], [120000, 300000, 300000, 20, 1]);
  const i = { ...item(), prNumber: 7 };
  assert.equal(buildDedupKey(i), buildDedupKey({ ...i }));
  for (const change of [{ repoId: 0 }, { prNumber: 0 }, { action: '' }, { headSha: 'a' }, { runId: undefined }, { attempt: 0 }, { attempt: 1.2 }, { releaseId: 'r1' }]) assert.throws(() => buildDedupKey({ ...i, ...change }));
  assert.notEqual(buildDedupKey({ ...i, prNumber: undefined, releaseId: '7' }), buildDedupKey(i));
});
test('S10: hints read current truth, missed event recovered, bounded adapter arguments', async () => {
  let reads = 0;
  const adapter = { listActiveItems: async args => {
    assert.deepEqual(args, { repo: REPOSITORY, repoId: REPOSITORY_ID, cursor: null, limit: 20 });
    return { items: [item({ state: 'HOLD' })] };
  }, readItemState: async args => { reads++; assert.equal(args.number, 7); return item(); } };
  const result = await reconcile([], { eventHint: hint(), adapter });
  assert.equal(reads, 1); assert.equal(result.status, 'READY_SIGNAL'); assert.equal(result.emittedKeys.length, 1);
  assert.equal((await reconcile()).nextActionable.number, 7);
});
test('S10: duplicate/restart ignored, input seen set remains unchanged', async () => {
  const seenKeys = new Set([key(item())]);
  const result = await reconcile([item()], { eventHint: hint(), seenKeys });
  assert.equal(result.deduped, true); assert.deepEqual(result.emittedKeys, []); assert.equal(result.nextActionable, null); assert.equal(seenKeys.size, 1);
});
for (const delta of [{ headSha: 'b'.repeat(40) }, { sequence: 1 }, { timestamp: '2026-12-12T01:00:00Z' }, { sequence: 'old' }]) test(`S10: stale/out-of-order ${JSON.stringify(delta)}`, async () => {
  const r = await reconcile([item()], { eventHint: hint(delta) });
  assert.equal(r.status, 'STALE'); assert.equal(r.dispatchable.length, 0); assert.equal(r.summary.evidence.headSha, headSha);
});
for (const page of [
  { items: Array.from({ length: 21 }, (_, n) => item({ number: n + 1 })), nextCursor: 'page-2' },
  { items: [item()], hasMore: true, nextCursor: 'page-2' }, { items: [item()], incompleteScan: true, nextCursor: 'page-2' }
]) test('S10: incomplete bounded scan never emits global ready', async () => {
  const r = await reconcile([], { adapter: { listActiveItems: async () => page } });
  assert.equal(r.incompleteScan, true); assert.equal(r.status, 'HOLD'); assert.equal(r.nextCursor, 'page-2'); assert.deepEqual(r.dispatchable, []);
});
for (const pollIntervalMs of [0, 119999, 300001, NaN, Infinity, '300000', null]) test(`S10: invalid poll ${pollIntervalMs}`, async () => {
  let calls = 0;
  const r = await reconcile([], { pollIntervalMs, adapter: { listActiveItems: async () => { calls++; return { items: [] }; } } });
  assert.equal(r.status, 'HOLD'); assert.equal(calls, 0);
});
for (const pollIntervalMs of [120000, 300000]) test('S10: valid poll boundaries and hard limit', async () => {
  const r = await reconcile([], { pollIntervalMs, maxItems: 100, adapter: { listActiveItems: async args => { assert.equal(args.limit, 20); return { items: [item()] }; } } });
  assert.equal(r.status, 'READY_SIGNAL');
});
for (const error of [{ status: 429 }, { status: 503 }, { code: 'ETIMEDOUT' }]) {
  for (const succeeds of [true, false]) test(`S10 retry ${JSON.stringify(error)} success=${succeeds}`, async () => {
    let calls = 0; const sleeps = [];
    const r = await reconcile([], { backoffMs: 5000, sleep: async ms => sleeps.push(ms), adapter: { listActiveItems: async () => {
      calls++; if (calls === 1 || !succeeds) throw error; return { items: [item()] };
    } } });
    assert.equal(calls, 2); assert.equal(r.attempts, 2); assert.deepEqual(sleeps, [5000]);
    assert.equal(r.status, succeeds ? 'READY_SIGNAL' : 'HOLD');
  });
}
for (const status of [400, 401, 403, 404]) test(`S10: no auth/4xx retry ${status}`, async () => {
  let calls = 0;
  const r = await reconcile([], { adapter: { listActiveItems: async () => { calls++; throw { status }; } } });
  assert.equal(calls, 1); assert.equal(r.status, 'HOLD');
});
test('S10/S12: missing adapter, foreign truth and malformed page fail closed', async () => {
  assert.equal((await reconcileActiveWindow()).status, 'HOLD');
  for (const i of [item({ repo: 'foreign/repo' }), item({ repoId: 1 }), item({ headSha: 'bad' })]) assert.equal((await reconcile([i])).status, 'HOLD');
  assert.equal((await reconcile([], { adapter: { listActiveItems: async () => ({}) } })).status, 'HOLD');
});
test('S12: sanitizer protects every projected output and summary; full evidence SHA', async () => {
  const unsafe = 'Authorization: Basic c3ludGhldGljOnNlY3JldA== ghs_syntheticToken123 /home/synthetic/file /Users/synthetic/file C:\\synthetic\\file';
  const i = item({ reason: unsafe, nextRole: unsafe, nextAction: unsafe, link: 'https://github.com/foreign/repo/issues/7', arbitrarySecret: unsafe });
  for (const r of [deriveQueue([i], slot), await reconcile([i]), formatQueueStatus({ reason: unsafe, nextActionable: i })]) {
    const output = JSON.stringify(r);
    for (const leak of ['c3ludGhldGlj', 'ghs_', '/home/', '/Users/', 'C:\\\\synthetic', 'foreign/repo']) assert.ok(!output.includes(leak), leak);
    const summary = r.summary ?? r;
    assert.equal(summary.evidence.headSha, headSha);
    for (const name of ['nextRole', 'nextAction', 'link']) assert.ok(!Array.isArray(summary[name]));
    assert.equal(summary.link, null);
  }
  for (const link of ['https://github.com/phongdq-work/CICD/issues/7?token=unsafe', 'https://github.com/phongdq-work/CICD/../other/issues/7', 'https://github.com/phongdq-work/CICD.evil/issues/7']) assert.equal(formatQueueStatus({ nextActionable: item({ link }) }).link, null);
});
test('S09/S10/S12 static: no network/execution/daemon and zero npm dependencies', async () => {
  for (const name of ['queue', 'reconcile']) {
    const code = await readFile(new URL(`../orchestrator/${name}.mjs`, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /node:(?:http|https|child_process)|\bfetch\s*\(|\bsetInterval\s*\(/);
  }
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) assert.equal(Object.keys(pkg[field] ?? {}).length, 0);
});

for (const delta of [{ isFork: true }, { draft: true }, { headRepo: 'foreign/repo' }, { baseRepo: 'foreign/repo' }, { readyAt: '2026-02-30T00:00:00Z' }]) test('S09: reject foreign/draft/calendar-invalid metadata', () => {
  assert.equal(rankReadyItems([item(delta)]).length, 0);
});
for (const delta of [{ runId: 'old-run' }, { attempt: 2 }, { action: 'old-action' }]) test('S10: same SHA obsolete run identity cannot emit', async () => {
  const r = await reconcile([item()], { eventHint: hint(delta) });
  assert.equal(r.status, 'STALE'); assert.deepEqual(r.emittedKeys, []);
});
test('S10: emitted key checkpoint suppresses only prior signal on next pass', async () => {
  const tasks = [item(), item({ number: 8 })];
  const first = await reconcile(tasks);
  const second = await reconcile(tasks, { seenKeys: new Set(first.emittedKeys) });
  assert.equal(first.nextActionable.number, 7);
  assert.equal(second.nextActionable.number, 8);
  assert.equal(second.deduped, true);
  assert.equal(first.emittedKeys.length, 1); assert.equal(second.emittedKeys.length, 1);
});
test('S09: verified dependency completion permits ranking without changing canonical records', () => {
  const i = item({ dependencies: [{ verified: true, state: 'DONE' }] });
  const before = structuredClone(i);
  assert.equal(deriveQueue([i], slot).nextActionable.number, 7);
  assert.deepEqual(i, before);
});
test('S10: optional truth read retries once and respects current SHA', async () => {
  let calls = 0;
  const r = await reconcile([], { adapter: {
    listActiveItems: async () => ({ items: [item()] }),
    readItemState: async () => { if (++calls === 1) throw { status: 429 }; return item({ headSha: 'b'.repeat(40) }); }
  }, eventHint: hint() });
  assert.equal(calls, 2); assert.equal(r.status, 'STALE'); assert.equal(r.summary.evidence.headSha, 'b'.repeat(40));
});
test('S10: invalid read limits/backoff rejected before adapter calls', async () => {
  for (const options of [{ maxItems: 0 }, { maxItems: 1.5 }, { backoffMs: 5001 }, { backoffMs: -1 }]) {
    let calls = 0;
    const r = await reconcile([], { ...options, adapter: { listActiveItems: async () => { calls++; return { items: [] }; } } });
    assert.equal(calls, 0); assert.equal(r.status, 'HOLD');
  }
});
test('S12: exceptions cannot leak details through HOLD summary', async () => {
  const r = await reconcile([], { adapter: { listActiveItems: async () => { throw new Error('Authorization: Basic c3ludGhldGljOnNlY3JldA== ghs_fake /Users/synthetic/file'); } } });
  assert.equal(r.status, 'HOLD'); assert.doesNotMatch(JSON.stringify(r), /c3ludGhldGlj|ghs_|\/Users\//);
});
test('S10: retry budget shared across all read-only calls in the pass', async () => {
  let listCalls = 0; let detailCalls = 0; let sleeps = 0;
  const r = await reconcile([], { sleep: async () => { sleeps++; }, adapter: {
    listActiveItems: async () => { if (++listCalls === 1) throw { status: 429 }; return { items: [item()] }; },
    readItemState: async () => { detailCalls++; throw { status: 503 }; }
  } });
  assert.equal(r.status, 'HOLD'); assert.equal(listCalls, 2); assert.equal(detailCalls, 1); assert.equal(sleeps, 1);
});


test('SA-F05-01: verified pages retain occupancy, priority and deduplicate observations', async () => {
  for (const running of [true, false]) {
    const firstItem = item(running ? { state: 'RUNNING', operatorConfirmed: true } : {});
    const first = await reconcile([], { adapter: { listActiveItems: async () => ({ items: [firstItem], nextCursor: 'page-2', hasMore: true }) } });
    assert.equal(first.incompleteScan, true);
    assert.equal(first.scanContext.expectedCursor, 'page-2');
    const second = await reconcile([firstItem, item({ number: 8, verifiedPmPriority: 2 })], { cursor: first.nextCursor, scanContext: first.scanContext });
    assert.equal(second.incompleteScan, false);
    assert.equal(second.items.length, 2);
    assert.equal(second.availableSlots, running ? 0 : 1);
    assert.equal(second.status, running ? 'HOLD' : 'READY_SIGNAL');
    assert.equal(second.nextActionable?.number ?? null, running ? null : 7);
  }
});
test('SA-F05-01: missing, forged, cloned and mismatched contexts fail before reading', async () => {
  const first = await reconcile([], { adapter: { listActiveItems: async () => ({ items: [item({ state: 'RUNNING', operatorConfirmed: true })], nextCursor: 'page-2' }) } });
  for (const [cursor, scanContext] of [['page-2', undefined], ['wrong', first.scanContext], ['page-2', {}], ['page-2', { expectedCursor: 'page-2' }], ['page-2', structuredClone(first.scanContext)]]) {
    let calls = 0;
    const result = await reconcile([], { cursor, scanContext, adapter: { listActiveItems: async () => { calls++; return { items: [item()] }; } } });
    assert.equal(calls, 0); assert.equal(result.status, 'HOLD'); assert.equal(result.incompleteScan, true);
    assert.equal(result.availableSlots, 0); assert.equal(result.nextActionable, null); assert.deepEqual(result.emittedKeys, []);
  }
});
test('SA-F05-01: three pages preserve items and hard cap; truncated scans stay held', async () => {
  const first = await reconcile([], { adapter: { listActiveItems: async () => ({ items: [item()], nextCursor: 'two' }) } });
  const second = await reconcile([item({ number: 8 })], { cursor: 'two', scanContext: first.scanContext,
    adapter: { listActiveItems: async ({ limit }) => { assert.equal(limit, 20); return { items: [item({ number: 8 })], nextCursor: 'three' }; } } });
  const last = await reconcile([item({ number: 9 })], { cursor: 'three', scanContext: second.scanContext });
  assert.deepEqual(last.ranked.map(i => i.number), [7, 8, 9]);
  let reads = 0;
  const truncated = await reconcile([], { adapter: { listActiveItems: async () => ({ items: Array.from({ length: 21 }, (_, n) => item({ number: n + 1 })), nextCursor: 'end' }), readItemState: async ({ number }) => { reads++; return item({ number }); } } });
  assert.equal(reads, 20);
  const held = await reconcile([], { cursor: 'end', scanContext: truncated.scanContext });
  assert.equal(held.status, 'HOLD'); assert.equal(held.incompleteScan, true);
});
for (const unsafe of [
  'api_key=SYNTHETIC_CREDENTIAL', 'client_secret=SYNTHETIC_SECRET', 'access_token=SYNTHETIC_TOKEN',
  'https://user:SYNTHETIC_PASS@github.com/phongdq-work/CICD/pull/10',
  'file:///home/example/private.txt', 'file:///Users/example/secret.txt',
  'Authorization: Basic U1lOVEhFVElDX09OTFk=', 'ghs_SYNTHETIC_ONLY', '/home/example/private.txt',
  'X-API-KEY: "SYNTHETIC_QUOTED value"', "refresh_token='SYNTHETIC_QUOTED value'",
  'PRIVATE_KEY:SYNTHETIC_PRIVATE', 'http://SYNTHETIC_USERINFO@host',
  '"file:///Users/example/private file.txt"', "'file:///home/example/private file.txt'"
]) test(`SA-F05-02: all output fields redact ${unsafe}`, async () => {
  const i = item({ nextRole: unsafe, nextAction: unsafe, reason: unsafe, summary: unsafe, link: unsafe });
  for (const result of [deriveQueue([i], slot), await reconcile([i]), formatQueueStatus({ reason: unsafe, nextActionable: i })]) {
    assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_|U1lOVEhFVElDX09OTFk|file:\/\/|\/home\/example|\/Users\/example/);
    assert.equal((result.summary ?? result).link, null);
  }
});
test('SA-F05-02: strict links and bounded long strings', () => {
  for (const suffix of ['?api_key=SYNTHETIC_CREDENTIAL', '#access_token=SYNTHETIC_TOKEN']) {
    assert.equal(formatQueueStatus({ nextActionable: item({ link: `https://github.com/phongdq-work/CICD/pull/10${suffix}` }) }).link, null);
  }
  const result = deriveQueue([item({ summary: 'a'.repeat(2100), reason: 'b'.repeat(2100) })], slot);
  assert.equal(result.items[0].summary.length, 2000); assert.equal(result.items[0].reason.length, 180);
});
