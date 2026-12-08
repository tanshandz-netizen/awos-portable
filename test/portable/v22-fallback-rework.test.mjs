// Lead-authored regression test (P3-T5): an implementation defect found by acceptance maps to REWORK_IMPLEMENTATION, every other rework class to REVIEW_PARTIAL_THEN_REWORK.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideFollowUp, DECISIONS } from '../../core/v22-fallback.mjs';
import { classifyOutcome } from '../../core/v22-failure.mjs';

const fcIn = o => ({ host_status: 'completed', summary: 'ok', files_written: 2, out_of_scope_paths: [], requested_model: 'm', executed_model: 'm', upstream_status: null, receipt_recorded: true, retry_limit: 0, dispatch_count: 1, max_dispatches: 1, previous_execution_confirmed_not_started: false, ...o });
const input = (fc, evidence = {}) => ({
  classification: classifyOutcome(fcIn(fc)),
  task: { model: 'gpt-6-luna', reasoning_effort: 'medium', escalation_chain: [], single_worker_possible: true },
  evidence: { acceptance_passed: null, defect_kind: 'NONE', records_diagnosed: false, ...evidence },
  gates: { cost_change_needed: false, permission_change_needed: false, stop_gate_involved: false },
});

test('an implementation defect is REWORK_IMPLEMENTATION and keeps the rework flow fields', () => {
  const r = decideFollowUp(input({}, { acceptance_passed: false, defect_kind: 'IMPLEMENTATION_DEFECT' }));
  assert.equal(r.decision, 'REWORK_IMPLEMENTATION');
  assert.deepEqual(r.rationale, ['ACCEPTANCE_FAILED', 'IMPLEMENTATION_DEFECT']);
  assert.deepEqual(r.next_steps, ['REVIEW_PARTIAL_FILES', 'LEAD_ROUTINE_FIX_WITH_DISCLOSURE', 'RECORD_NOT_DELEGATED_AND_WHY']);
  assert.equal(r.fallback_to_single_worker, true);
  assert.equal(r.auto_action, false);
});
test('host failures still use REVIEW_PARTIAL_THEN_REWORK', () => {
  assert.equal(decideFollowUp(input({ host_status: 'failed' })).decision, 'REVIEW_PARTIAL_THEN_REWORK');
  assert.equal(decideFollowUp(input({ host_status: 'failed', upstream_status: 500 })).decision, 'REVIEW_PARTIAL_THEN_REWORK');
  assert.equal(decideFollowUp(input({ host_status: 'interrupted' })).decision, 'REVIEW_PARTIAL_THEN_REWORK');
  assert.equal(decideFollowUp(input({ summary: '' })).decision, 'REVIEW_PARTIAL_THEN_REWORK');
});
test('every decision name in DECISIONS is reachable', () => {
  const reached = new Set();
  const cases = [
    input({ out_of_scope_paths: ['x'] }), input({ host_status: 'unknown' }), input({ host_status: 'running' }), input({ host_status: 'cancelled' }),
    input({ summary: '{"error":"authorization x"}', files_written: 0 }), input({ executed_model: 'other' }), input({ host_status: 'failed', upstream_status: 401 }),
    input({ host_status: 'failed' }), input({}), input({}, { acceptance_passed: true }), input({}, { acceptance_passed: false, defect_kind: 'TEST_DEFECT' }),
    input({}, { acceptance_passed: false, defect_kind: 'IMPLEMENTATION_DEFECT' }), input({}, { acceptance_passed: false, defect_kind: 'UNKNOWN' }),
  ];
  for (const c of cases) reached.add(decideFollowUp(c).decision);
  assert.deepEqual([...reached].sort(), [...DECISIONS].sort());
});
