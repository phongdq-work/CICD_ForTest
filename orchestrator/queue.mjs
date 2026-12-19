import { REPOSITORY, REPOSITORY_ID, STATUS, isFullSha } from './contracts.mjs';
import { sanitizeSummary } from './gate.mjs';

// Redact before truncating, so a length bound cannot expose a partial credential.
export function sanitizeQueueOutput(value, limit = 2000) {
  const text = String(value ?? '')
    .replace(/\b(?:Proxy-)?Authorization\s*[:=][^\r\n]*/gi, '[REDACTED]')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^@\s/"'<>]+)@/gi, '$1[REDACTED]@')
    .replace(/(["'])file:\/\/[^\r\n]*?\1/gi, '[PRIVATE_PATH]')
    .replace(/\bfile:\/\/[^\s"'<>),;\]}]*/gi, '[PRIVATE_PATH]')
    .replace(/\b([A-Za-z0-9_.-]*(?:key|secret|token|password|passwd|pwd|credential|auth)[A-Za-z0-9_.-]*)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&;,<>]+)/gi, '$1=[REDACTED]');
  return sanitizeSummary(text, Math.min(2000, Number.isSafeInteger(limit) && limit > 0 ? limit : 2000));
}

export const QUEUE_STATE = Object.freeze(Object.fromEntries(
  ['WAITING_DEPENDENCY', 'WAITING_PO', 'READY_SIGNAL', 'RUNNING', 'HOLD', 'DONE', 'STALE'].map(s => [s, s])));
export const MAX_MAC_MINI_SLOTS = 1;
const positive = n => Number.isSafeInteger(n) && n > 0;
export function evaluateMacMiniSlotGuard(context = {}) {
  const c = context ?? {};
  let reason = 'One manually activated slot available';
  if (c.flowdeskP0Active === true || c.otherLocalSessionActive === true) reason = 'Protected or competing local session';
  else if (c.poPaused === true || c.killSwitch === true) reason = 'Operator pause';
  else if (c.openAiApiKeySet === true || (c.env?.OPENAI_API_KEY != null && String(c.env.OPENAI_API_KEY).length > 0)) reason = 'API billing guard';
  else if (c.occupancyState !== 'IDLE') reason = 'Occupancy not confirmed idle';
  else if (c.quotaState !== 'AVAILABLE') reason = 'Quota not confirmed available';
  else if (c.lastExitState === 'UNKNOWN' ||
    (c.lastExitState !== undefined && !['CLEAN', 'COMPLETED'].includes(c.lastExitState)) ||
    ((c.releasingSlot === true || c.lastExitState !== undefined || c.exitState !== undefined) &&
      !(c.verifiedCompletion === true && ['COMPLETED', 'CLEAN'].includes(c.exitState)))) reason = 'Slot completion not verified';
  const availableSlots = reason === 'One manually activated slot available' ? MAX_MAC_MINI_SLOTS : 0;
  return { status: availableSlots ? STATUS.PASS : STATUS.HOLD, availableSlots, reason: sanitizeQueueOutput(reason, 180) };
}
export const computeAvailableSlots = context => evaluateMacMiniSlotGuard(context).availableSlots;
export function parseReadyAt(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && Number.isFinite(new Date(value).getTime()) ? value : NaN;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN;
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return NaN;
  return Date.parse(value);
}
function project(item) {
  const i = item ?? {};
  let state = QUEUE_STATE.HOLD;
  if (i.repo === REPOSITORY && i.repoId === REPOSITORY_ID && positive(i.number) && isFullSha(i.headSha) &&
      i.isFork !== true && i.draft !== true &&
      (i.headRepo === undefined || i.headRepo === REPOSITORY) &&
      (i.baseRepo === undefined || i.baseRepo === REPOSITORY)) {
    if (i.stale === true || i.state === 'STALE') state = QUEUE_STATE.STALE;
    else if (i.cancelled === true || i.wf15Stop === true || ['WF15_STOP', 'HOLD', 'CANCELLED'].includes(i.state)) state = QUEUE_STATE.HOLD;
    else if (i.state === 'DONE' && i.verifiedCompletion === true) state = QUEUE_STATE.DONE;
    else if (i.state === 'RUNNING' && i.operatorConfirmed === true) state = QUEUE_STATE.RUNNING;
    else if (['READY_SIGNAL', 'WAITING_DEPENDENCY', 'WAITING_PO'].includes(i.state)) {
      if (!Array.isArray(i.dependencies) || !i.dependencies.every(d => d?.verified === true && d?.state === 'DONE')) state = QUEUE_STATE.WAITING_DEPENDENCY;
      else if (i.poAuthorized !== true) state = QUEUE_STATE.WAITING_PO;
      else if (i.state === 'WAITING_PO') state = QUEUE_STATE.WAITING_PO;
      else if (i.state === 'WAITING_DEPENDENCY') state = QUEUE_STATE.WAITING_DEPENDENCY;
      else if (i.state === 'READY_SIGNAL' && positive(i.verifiedPmPriority) && Number.isFinite(parseReadyAt(i.readyAt))) state = QUEUE_STATE.READY_SIGNAL;
    }
  }
  // Never echo provider objects: arbitrary metadata may contain credentials or private paths.
  return { number: positive(i.number) ? i.number : null, headSha: isFullSha(i.headSha) ? i.headSha : null,
    state, verifiedPmPriority: positive(i.verifiedPmPriority) ? i.verifiedPmPriority : null,
    readyAt: Number.isFinite(parseReadyAt(i.readyAt)) ? parseReadyAt(i.readyAt) : null,
    nextRole: typeof i.nextRole === 'string' ? sanitizeQueueOutput(i.nextRole, 80) : null,
    nextAction: typeof i.nextAction === 'string' ? sanitizeQueueOutput(i.nextAction, 160) : null,
    summary: typeof i.summary === 'string' ? sanitizeQueueOutput(i.summary) : null,
    link: safeLink(i.link), reason: sanitizeQueueOutput(i.reason ?? state, 180) };
}
function safeLink(value) {
  return typeof value === 'string' && /^https:\/\/github\.com\/phongdq-work\/CICD\/(?:issues|pull)\/[1-9]\d*(?:#(?:issuecomment-\d+|discussion_r\d+))?$/.test(value) ? value : null;
}
export function rankReadyItems(items = []) {
  return (Array.isArray(items) ? items : []).map(project).filter(i => i.state === QUEUE_STATE.READY_SIGNAL)
    .sort((a, b) => a.verifiedPmPriority - b.verifiedPmPriority || a.readyAt - b.readyAt || a.number - b.number || a.headSha.localeCompare(b.headSha));
}
export function formatQueueStatus({ status = STATUS.HOLD, reason = '', nextActionable = null, headSha } = {}) {
  return { status: Object.values(QUEUE_STATE).includes(status) || Object.values(STATUS).includes(status) ? status : STATUS.HOLD,
    reason: sanitizeQueueOutput(reason, 180), nextRole: typeof nextActionable?.nextRole === 'string' ? sanitizeQueueOutput(nextActionable.nextRole, 80) : null,
    nextAction: typeof nextActionable?.nextAction === 'string' ? sanitizeQueueOutput(nextActionable.nextAction, 160) : null,
    link: safeLink(nextActionable?.link), evidence: { headSha: isFullSha(headSha) ? headSha : isFullSha(nextActionable?.headSha) ? nextActionable.headSha : null } };
}
export function deriveQueue(items = [], slotContext = {}) {
  const guard = evaluateMacMiniSlotGuard(slotContext);
  const projected = (Array.isArray(items) ? items : []).map(project);
  const ranked = rankReadyItems(items);
  const running = projected.some(i => i.state === QUEUE_STATE.RUNNING);
  const availableSlots = running ? 0 : guard.availableSlots;
  const nextActionable = availableSlots ? ranked[0] ?? null : null;
  const status = availableSlots === 0 ? STATUS.HOLD : nextActionable ? QUEUE_STATE.READY_SIGNAL : STATUS.HOLD;
  return { status, items: projected, ranked, availableSlots, nextActionable,
    dispatchable: nextActionable ? [nextActionable] : [],
    summary: formatQueueStatus({ status, reason: running ? 'Operator-confirmed running item' : availableSlots ? nextActionable ? 'Manual activation signal only' : 'No eligible ready item' : guard.reason, nextActionable, headSha: nextActionable?.headSha ?? projected.find(i => i.headSha)?.headSha }) };
}
