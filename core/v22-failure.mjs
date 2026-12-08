export class FailureError extends Error {
  constructor(message = 'Invalid outcome') {
    super(message);
    this.name = 'FailureError';
    this.code = 'INVALID_INPUT';
  }
}

export const FAILURE_CLASSES = Object.freeze([
  'SCOPE_VIOLATION', 'UNCERTAIN', 'RUNNING', 'CANCELLED', 'INTERRUPTED',
  'UPSTREAM_ERROR', 'HOST_FAILED', 'MODEL_MISMATCH', 'REJECTED_AUTHORIZATION',
  'REJECTED_OTHER', 'EMPTY_RESULT', 'COMPLETED_UNVERIFIED'
]);

const KEYS = [
  'host_status', 'summary', 'files_written', 'out_of_scope_paths', 'requested_model',
  'executed_model', 'upstream_status', 'receipt_recorded', 'retry_limit',
  'dispatch_count', 'max_dispatches', 'previous_execution_confirmed_not_started'
];
const STATUSES = ['completed', 'failed', 'cancelled', 'interrupted', 'running', 'unknown'];
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const safeInt = value => Number.isSafeInteger(value);

function validInput(value) {
  if (!plain(value) || Object.keys(value).length !== KEYS.length || Object.keys(value).some(k => !KEYS.includes(k))) return false;
  if (!KEYS.every(k => own(value, k))) return false;
  return STATUSES.includes(value.host_status) &&
    (value.summary === null || (typeof value.summary === 'string' && value.summary.length <= 4000)) &&
    (value.files_written === null || (safeInt(value.files_written) && value.files_written >= 0)) &&
    Array.isArray(value.out_of_scope_paths) && value.out_of_scope_paths.length <= 50 &&
    value.out_of_scope_paths.every(p => typeof p === 'string' && p.length >= 1 && p.length <= 200) &&
    typeof value.requested_model === 'string' && value.requested_model.length > 0 &&
    (value.executed_model === null || (typeof value.executed_model === 'string' && value.executed_model.length > 0)) &&
    (value.upstream_status === null || (safeInt(value.upstream_status) && value.upstream_status >= 100 && value.upstream_status <= 599)) &&
    typeof value.receipt_recorded === 'boolean' && (value.retry_limit === 0 || value.retry_limit === 1) &&
    safeInt(value.dispatch_count) && value.dispatch_count >= 1 &&
    safeInt(value.max_dispatches) && value.max_dispatches >= 1 && value.max_dispatches <= 3 &&
    typeof value.previous_execution_confirmed_not_started === 'boolean';
}

function errorObject(summary) {
  if (typeof summary !== 'string') return null;
  try {
    const parsed = JSON.parse(summary.trim());
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed);
    if (keys.length === 0 || keys.some(key => !['error', 'result', 'failed_check', 'missing', 'writes_performed'].includes(key)) ||
        !Object.prototype.hasOwnProperty.call(parsed, 'error') || typeof parsed.error !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function classifyOutcome(outcome) {
  if (!validInput(outcome)) throw new FailureError();

  const parsedError = errorObject(outcome.summary);
  let failureClass;
  if (outcome.out_of_scope_paths.length) failureClass = 'SCOPE_VIOLATION';
  else if (outcome.host_status === 'unknown') failureClass = 'UNCERTAIN';
  else if (outcome.host_status === 'running') failureClass = 'RUNNING';
  else if (outcome.host_status === 'cancelled') failureClass = 'CANCELLED';
  else if (outcome.host_status === 'interrupted') failureClass = 'INTERRUPTED';
  else if (outcome.host_status === 'failed' && outcome.upstream_status >= 400) failureClass = 'UPSTREAM_ERROR';
  else if (outcome.host_status === 'failed') failureClass = 'HOST_FAILED';
  else if (outcome.host_status === 'completed' && (outcome.executed_model === null || outcome.executed_model !== outcome.requested_model)) failureClass = 'MODEL_MISMATCH';
  else if (outcome.host_status === 'completed' && parsedError && /(?:authori[sz])/i.test(parsedError.error)) failureClass = 'REJECTED_AUTHORIZATION';
  else if (outcome.host_status === 'completed' && parsedError) failureClass = 'REJECTED_OTHER';
  else if (outcome.host_status === 'completed' && (outcome.summary === null || outcome.summary.trim() === '' || !outcome.receipt_recorded)) failureClass = 'EMPTY_RESULT';
  else failureClass = 'COMPLETED_UNVERIFIED';

  const failure = failureClass !== 'RUNNING' && failureClass !== 'UNCERTAIN' && failureClass !== 'COMPLETED_UNVERIFIED';
  const reasons = [];
  reasons.push(`HOST_${outcome.host_status.toUpperCase()}`);
  if (outcome.upstream_status !== null && outcome.upstream_status >= 400) reasons.push(`UPSTREAM_${outcome.upstream_status}`);
  if (outcome.files_written === null) reasons.push('FILES_NOT_OBSERVED');
  else if (outcome.files_written === 0) reasons.push('NO_FILES_WRITTEN');
  else reasons.push(`FILES_WRITTEN_${outcome.files_written}`);
  if (outcome.host_status === 'completed' && outcome.executed_model === null) reasons.push('MODEL_NOT_REPORTED');
  else if (outcome.host_status === 'completed' && outcome.executed_model !== outcome.requested_model) reasons.push('MODEL_DIFFERS');
  if (parsedError && outcome.host_status === 'completed') reasons.push('ERROR_OBJECT');
  if (outcome.out_of_scope_paths.length) reasons.push(`OUT_OF_SCOPE_${outcome.out_of_scope_paths.length}`);
  if (outcome.host_status === 'completed' && !outcome.receipt_recorded) reasons.push('NO_RECEIPT');

  let retryRequires = 'NEW_OWNER_DECISION';
  let retryReason = 'RETRY_LIMIT_ZERO';
  if (!failure) {
    retryRequires = 'NOT_APPLICABLE';
    retryReason = 'NOT_APPLICABLE';
  } else if (outcome.retry_limit === 1 && outcome.dispatch_count < outcome.max_dispatches &&
      outcome.previous_execution_confirmed_not_started && outcome.files_written === 0) {
    retryRequires = 'NONE_PRE_AUTHORIZED_SINGLE_RETRY';
    retryReason = 'SINGLE_RETRY_ALLOWED';
  } else if (outcome.retry_limit === 1) {
    if (outcome.dispatch_count >= outcome.max_dispatches) retryReason = 'DISPATCH_BUDGET_EXHAUSTED';
    else if (!outcome.previous_execution_confirmed_not_started) retryReason = 'EXECUTION_NOT_CONFIRMED_ABSENT';
    else if (outcome.files_written !== 0) retryReason = 'FILES_WRITTEN';
    else retryReason = 'SINGLE_RETRY_ALLOWED';
  }

  const plannerStatus = {
    SCOPE_VIOLATION: 'FAILED', UNCERTAIN: 'UNCERTAIN', RUNNING: 'RUNNING', CANCELLED: 'CANCELLED',
    INTERRUPTED: 'FAILED', UPSTREAM_ERROR: 'FAILED', HOST_FAILED: 'FAILED', MODEL_MISMATCH: 'FAILED',
    REJECTED_AUTHORIZATION: 'FAILED', REJECTED_OTHER: 'FAILED', EMPTY_RESULT: 'FAILED', COMPLETED_UNVERIFIED: null
  }[failureClass];
  const leadAction = {
    SCOPE_VIOLATION: 'STOP_AND_PRESERVE_EVIDENCE', UNCERTAIN: 'RECONCILE_READ_ONLY', RUNNING: 'WAIT_FOR_COMPLETION',
    CANCELLED: 'RECORD_CANCELLATION', INTERRUPTED: 'REVIEW_PARTIAL', UPSTREAM_ERROR: 'REVIEW_PARTIAL',
    HOST_FAILED: 'REVIEW_PARTIAL', MODEL_MISMATCH: 'REVIEW_PARTIAL',
    REJECTED_AUTHORIZATION: 'DIAGNOSE_RECORDS_NO_REDISPATCH', REJECTED_OTHER: 'DIAGNOSE_RECORDS_NO_REDISPATCH',
    EMPTY_RESULT: 'REVIEW_PARTIAL', COMPLETED_UNVERIFIED: 'VERIFY_INDEPENDENTLY'
  }[failureClass];
  const stop = failureClass === 'SCOPE_VIOLATION' ||
    (['REJECTED_AUTHORIZATION', 'REJECTED_OTHER', 'MODEL_MISMATCH'].includes(failureClass) && outcome.files_written > 0);
  return {
    class: failureClass,
    planner_status: plannerStatus,
    occupies_slot: failureClass === 'UNCERTAIN' || failureClass === 'RUNNING',
    stop_further_dispatch: stop,
    preserve_partial_files: failureClass === 'SCOPE_VIOLATION' || (outcome.files_written !== null && outcome.files_written > 0),
    retry: { auto_redispatch: false, requires: retryRequires, reason: retryReason },
    reasons,
    lead_action: leadAction
  };
}
