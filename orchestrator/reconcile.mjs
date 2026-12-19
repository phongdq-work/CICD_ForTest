import { REPOSITORY, REPOSITORY_ID, STATUS, isFullSha } from './contracts.mjs';
import { deriveQueue, formatQueueStatus, parseReadyAt, sanitizeQueueOutput } from './queue.mjs';
// Contexts are process-local capabilities. Private snapshots cannot be forged or
// mutated through provider-facing output; restart a scan after a process restart.
const scans = new WeakMap();
function continuation(expectedCursor, items, blocked) {
  const context = Object.freeze({ expectedCursor });
  scans.set(context, { items: structuredClone(items), blocked });
  return context;
}

export const MIN_POLL_INTERVAL_MS = 2 * 60 * 1000;
export const MAX_POLL_INTERVAL_MS = 5 * 60 * 1000;
export const DEFAULT_POLL_INTERVAL_MS = MAX_POLL_INTERVAL_MS;
export const MAX_ACTIVE_ITEMS_PER_PASS = 20;
export const MAX_READ_RETRIES = 1;
const id = v => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v)) || (Number.isSafeInteger(v) && v > 0);
export function buildDedupKey({ repoId, prNumber, releaseId, action, headSha, runId, attempt } = {}) {
  if (repoId !== REPOSITORY_ID || !isFullSha(headSha) || !id(action) || !id(runId) ||
      !Number.isSafeInteger(attempt) || attempt < 1 ||
      (prNumber !== undefined ? !Number.isSafeInteger(prNumber) || prNumber < 1 || releaseId !== undefined : !id(releaseId))) throw new TypeError('Invalid dedup identity');
  return JSON.stringify([repoId, prNumber === undefined ? ['release', releaseId] : ['pr', prNumber], action, headSha, runId, attempt]);
}
const transient = e => e?.status === 429 || (e?.status >= 500 && e?.status <= 599) ||
  ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH'].includes(e?.code);
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** One bounded pass only. Caller owns the active window and persists returned emitted keys. */
export async function reconcileActiveWindow({ eventHint, adapter, cursor = null, scanContext = null, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  maxItems = MAX_ACTIVE_ITEMS_PER_PASS, seenKeys = new Set(), slotContext, backoffMs = 1000, sleep = defaultSleep } = {}) {
  let attempts = 0;
  let readRetries = 0;
  let incompleteScan = cursor !== null && cursor !== '';
  let nextCursor = null;
  let items = [];
  let blocked = false;
  let outputContext = null;
  const stop = (reason, status = STATUS.HOLD, headSha = null, deduped = false) => ({ status, attempts, incompleteScan, nextCursor,
    scanContext: outputContext ?? (incompleteScan ? continuation(nextCursor, items, true) : null), availableSlots: 0, deduped, dispatchable: [], nextActionable: null, emittedKeys: [], summary: formatQueueStatus({ status, reason: sanitizeQueueOutput(reason), headSha }) });
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < MIN_POLL_INTERVAL_MS || pollIntervalMs > MAX_POLL_INTERVAL_MS ||
      !Number.isSafeInteger(maxItems) || maxItems < 1 || !Number.isInteger(backoffMs) || backoffMs < 0 || backoffMs > 5000 ||
      typeof sleep !== 'function' || !(seenKeys instanceof Set) || typeof adapter?.listActiveItems !== 'function') return stop('Invalid read-only reconcile configuration');
  if (cursor !== null && cursor !== '') {
    const prior = scanContext && scans.get(scanContext);
    if (!prior || scanContext.expectedCursor !== cursor) {
      incompleteScan = true;
      return stop('Unverified scan continuation');
    }
    items = structuredClone(prior.items);
    blocked = prior.blocked;
  } else if (scanContext !== null) {
    incompleteScan = true;
    return stop('Unexpected scan context');
  }
  const limit = Math.min(maxItems, MAX_ACTIVE_ITEMS_PER_PASS);
  const read = async fn => {
    for (let retry = 0; ; retry++) {
      attempts++;
      try { return await fn(); }
      catch (e) { if (retry >= MAX_READ_RETRIES || readRetries >= MAX_READ_RETRIES || !transient(e)) throw e; readRetries++; await sleep(backoffMs); }
    }
  };
  try {
    const page = await read(() => adapter.listActiveItems({ repo: REPOSITORY, repoId: REPOSITORY_ID, cursor, limit }));
    if (!page || !Array.isArray(page.items)) return stop('Invalid active window readback');
    // Cursors are opaque adapter state, never copied into public summary text.
    nextCursor = page.nextCursor ?? null;
    incompleteScan = page.hasMore === true || page.incompleteScan === true || page.items.length > limit || nextCursor !== null;
    blocked ||= page.items.length > limit || page.incompleteScan === true;
    for (const snapshot of page.items.slice(0, limit)) {
      if (snapshot?.repo !== REPOSITORY || snapshot?.repoId !== REPOSITORY_ID || !isFullSha(snapshot?.headSha) || !Number.isSafeInteger(snapshot?.number) || snapshot.number < 1) return stop('Foreign or invalid active item');
      const current = typeof adapter.readItemState === 'function' ? await read(() => adapter.readItemState({ repo: REPOSITORY, repoId: REPOSITORY_ID, number: snapshot.number })) : snapshot;
      if (current?.repo !== REPOSITORY || current?.repoId !== REPOSITORY_ID || current?.number !== snapshot.number || !isFullSha(current?.headSha)) return stop('Invalid current item readback');
      // Retain conflicting observations conservatively (especially RUNNING).
      if (!items.some(i => JSON.stringify(i) === JSON.stringify(current))) items.push(structuredClone(current));
    }
    if (incompleteScan) {
      outputContext = continuation(nextCursor, items, blocked);
      return stop('Incomplete active scan; bounded continuation required');
    }
    if (blocked) {
      incompleteScan = true;
      return stop('Earlier scan page was truncated or unverifiable');
    }
    if (eventHint != null) {
      if (eventHint.repo !== REPOSITORY || eventHint.repoId !== REPOSITORY_ID || !isFullSha(eventHint.headSha)) return stop('Invalid event identity');
      const current = items.find(i => i.number === (eventHint.prNumber ?? eventHint.number));
      if (!current || eventHint.headSha !== current.headSha) return stop('Event source drift', STATUS.STALE, current?.headSha);
      buildDedupKey({ ...eventHint, prNumber: eventHint.prNumber ?? eventHint.number });
      if (eventHint.runId !== current.runId || eventHint.attempt !== current.attempt || eventHint.action !== current.action) return stop('Event run identity drift', STATUS.STALE, current.headSha);
      for (const field of ['timestamp', 'sequence']) {
        if (eventHint[field] !== undefined) {
          const a = field === 'timestamp' ? parseReadyAt(eventHint[field]) : eventHint[field];
          const b = field === 'timestamp' ? parseReadyAt(current[field]) : current[field];
          if (!Number.isFinite(a) || !Number.isFinite(b) || a < b) return stop('Out-of-order or unverifiable event', STATUS.STALE, current.headSha);
        }
      }
    }
    const eligible = [];
    const keys = new Map();
    let deduped = false;
    for (const item of items) {
      if (item.state !== 'READY_SIGNAL') { eligible.push(item); continue; }
      const key = buildDedupKey({ ...item, prNumber: item.number });
      if (seenKeys.has(key) || keys.has(key)) { deduped = true; continue; }
      keys.set(key, item);
      eligible.push(item);
    }
    const queue = deriveQueue(eligible, slotContext);
    const emittedKeys = queue.nextActionable ? [...keys].filter(([, i]) => i.number === queue.nextActionable.number && i.headSha === queue.nextActionable.headSha).map(([key]) => key).slice(0, 1) : [];
    return { ...queue, attempts, incompleteScan, nextCursor, deduped, emittedKeys };
  } catch { incompleteScan = true; return stop('Read failed or invalid current identity; reconcile held'); }
}
