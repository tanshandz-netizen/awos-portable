import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classifyOutcome, FailureError, FAILURE_CLASSES } from '../../core/v22-failure.mjs';

const base = (overrides = {}) => ({
  host_status: 'completed', summary: 'Worker returned a result', files_written: 0,
  out_of_scope_paths: [], requested_model: 'gpt-6-luna', executed_model: 'gpt-6-luna',
  upstream_status: null, receipt_recorded: true, retry_limit: 0, dispatch_count: 1,
  max_dispatches: 1, previous_execution_confirmed_not_started: false, ...overrides
});
const expected = (cls, planner, slot, stop, preserve, requires, retryReason, action, reasons) => ({
  class: cls, planner_status: planner, occupies_slot: slot, stop_further_dispatch: stop,
  preserve_partial_files: preserve,
  retry: { auto_redispatch: false, requires, reason: retryReason }, reasons, lead_action: action
});
const check = (input, output) => assert.deepEqual(classifyOutcome(input), output);

test('FAILURE_CLASSES has the specified frozen order', () => {
  assert.deepEqual(FAILURE_CLASSES, ['SCOPE_VIOLATION','UNCERTAIN','RUNNING','CANCELLED','INTERRUPTED','UPSTREAM_ERROR','HOST_FAILED','MODEL_MISMATCH','REJECTED_AUTHORIZATION','REJECTED_OTHER','EMPTY_RESULT','COMPLETED_UNVERIFIED']);
  assert.equal(Object.isFrozen(FAILURE_CLASSES), true);
});

test('P3-T4-B authorization rejection matches the exact real case', () => check(base({ summary: '{"error":"Owner authorization for this specific task could not be independently verified; stopped before writing."}' }), expected('REJECTED_AUTHORIZATION','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','DIAGNOSE_RECORDS_NO_REDISPATCH',['HOST_COMPLETED','NO_FILES_WRITTEN','ERROR_OBJECT'])));
test('missing thread-list row rejection is REJECTED_OTHER', () => check(base({ summary: '{"error":"Missing thread-list row"}' }), expected('REJECTED_OTHER','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','DIAGNOSE_RECORDS_NO_REDISPATCH',['HOST_COMPLETED','NO_FILES_WRITTEN','ERROR_OBJECT'])));
test('P3-T1 style upstream failure preserves partial files', () => check(base({ host_status:'failed', summary:'upstream failure', files_written:4, upstream_status:400 }), expected('UPSTREAM_ERROR','FAILED',false,false,true,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','REVIEW_PARTIAL',['HOST_FAILED','UPSTREAM_400','FILES_WRITTEN_4'])));
test('cancelled result is recorded', () => check(base({ host_status:'cancelled' }), expected('CANCELLED','CANCELLED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','RECORD_CANCELLATION',['HOST_CANCELLED','NO_FILES_WRITTEN'])));
test('unknown result occupies a slot', () => check(base({ host_status:'unknown' }), expected('UNCERTAIN','UNCERTAIN',true,false,false,'NOT_APPLICABLE','NOT_APPLICABLE','RECONCILE_READ_ONLY',['HOST_UNKNOWN','NO_FILES_WRITTEN'])));
test('normal completion remains unverified', () => check(base(), expected('COMPLETED_UNVERIFIED',null,false,false,false,'NOT_APPLICABLE','NOT_APPLICABLE','VERIFY_INDEPENDENTLY',['HOST_COMPLETED','NO_FILES_WRITTEN'])));

const classCases = [
  ['SCOPE_VIOLATION', base({out_of_scope_paths:['x']}), expected('SCOPE_VIOLATION','FAILED',false,true,true,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','STOP_AND_PRESERVE_EVIDENCE',['HOST_COMPLETED','NO_FILES_WRITTEN','OUT_OF_SCOPE_1'])],
  ['RUNNING', base({host_status:'running'}), expected('RUNNING','RUNNING',true,false,false,'NOT_APPLICABLE','NOT_APPLICABLE','WAIT_FOR_COMPLETION',['HOST_RUNNING','NO_FILES_WRITTEN'])],
  ['INTERRUPTED', base({host_status:'interrupted'}), expected('INTERRUPTED','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','REVIEW_PARTIAL',['HOST_INTERRUPTED','NO_FILES_WRITTEN'])],
  ['HOST_FAILED', base({host_status:'failed'}), expected('HOST_FAILED','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','REVIEW_PARTIAL',['HOST_FAILED','NO_FILES_WRITTEN'])],
  ['MODEL_MISMATCH', base({executed_model:'other'}), expected('MODEL_MISMATCH','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','REVIEW_PARTIAL',['HOST_COMPLETED','NO_FILES_WRITTEN','MODEL_DIFFERS'])],
  ['EMPTY_RESULT', base({summary:'  '}), expected('EMPTY_RESULT','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','REVIEW_PARTIAL',['HOST_COMPLETED','NO_FILES_WRITTEN'])]
];
for (const [name, input, output] of classCases) test(`${name} has exact complete result`, () => check(input, output));

test('scope violation takes precedence over all other conditions', () => check(base({host_status:'unknown', out_of_scope_paths:['bad'], files_written:2}), expected('SCOPE_VIOLATION','FAILED',false,true,true,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','STOP_AND_PRESERVE_EVIDENCE',['HOST_UNKNOWN','FILES_WRITTEN_2','OUT_OF_SCOPE_1'])));
test('uncertain takes precedence over failed status', () => check(base({host_status:'unknown', upstream_status:500}), expected('UNCERTAIN','UNCERTAIN',true,false,false,'NOT_APPLICABLE','NOT_APPLICABLE','RECONCILE_READ_ONLY',['HOST_UNKNOWN','UPSTREAM_500','NO_FILES_WRITTEN'])));
test('model mismatch takes precedence over an error object', () => check(base({executed_model:null, summary:'{"error":"denied"}'}), expected('MODEL_MISMATCH','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','REVIEW_PARTIAL',['HOST_COMPLETED','NO_FILES_WRITTEN','MODEL_NOT_REPORTED','ERROR_OBJECT'])));
test('rejection takes precedence over an empty receipt', () => check(base({summary:'{"error":"denied"}', receipt_recorded:false}), expected('REJECTED_OTHER','FAILED',false,false,false,'NEW_OWNER_DECISION','RETRY_LIMIT_ZERO','DIAGNOSE_RECORDS_NO_REDISPATCH',['HOST_COMPLETED','NO_FILES_WRITTEN','ERROR_OBJECT','NO_RECEIPT'])));

for (const [name, summary, cls] of [
  ['extra key','{"error":"denied","extra":1}','COMPLETED_UNVERIFIED'],
  ['non-string error','{"error":7}','COMPLETED_UNVERIFIED'],
  ['array','[]','COMPLETED_UNVERIFIED'], ['non-JSON text','not json','COMPLETED_UNVERIFIED']
]) test(`error object rule: ${name}`, () => {
  const out = classifyOutcome(base({summary})); assert.equal(out.class, cls); assert.equal(out.retry.auto_redispatch, false);
});
test('null summary is empty result, not an error object', () => { const out=classifyOutcome(base({summary:null})); assert.equal(out.class,'EMPTY_RESULT'); assert.equal(out.retry.auto_redispatch,false); });
test('authorization matching is case insensitive', () => { const out=classifyOutcome(base({summary:'{"error":"AUTHoRiZation unavailable"}'})); assert.equal(out.class,'REJECTED_AUTHORIZATION'); assert.equal(out.retry.auto_redispatch,false); });

const retryInput = (overrides={}) => base({host_status:'failed', summary:'failed', retry_limit:1, dispatch_count:1, max_dispatches:2, previous_execution_confirmed_not_started:true, ...overrides});
test('retry limit zero requires a new Owner decision', () => {const x=classifyOutcome(base({host_status:'failed'})); assert.equal(x.retry.requires,'NEW_OWNER_DECISION');assert.equal(x.retry.reason,'RETRY_LIMIT_ZERO');assert.equal(x.retry.auto_redispatch,false);});
test('retry dispatch budget exhausted', () => {const x=classifyOutcome(retryInput({dispatch_count:2}));assert.equal(x.retry.reason,'DISPATCH_BUDGET_EXHAUSTED');assert.equal(x.retry.requires,'NEW_OWNER_DECISION');assert.equal(x.retry.auto_redispatch,false);});
test('retry requires proof execution did not start', () => {const x=classifyOutcome(retryInput({previous_execution_confirmed_not_started:false}));assert.equal(x.retry.reason,'EXECUTION_NOT_CONFIRMED_ABSENT');assert.equal(x.retry.auto_redispatch,false);});
test('retry is not allowed with partial files', () => {const x=classifyOutcome(retryInput({files_written:1}));assert.equal(x.retry.reason,'FILES_WRITTEN');assert.equal(x.retry.auto_redispatch,false);});
test('eligible single retry remains a Lead decision', () => {const x=classifyOutcome(retryInput());assert.equal(x.retry.requires,'NONE_PRE_AUTHORIZED_SINGLE_RETRY');assert.equal(x.retry.reason,'SINGLE_RETRY_ALLOWED');assert.equal(x.retry.auto_redispatch,false);});
for (const host_status of ['running','unknown']) test(`retry not applicable for ${host_status}`, () => {const x=classifyOutcome(base({host_status}));assert.equal(x.retry.requires,'NOT_APPLICABLE');assert.equal(x.retry.auto_redispatch,false);});
test('retry not applicable for a verified-shape completion', () => {const x=classifyOutcome(base());assert.equal(x.retry.requires,'NOT_APPLICABLE');assert.equal(x.retry.auto_redispatch,false);});

test('reasons follow detection order and include all applicable codes', () => {
  const x=classifyOutcome(base({executed_model:null,upstream_status:401,files_written:3,out_of_scope_paths:['a','b'],receipt_recorded:false}));
  assert.deepEqual(x.reasons,['HOST_COMPLETED','UPSTREAM_401','FILES_WRITTEN_3','MODEL_NOT_REPORTED','OUT_OF_SCOPE_2','NO_RECEIPT']); assert.equal(x.retry.auto_redispatch,false);
});
test('zero, unobserved files, model difference, and missing receipt reasons', () => {
  const zero=classifyOutcome(base()); const unknown=classifyOutcome(base({files_written:null}));
  const diff=classifyOutcome(base({executed_model:'x'})); const noReceipt=classifyOutcome(base({receipt_recorded:false}));
  assert.ok(zero.reasons.includes('NO_FILES_WRITTEN')); assert.ok(unknown.reasons.includes('FILES_NOT_OBSERVED'));
  assert.ok(diff.reasons.includes('MODEL_DIFFERS')); assert.ok(noReceipt.reasons.includes('NO_RECEIPT'));
  for(const x of [zero,unknown,diff,noReceipt]) assert.equal(x.retry.auto_redispatch,false);
});
test('anomaly with files written stops further dispatch on rejected result', () => {const x=classifyOutcome(base({summary:'{"error":"denied"}',files_written:2}));assert.equal(x.stop_further_dispatch,true);assert.equal(x.preserve_partial_files,true);assert.equal(x.retry.auto_redispatch,false);});
test('anomaly with files written stops dispatch on model mismatch', () => {const x=classifyOutcome(base({executed_model:'other',files_written:2}));assert.equal(x.stop_further_dispatch,true);assert.equal(x.retry.auto_redispatch,false);});

const invalid = [
  ['host_status', 1], ['summary', 1], ['files_written', -1], ['out_of_scope_paths', 'x'],
  ['requested_model', ''], ['executed_model', 1], ['upstream_status', 99], ['receipt_recorded', 1],
  ['retry_limit', 2], ['dispatch_count', 0], ['max_dispatches', 4], ['previous_execution_confirmed_not_started', 0]
];
for (const [key, value] of invalid) test(`rejects invalid ${key}`, () => {
  const input=base({[key]:value}); assert.throws(()=>classifyOutcome(input), e=>e instanceof FailureError && e.code==='INVALID_INPUT');
});
for (const key of Object.keys(base())) test(`rejects missing ${key}`, () => {const input=base();delete input[key];assert.throws(()=>classifyOutcome(input),e=>e instanceof FailureError&&e.code==='INVALID_INPUT');});
test('rejects unknown keys', () => {assert.throws(()=>classifyOutcome({...base(),extra:true}),e=>e instanceof FailureError&&e.code==='INVALID_INPUT');});
test('rejects an invalid path entry', () => {assert.throws(()=>classifyOutcome(base({out_of_scope_paths:['']})),e=>e.code==='INVALID_INPUT');});
test('rejects summary longer than 4000 characters', () => {assert.throws(()=>classifyOutcome(base({summary:'x'.repeat(4001)})),e=>e.code==='INVALID_INPUT');});
test('rejects more than 50 out-of-scope paths', () => {assert.throws(()=>classifyOutcome(base({out_of_scope_paths:Array(51).fill('x')})),e=>e.code==='INVALID_INPUT');});
test('rejects non-safe integer counters', () => {assert.throws(()=>classifyOutcome(base({files_written:Number.MAX_SAFE_INTEGER+1})),e=>e.code==='INVALID_INPUT');});
test('rejects invalid input top-level arrays', () => {assert.throws(()=>classifyOutcome([]),e=>e.code==='INVALID_INPUT');});

test('does not mutate input and accepts a deeply frozen input', () => {
  const input=base({out_of_scope_paths:Object.freeze(['bad'])}); Object.freeze(input);
  const before=JSON.stringify(input); const result=classifyOutcome(input);
  assert.equal(JSON.stringify(input),before); assert.equal(result.class,'SCOPE_VIOLATION'); assert.equal(result.retry.auto_redispatch,false);
});
test('classification is deterministic', () => {const input=base({summary:'{"error":"denied"}'});assert.deepEqual(classifyOutcome(input),classifyOutcome(input));assert.equal(classifyOutcome(input).retry.auto_redispatch,false);});
test('result keys and nested retry keys have the specified order', () => {
  const result=classifyOutcome(base()); assert.deepEqual(Object.keys(result),['class','planner_status','occupies_slot','stop_further_dispatch','preserve_partial_files','retry','reasons','lead_action']);
  assert.deepEqual(Object.keys(result.retry),['auto_redispatch','requires','reason']); assert.equal(result.retry.auto_redispatch,false);
});
test('module source has no imports or forbidden ambient capabilities', async () => {
  const source=await readFile(new URL('../../core/v22-failure.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/\bimport\s/);
  for(const text of ['fs','http','child_process','process.env','Date.now','new Date','Math.random','fetch(']) assert.equal(source.includes(text),false,`source contains ${text}`);
  assert.equal(classifyOutcome(base()).retry.auto_redispatch,false);
});
