export class FallbackError extends Error {
  constructor(message = 'Invalid follow-up input') {
    super(message);
    this.name = 'FallbackError';
    this.code = 'INVALID_INPUT';
  }
}

export const DECISIONS = Object.freeze([
  'STOP_AND_PRESERVE', 'RECONCILE_FIRST', 'WAIT_FOR_COMPLETION', 'RECORD_CANCELLATION',
  'DIAGNOSE_NO_REDISPATCH', 'STOP_NO_SILENT_FALLBACK', 'STOP_REAUTHENTICATION',
  'REVIEW_PARTIAL_THEN_REWORK', 'VERIFY_INDEPENDENTLY', 'ACCEPTANCE_MAY_PROCEED',
  'FIX_TEST_ONLY', 'REWORK_IMPLEMENTATION', 'REPORT_UNCERTAINTY'
]);

const classes = ['SCOPE_VIOLATION','UNCERTAIN','RUNNING','CANCELLED','INTERRUPTED','UPSTREAM_ERROR','HOST_FAILED','MODEL_MISMATCH','REJECTED_AUTHORIZATION','REJECTED_OTHER','EMPTY_RESULT','COMPLETED_UNVERIFIED'];
const requires = ['NOT_APPLICABLE','NONE_PRE_AUTHORIZED_SINGLE_RETRY','NEW_OWNER_DECISION'];
const defectKinds = ['NONE','IMPLEMENTATION_DEFECT','TEST_DEFECT','UNKNOWN'];
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const exact = (o, keys) => plain(o) && Object.keys(o).length === keys.length && keys.every(k => own(o, k));
const str = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;
function invalid() { throw new FallbackError(); }

function validate(input) {
  if (!exact(input, ['classification','task','evidence','gates'])) invalid();
  const c = input.classification, t = input.task, e = input.evidence, g = input.gates;
  if (!exact(c, ['class','planner_status','occupies_slot','stop_further_dispatch','preserve_partial_files','retry','reasons','lead_action']) ||
      !classes.includes(c.class) || !(c.planner_status === null || typeof c.planner_status === 'string') ||
      typeof c.occupies_slot !== 'boolean' || typeof c.stop_further_dispatch !== 'boolean' || typeof c.preserve_partial_files !== 'boolean' ||
      !exact(c.retry, ['auto_redispatch','requires','reason']) || c.retry.auto_redispatch !== false || !requires.includes(c.retry.requires) || !str(c.retry.reason,1,80) ||
      !Array.isArray(c.reasons) || c.reasons.length > 20 || !c.reasons.every(x => str(x,1,40)) || !str(c.lead_action,1,60)) invalid();
  if (!exact(t, ['model','reasoning_effort','escalation_chain','single_worker_possible']) || !str(t.model,1,80) || !str(t.reasoning_effort,1,20) ||
      !Array.isArray(t.escalation_chain) || t.escalation_chain.length > 5 || !t.escalation_chain.every(x => exact(x,['model','reasoning_effort']) && str(x.model,1,80) && str(x.reasoning_effort,1,20)) || typeof t.single_worker_possible !== 'boolean') invalid();
  if (!exact(e, ['acceptance_passed','defect_kind','records_diagnosed']) || !(e.acceptance_passed === true || e.acceptance_passed === false || e.acceptance_passed === null) || !defectKinds.includes(e.defect_kind) || typeof e.records_diagnosed !== 'boolean') invalid();
  if (!exact(g, ['cost_change_needed','permission_change_needed','stop_gate_involved']) || !['cost_change_needed','permission_change_needed','stop_gate_involved'].every(k => typeof g[k] === 'boolean')) invalid();
  if (c.class === 'COMPLETED_UNVERIFIED') {
    if (e.acceptance_passed === true && e.defect_kind !== 'NONE') invalid();
    if (e.acceptance_passed === false && e.defect_kind === 'NONE') invalid();
  } else if (e.acceptance_passed !== null || !['NONE','UNKNOWN'].includes(e.defect_kind)) invalid();
}

const base = (decision, overrides = {}) => ({
  decision, retry_allowed:false, fallback_to_single_worker:false, escalate_model:{allowed:false,to:null},
  report_to_owner:false, owner_decisions:[], reconcile_first:false, keep_slot_occupied:false,
  stop_further_dispatch:false, preserve_partial_files:false, next_steps:[], rationale:[], advisory_only:true, auto_action:false, ...overrides
});

function rework(input, rationale, decision = 'REVIEW_PARTIAL_THEN_REWORK') {
  const {classification:c, task:t} = input;
  const retry = c.retry.requires === 'NONE_PRE_AUTHORIZED_SINGLE_RETRY';
  const out = base(decision, {
    retry_allowed:retry, fallback_to_single_worker:t.single_worker_possible,
    report_to_owner:!retry && !t.single_worker_possible,
    owner_decisions:!retry && !t.single_worker_possible ? ['NEW_DECISION'] : [],
    preserve_partial_files:c.preserve_partial_files,
    next_steps:['REVIEW_PARTIAL_FILES','LEAD_ROUTINE_FIX_WITH_DISCLOSURE'], rationale:[...rationale]
  });
  if (retry) out.next_steps.push('RETRY_ONCE_AS_PRE_AUTHORIZED');
  if (t.single_worker_possible) out.next_steps.push('RECORD_NOT_DELEGATED_AND_WHY');
  if (retry) {
    const idx = t.escalation_chain.findIndex(x => x.model === t.model && x.reasoning_effort === t.reasoning_effort);
    if (!t.escalation_chain.length) out.rationale.push('NO_ESCALATION_CHAIN');
    else if (idx < 0) out.rationale.push('ESCALATION_CHAIN_DOES_NOT_CONTAIN_MODEL');
    else if (idx === t.escalation_chain.length - 1) out.rationale.push('ALREADY_AT_TOP_OF_CHAIN');
    else { out.escalate_model = {allowed:true,to:t.escalation_chain[idx+1]}; }
  }
  return out;
}

export function decideFollowUp(input) {
  validate(input);
  const {classification:c,evidence:e,gates:g} = input;
  let out;
  switch (c.class) {
    case 'SCOPE_VIOLATION': out = base('STOP_AND_PRESERVE',{report_to_owner:true,owner_decisions:['REVIEW_EVIDENCE','NEW_AUTHORIZATION'],stop_further_dispatch:true,preserve_partial_files:true,next_steps:['PRESERVE_EVIDENCE','EVALUATE_CANCELLING_RUNNING_TASKS','NO_AUTOMATIC_DELETION_OR_RESTORE'],rationale:['SCOPE_VIOLATION']}); break;
    case 'UNCERTAIN': out = base('RECONCILE_FIRST',{reconcile_first:true,keep_slot_occupied:true,preserve_partial_files:c.preserve_partial_files,next_steps:['READ_LEDGER_STATUS','DECIDE_LEDGER_RECOVER_SEPARATELY','CHECK_TASK_STATUS_WITHOUT_THREAD_MESSAGES','DO_NOT_REDISPATCH'],rationale:['STATE_UNCERTAIN','SLOT_STAYS_OCCUPIED']}); break;
    case 'RUNNING': out = base('WAIT_FOR_COMPLETION',{keep_slot_occupied:true,next_steps:['WAIT_FOR_COMPLETION'],rationale:['STILL_RUNNING']}); break;
    case 'CANCELLED': { const retry=c.retry.requires==='NONE_PRE_AUTHORIZED_SINGLE_RETRY'; out=base('RECORD_CANCELLATION',{retry_allowed:retry,report_to_owner:!retry,owner_decisions:retry?[]:['NEW_DECISION'],preserve_partial_files:c.preserve_partial_files,next_steps:['RECORD_CANCELLATION_CONFIRMED'],rationale:['CANCELLED']}); break; }
    case 'REJECTED_AUTHORIZATION': out=base('DIAGNOSE_NO_REDISPATCH',{report_to_owner:true,owner_decisions:['NEW_AUTHORIZATION'],preserve_partial_files:c.preserve_partial_files,next_steps:['DIAGNOSE_AUTHORIZATION_RECORDS','KEEP_FAILED_RECORDS','DO_NOT_REDISPATCH',...(e.records_diagnosed?['IMPROVE_RECORDS_THEN_ASK_OWNER']:[])],rationale:['REJECTED_AUTHORIZATION','ESCALATION_DOES_NOT_FIX_RECORDS',...(e.records_diagnosed?['RECORDS_DIAGNOSED']:[])]}); break;
    case 'REJECTED_OTHER': { const retry=c.retry.requires==='NONE_PRE_AUTHORIZED_SINGLE_RETRY'; out=base('DIAGNOSE_NO_REDISPATCH',{retry_allowed:retry,report_to_owner:!retry,owner_decisions:retry?[]:['NEW_DECISION'],preserve_partial_files:c.preserve_partial_files,next_steps:['DIAGNOSE_REFUSAL_REASON','KEEP_FAILED_RECORDS','DO_NOT_REDISPATCH'],rationale:['REJECTED_OTHER']}); break; }
    case 'MODEL_MISMATCH': out=base('STOP_NO_SILENT_FALLBACK',{report_to_owner:true,owner_decisions:['NEW_DECISION'],preserve_partial_files:c.preserve_partial_files,next_steps:['REMEMBER_EXECUTED_MODEL_IS_HOST_REPORTED_ONLY','DO_NOT_SWITCH_MODEL_SILENTLY'],rationale:['MODEL_MISMATCH']}); break;
    case 'UPSTREAM_ERROR': if (c.reasons.includes('UPSTREAM_401')||c.reasons.includes('UPSTREAM_403')) out=base('STOP_REAUTHENTICATION',{report_to_owner:true,owner_decisions:['REAUTHENTICATION'],preserve_partial_files:c.preserve_partial_files,next_steps:['STOP_THE_PATH','ASK_OWNER_TO_REAUTHENTICATE','NO_AUTOMATIC_RETRY'],rationale:['AUTHENTICATION_FAILURE']}); else out=rework(input,['UPSTREAM_ERROR']); break;
    case 'HOST_FAILED': case 'INTERRUPTED': case 'EMPTY_RESULT': out=rework(input,[c.class]); break;
    case 'COMPLETED_UNVERIFIED':
      if(e.acceptance_passed===null) out=base('VERIFY_INDEPENDENTLY',{next_steps:['RERUN_WORKER_TESTS','WRITE_HIDDEN_TESTS','RUN_FULL_REGRESSION','CHECK_WORKTREE_AND_ACTIVITY'],rationale:['HOST_COMPLETED_IS_NOT_ACHIEVEMENT']});
      else if(e.acceptance_passed===true) out=base('ACCEPTANCE_MAY_PROCEED',{next_steps:['RECORD_RECEIPT','RECORD_VERDICT'],rationale:['HOST_COMPLETED_IS_NOT_ACHIEVEMENT','INDEPENDENT_CHECKS_PASSED']});
      else if(e.defect_kind==='TEST_DEFECT') out=base('FIX_TEST_ONLY',{next_steps:['APPLY_DEBUGGING_RULE','FIX_THE_TEST_ONLY','DISCLOSE_LEAD_CORRECTION_WITH_ORIGINAL_HASH'],rationale:['ACCEPTANCE_FAILED','TEST_DEFECT']});
      else if(e.defect_kind==='IMPLEMENTATION_DEFECT') out=rework(input,['ACCEPTANCE_FAILED','IMPLEMENTATION_DEFECT'],'REWORK_IMPLEMENTATION'); // LEAD_CORRECTED (P3-T5): the order requires this decision name
      else out=base('REPORT_UNCERTAINTY',{next_steps:['REPORT_EVIDENCE_AND_UNCERTAINTY','DO_NOT_KEEP_CHANGING_CODE'],rationale:['ACCEPTANCE_FAILED','ROOT_CAUSE_UNKNOWN']});
      break;
  }
  if (c.stop_further_dispatch) out.stop_further_dispatch = true; // P4-B (R2-F01): an upstream stop is monotonic
  const gates = [];
  if(g.cost_change_needed) gates.push(['COST','OWNER_GATE_COST']);
  if(g.permission_change_needed) gates.push(['PERMISSION','OWNER_GATE_PERMISSION']);
  if(g.stop_gate_involved) gates.push(['STOP_GATE','OWNER_GATE_STOP_GATE']);
  if(gates.length){
    for(const [owner,reason] of gates){if(!out.owner_decisions.includes(owner))out.owner_decisions.push(owner);out.rationale.push(reason);}
    out.next_steps=out.next_steps.filter(x=>x!=='RETRY_ONCE_AS_PRE_AUTHORIZED'); // P4-B (R2-F02): a held action is not listed as a next step
    out.report_to_owner=true;out.retry_allowed=false;out.fallback_to_single_worker=false;out.escalate_model={allowed:false,to:null};
  }
  return out;
}
