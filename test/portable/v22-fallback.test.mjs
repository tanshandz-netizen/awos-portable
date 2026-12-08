import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decideFollowUp, DECISIONS, FallbackError } from '../../core/v22-fallback.mjs';
import { classifyOutcome } from '../../core/v22-failure.mjs';

const classes=['SCOPE_VIOLATION','UNCERTAIN','RUNNING','CANCELLED','INTERRUPTED','UPSTREAM_ERROR','HOST_FAILED','MODEL_MISMATCH','REJECTED_AUTHORIZATION','REJECTED_OTHER','EMPTY_RESULT','COMPLETED_UNVERIFIED'];
const base = (cl='HOST_FAILED', opts={}) => ({
  classification:{class:cl,planner_status:'FAILED',occupies_slot:false,stop_further_dispatch:false,preserve_partial_files:false,
    retry:{auto_redispatch:false,requires:'NEW_OWNER_DECISION',reason:'RETRY_LIMIT_ZERO'},reasons:[],lead_action:'REVIEW_PARTIAL',...opts.classification},
  task:{model:'m1',reasoning_effort:'low',escalation_chain:[],single_worker_possible:false,...opts.task},
  evidence:{acceptance_passed:null,defect_kind:'NONE',records_diagnosed:false,...opts.evidence},
  gates:{cost_change_needed:false,permission_change_needed:false,stop_gate_involved:false,...opts.gates}
});
const expected = (decision, overrides={}) => ({decision,retry_allowed:false,fallback_to_single_worker:false,escalate_model:{allowed:false,to:null},report_to_owner:false,owner_decisions:[],reconcile_first:false,keep_slot_occupied:false,stop_further_dispatch:false,preserve_partial_files:false,next_steps:[],rationale:[],advisory_only:true,auto_action:false,...overrides});
const inputFor = cl => base(cl, cl==='COMPLETED_UNVERIFIED'?{evidence:{acceptance_passed:null,defect_kind:'NONE'}}:{});

test('DECISIONS is frozen and in table order',()=>{
  assert.equal(Object.isFrozen(DECISIONS),true);
  assert.deepEqual(DECISIONS,['STOP_AND_PRESERVE','RECONCILE_FIRST','WAIT_FOR_COMPLETION','RECORD_CANCELLATION','DIAGNOSE_NO_REDISPATCH','STOP_NO_SILENT_FALLBACK','STOP_REAUTHENTICATION','REVIEW_PARTIAL_THEN_REWORK','VERIFY_INDEPENDENTLY','ACCEPTANCE_MAY_PROCEED','FIX_TEST_ONLY','REWORK_IMPLEMENTATION','REPORT_UNCERTAINTY']);
});

const exactCases=[
  ['SCOPE_VIOLATION', expected('STOP_AND_PRESERVE',{report_to_owner:true,owner_decisions:['REVIEW_EVIDENCE','NEW_AUTHORIZATION'],stop_further_dispatch:true,preserve_partial_files:true,next_steps:['PRESERVE_EVIDENCE','EVALUATE_CANCELLING_RUNNING_TASKS','NO_AUTOMATIC_DELETION_OR_RESTORE'],rationale:['SCOPE_VIOLATION']})],
  ['UNCERTAIN',expected('RECONCILE_FIRST',{reconcile_first:true,keep_slot_occupied:true,next_steps:['READ_LEDGER_STATUS','DECIDE_LEDGER_RECOVER_SEPARATELY','CHECK_TASK_STATUS_WITHOUT_THREAD_MESSAGES','DO_NOT_REDISPATCH'],rationale:['STATE_UNCERTAIN','SLOT_STAYS_OCCUPIED']})],
  ['RUNNING',expected('WAIT_FOR_COMPLETION',{keep_slot_occupied:true,next_steps:['WAIT_FOR_COMPLETION'],rationale:['STILL_RUNNING']})],
  ['CANCELLED',expected('RECORD_CANCELLATION',{report_to_owner:true,owner_decisions:['NEW_DECISION'],next_steps:['RECORD_CANCELLATION_CONFIRMED'],rationale:['CANCELLED']})],
  ['REJECTED_AUTHORIZATION',expected('DIAGNOSE_NO_REDISPATCH',{report_to_owner:true,owner_decisions:['NEW_AUTHORIZATION'],next_steps:['DIAGNOSE_AUTHORIZATION_RECORDS','KEEP_FAILED_RECORDS','DO_NOT_REDISPATCH'],rationale:['REJECTED_AUTHORIZATION','ESCALATION_DOES_NOT_FIX_RECORDS']})],
  ['REJECTED_OTHER',expected('DIAGNOSE_NO_REDISPATCH',{report_to_owner:true,owner_decisions:['NEW_DECISION'],next_steps:['DIAGNOSE_REFUSAL_REASON','KEEP_FAILED_RECORDS','DO_NOT_REDISPATCH'],rationale:['REJECTED_OTHER']})],
  ['MODEL_MISMATCH',expected('STOP_NO_SILENT_FALLBACK',{report_to_owner:true,owner_decisions:['NEW_DECISION'],next_steps:['REMEMBER_EXECUTED_MODEL_IS_HOST_REPORTED_ONLY','DO_NOT_SWITCH_MODEL_SILENTLY'],rationale:['MODEL_MISMATCH']})],
  ['UPSTREAM_ERROR',expected('STOP_REAUTHENTICATION',{report_to_owner:true,owner_decisions:['REAUTHENTICATION'],next_steps:['STOP_THE_PATH','ASK_OWNER_TO_REAUTHENTICATE','NO_AUTOMATIC_RETRY'],rationale:['AUTHENTICATION_FAILURE']})],
  ['HOST_FAILED',expected('REVIEW_PARTIAL_THEN_REWORK',{report_to_owner:true,owner_decisions:['NEW_DECISION'],next_steps:['REVIEW_PARTIAL_FILES','LEAD_ROUTINE_FIX_WITH_DISCLOSURE'],rationale:['HOST_FAILED']})],
  ['COMPLETED_UNVERIFIED',expected('VERIFY_INDEPENDENTLY',{next_steps:['RERUN_WORKER_TESTS','WRITE_HIDDEN_TESTS','RUN_FULL_REGRESSION','CHECK_WORKTREE_AND_ACTIVITY'],rationale:['HOST_COMPLETED_IS_NOT_ACHIEVEMENT']})],
  ['COMPLETED_UNVERIFIED',expected('ACCEPTANCE_MAY_PROCEED',{next_steps:['RECORD_RECEIPT','RECORD_VERDICT'],rationale:['HOST_COMPLETED_IS_NOT_ACHIEVEMENT','INDEPENDENT_CHECKS_PASSED']})],
  ['COMPLETED_UNVERIFIED',expected('FIX_TEST_ONLY',{next_steps:['APPLY_DEBUGGING_RULE','FIX_THE_TEST_ONLY','DISCLOSE_LEAD_CORRECTION_WITH_ORIGINAL_HASH'],rationale:['ACCEPTANCE_FAILED','TEST_DEFECT']})],
  ['COMPLETED_UNVERIFIED',expected('REPORT_UNCERTAINTY',{next_steps:['REPORT_EVIDENCE_AND_UNCERTAINTY','DO_NOT_KEEP_CHANGING_CODE'],rationale:['ACCEPTANCE_FAILED','ROOT_CAUSE_UNKNOWN']})]
];
function caseInput(cl, decision) {
  const input=inputFor(cl);
  if(decision==='STOP_AND_PRESERVE')input.classification.preserve_partial_files=true;
  if(decision==='STOP_REAUTHENTICATION')input.classification.reasons=['UPSTREAM_401'];
  if(decision==='ACCEPTANCE_MAY_PROCEED'){input.evidence.acceptance_passed=true;}
  if(decision==='FIX_TEST_ONLY'){input.evidence.acceptance_passed=false;input.evidence.defect_kind='TEST_DEFECT';}
  if(decision==='REPORT_UNCERTAINTY'){input.evidence.acceptance_passed=false;input.evidence.defect_kind='UNKNOWN';}
  return input;
}
const ownerOrder=['REVIEW_EVIDENCE','NEW_AUTHORIZATION','NEW_DECISION','REAUTHENTICATION','COST','PERMISSION','STOP_GATE'];
const gatePairs=[['cost_change_needed','COST','OWNER_GATE_COST'],['permission_change_needed','PERMISSION','OWNER_GATE_PERMISSION'],['stop_gate_involved','STOP_GATE','OWNER_GATE_STOP_GATE']];
for(const [cl,want] of exactCases) for(const gate of gatePairs) test(`exact gate override ${gate[0]} on ${want.decision}`,()=>{
  const input=caseInput(cl,want.decision);input.gates[gate[0]]=true;
  const expectedGated=structuredClone(want);
  expectedGated.report_to_owner=true;expectedGated.retry_allowed=false;expectedGated.fallback_to_single_worker=false;expectedGated.escalate_model={allowed:false,to:null};
  expectedGated.owner_decisions=ownerOrder.filter(x=>want.owner_decisions.includes(x)||x===gate[1]);
  expectedGated.rationale.push(gate[2]);
  assert.deepEqual(decideFollowUp(input),expectedGated);
});
for(const [cl,want] of exactCases) test(`exact combined gate override on ${want.decision}`,()=>{
  const input=caseInput(cl,want.decision);input.gates={cost_change_needed:true,permission_change_needed:true,stop_gate_involved:true};
  const expectedGated=structuredClone(want);
  expectedGated.report_to_owner=true;expectedGated.retry_allowed=false;expectedGated.fallback_to_single_worker=false;expectedGated.escalate_model={allowed:false,to:null};
  expectedGated.owner_decisions=ownerOrder.filter(x=>want.owner_decisions.includes(x)||['COST','PERMISSION','STOP_GATE'].includes(x));
  expectedGated.rationale.push('OWNER_GATE_COST','OWNER_GATE_PERMISSION','OWNER_GATE_STOP_GATE');
  assert.deepEqual(decideFollowUp(input),expectedGated);
});
for (const [cl,want] of exactCases) test(`exact output and key order: ${want.decision}`,()=>{
  let input=inputFor(cl);
  if(want.decision==='STOP_AND_PRESERVE')input=base(cl,{classification:{preserve_partial_files:true}});
  if(want.decision==='STOP_REAUTHENTICATION')input=base(cl,{classification:{reasons:['UPSTREAM_401']}});
  if(want.decision==='ACCEPTANCE_MAY_PROCEED')input=base(cl,{evidence:{acceptance_passed:true,defect_kind:'NONE'}});
  if(want.decision==='FIX_TEST_ONLY')input=base(cl,{evidence:{acceptance_passed:false,defect_kind:'TEST_DEFECT'}});
  if(want.decision==='REPORT_UNCERTAINTY')input=base(cl,{evidence:{acceptance_passed:false,defect_kind:'UNKNOWN'}});
  assert.deepEqual(decideFollowUp(input),want);
  assert.deepEqual(Object.keys(decideFollowUp(input)),['decision','retry_allowed','fallback_to_single_worker','escalate_model','report_to_owner','owner_decisions','reconcile_first','keep_slot_occupied','stop_further_dispatch','preserve_partial_files','next_steps','rationale','advisory_only','auto_action']);
  assert.equal(decideFollowUp(input).advisory_only,true);assert.equal(decideFollowUp(input).auto_action,false);
});

test('real P3 cases map to the specified follow-up decisions',()=>{
  const p3t4b=base('REJECTED_AUTHORIZATION',{classification:{retry:{auto_redispatch:false,requires:'NEW_OWNER_DECISION',reason:'RETRY_LIMIT_ZERO'}}});
  assert.equal(decideFollowUp(p3t4b).decision,'DIAGNOSE_NO_REDISPATCH');
  assert.equal(decideFollowUp(p3t4b).report_to_owner,true);assert.equal(decideFollowUp(p3t4b).retry_allowed,false);
  assert.equal(decideFollowUp(base('COMPLETED_UNVERIFIED',{evidence:{acceptance_passed:false,defect_kind:'TEST_DEFECT'}})).decision,'FIX_TEST_ONLY');
  const ev2=base('COMPLETED_UNVERIFIED',{evidence:{acceptance_passed:false,defect_kind:'IMPLEMENTATION_DEFECT'},task:{single_worker_possible:true}});
  assert.equal(decideFollowUp(ev2).decision,'REWORK_IMPLEMENTATION');assert.equal(decideFollowUp(ev2).fallback_to_single_worker,true);
  const p3t1=base('UPSTREAM_ERROR',{classification:{preserve_partial_files:true,reasons:['UPSTREAM_400']}});
  assert.equal(decideFollowUp(p3t1).decision,'REVIEW_PARTIAL_THEN_REWORK');assert.equal(decideFollowUp(p3t1).preserve_partial_files,true);
  assert.equal(decideFollowUp(base('UPSTREAM_ERROR',{classification:{reasons:['UPSTREAM_401']}})).decision,'STOP_REAUTHENTICATION');
  const uncertain=base('UNCERTAIN',{classification:{occupies_slot:true}});assert.equal(decideFollowUp(uncertain).decision,'RECONCILE_FIRST');assert.equal(decideFollowUp(uncertain).keep_slot_occupied,true);
  assert.equal(decideFollowUp(base('COMPLETED_UNVERIFIED')).decision,'VERIFY_INDEPENDENTLY');
  assert.equal(decideFollowUp(base('SCOPE_VIOLATION')).decision,'STOP_AND_PRESERVE');
});

test('rework retry and model escalation branches',()=>{
  const retry={auto_redispatch:false,requires:'NONE_PRE_AUTHORIZED_SINGLE_RETRY',reason:'SINGLE_RETRY_ALLOWED'};
  const mk=opts=>decideFollowUp(base('HOST_FAILED',{classification:{retry},...opts}));
  let o=mk({task:{single_worker_possible:true,model:'m1',reasoning_effort:'low',escalation_chain:[{model:'m1',reasoning_effort:'low'},{model:'m2',reasoning_effort:'high'}]}});
  assert.equal(o.retry_allowed,true);assert.equal(o.fallback_to_single_worker,true);assert.deepEqual(o.escalate_model,{allowed:true,to:{model:'m2',reasoning_effort:'high'}});assert.equal(o.report_to_owner,false);
  o=mk({task:{escalation_chain:[]}});assert.ok(o.rationale.includes('NO_ESCALATION_CHAIN'));
  o=mk({task:{model:'absent',escalation_chain:[{model:'m2',reasoning_effort:'high'}]}});assert.ok(o.rationale.includes('ESCALATION_CHAIN_DOES_NOT_CONTAIN_MODEL'));
  o=mk({task:{escalation_chain:[{model:'m1',reasoning_effort:'low'}]}});assert.ok(o.rationale.includes('ALREADY_AT_TOP_OF_CHAIN'));
  o=decideFollowUp(base('HOST_FAILED',{classification:{retry},task:{single_worker_possible:false}}));assert.equal(o.fallback_to_single_worker,false);assert.equal(o.report_to_owner,false);
  o=decideFollowUp(base('HOST_FAILED',{task:{single_worker_possible:false}}));assert.equal(o.report_to_owner,true);assert.deepEqual(o.owner_decisions,['NEW_DECISION']);
});

test('all gates override all decision families and preserve Owner decision order',()=>{
  const cases=exactCases.map(([cl,w])=>{
    const input=inputFor(cl);
    if(w.decision==='STOP_REAUTHENTICATION')input.classification.reasons=['UPSTREAM_403'];
    if(w.decision==='ACCEPTANCE_MAY_PROCEED'){input.evidence.acceptance_passed=true;}
    if(w.decision==='FIX_TEST_ONLY'){input.evidence.acceptance_passed=false;input.evidence.defect_kind='TEST_DEFECT';}
    if(w.decision==='REPORT_UNCERTAINTY'){input.evidence.acceptance_passed=false;input.evidence.defect_kind='UNKNOWN';}
    return input;
  });
  for(const input of cases) for(const gate of ['cost_change_needed','permission_change_needed','stop_gate_involved']) {
    const withGate=structuredClone(input);withGate.gates[gate]=true;const out=decideFollowUp(withGate);
    assert.equal(out.report_to_owner,true);assert.equal(out.retry_allowed,false);assert.equal(out.fallback_to_single_worker,false);assert.deepEqual(out.escalate_model,{allowed:false,to:null});
    assert.ok(out.owner_decisions.includes(({cost_change_needed:'COST',permission_change_needed:'PERMISSION',stop_gate_involved:'STOP_GATE'})[gate]));
  }
  const all=base('HOST_FAILED',{gates:{cost_change_needed:true,permission_change_needed:true,stop_gate_involved:true}});
  const out=decideFollowUp(all);assert.deepEqual(out.owner_decisions,['NEW_DECISION','COST','PERMISSION','STOP_GATE']);
  assert.deepEqual(out.rationale,['HOST_FAILED','OWNER_GATE_COST','OWNER_GATE_PERMISSION','OWNER_GATE_STOP_GATE']);
});

test('authorization diagnosis includes diagnosed records suffix',()=>{
  const out=decideFollowUp(base('REJECTED_AUTHORIZATION',{evidence:{records_diagnosed:true}}));
  assert.equal(out.next_steps.at(-1),'IMPROVE_RECORDS_THEN_ASK_OWNER');assert.equal(out.rationale.at(-1),'RECORDS_DIAGNOSED');
});

test('strict schema, enum, bounds, consistency and retry safety reject invalid inputs',()=>{
  const bad=[];
  let x=base();delete x.task;bad.push(x);
  x=base();x.extra=1;bad.push(x);
  x=base();x.classification.extra=true;bad.push(x);
  x=base();x.classification.class='ALIEN';bad.push(x);
  x=base();x.task.model=3;bad.push(x);
  x=base();x.task.escalation_chain=[{model:'x',reasoning_effort:'low',other:1}];bad.push(x);
  x=base();x.evidence.records_diagnosed='false';bad.push(x);
  x=base();x.gates.cost_change_needed=0;bad.push(x);
  x=base();x.classification.reasons=Array(21).fill('x');bad.push(x);
  x=base();x.classification.retry.auto_redispatch=true;bad.push(x);
  x=base();x.classification.retry.requires='MAYBE';bad.push(x);
  x=base('COMPLETED_UNVERIFIED',{evidence:{acceptance_passed:true,defect_kind:'UNKNOWN'}});bad.push(x);
  x=base('COMPLETED_UNVERIFIED',{evidence:{acceptance_passed:false,defect_kind:'NONE'}});bad.push(x);
  x=base('HOST_FAILED',{evidence:{acceptance_passed:false,defect_kind:'TEST_DEFECT'}});bad.push(x);
  for(const item of bad) assert.throws(()=>decideFollowUp(item),err=>err instanceof FallbackError&&err.code==='INVALID_INPUT');
  assert.throws(()=>decideFollowUp(null),FallbackError);
});

test('deep-frozen inputs are not mutated; output is deterministic',()=>{
  const input=base('HOST_FAILED',{classification:{reasons:['UPSTREAM_500']}});
  const freeze=o=>{Object.freeze(o);for(const v of Object.values(o))if(v&&typeof v==='object'&&!Object.isFrozen(v))freeze(v);return o;};
  freeze(input);const before=JSON.stringify(input);const a=decideFollowUp(input);const b=decideFollowUp(input);
  assert.deepEqual(a,b);assert.equal(JSON.stringify(input),before);
});

test('module source has no forbidden imports or ambient capabilities',async()=>{
  const source=await readFile(new URL('../../core/v22-fallback.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/^\s*import\s/m);
  for(const token of ['fs','http','child_process','process.env','Date.now','new Date','Math.random','fetch('])assert.equal(source.includes(token),false,`forbidden token ${token}`);
});

test('all twelve input classes are accepted and outputs never auto-act',()=>{
  for(const cl of classes){const out=decideFollowUp(inputFor(cl));assert.equal(out.advisory_only,true);assert.equal(out.auto_action,false);assert.equal(DECISIONS.includes(out.decision),true);}
});
