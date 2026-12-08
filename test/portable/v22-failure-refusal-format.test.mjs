// Lead-authored (P3-T5): the structured refusal format of the task order template is recognized by the classifier.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOutcome } from '../../core/v22-failure.mjs';

const base = summary => ({ host_status: 'completed', summary, files_written: 0, out_of_scope_paths: [], requested_model: 'gpt-6-luna', executed_model: 'gpt-6-luna', upstream_status: null, receipt_recorded: true, retry_limit: 0, dispatch_count: 1, max_dispatches: 1, previous_execution_confirmed_not_started: false });
const full = { error: 'authorization record missing', result: 'STOPPED_UNVERIFIED', failed_check: 4, missing: 'state/communication/X/authorization.json', writes_performed: 0 };

test('the full template refusal is REJECTED_AUTHORIZATION', () => {
  const r = classifyOutcome(base(JSON.stringify(full)));
  assert.equal(r.class, 'REJECTED_AUTHORIZATION');
  assert.equal(r.planner_status, 'FAILED');
  assert.equal(r.retry.auto_redispatch, false);
});
test('the full template refusal without the word authorization is REJECTED_OTHER', () => {
  assert.equal(classifyOutcome(base(JSON.stringify({ ...full, error: 'thread row missing' }))).class, 'REJECTED_OTHER');
});
test('an unknown extra key is still not a refusal object', () => {
  assert.equal(classifyOutcome(base(JSON.stringify({ ...full, extra: 1 }))).class, 'COMPLETED_UNVERIFIED');
});
test('the old three-key refusal still works', () => {
  assert.equal(classifyOutcome(base(JSON.stringify({ error: 'authorization', failed_check: 4, missing: 'x' }))).class, 'REJECTED_AUTHORIZATION');
});
