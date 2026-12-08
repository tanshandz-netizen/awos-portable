const RECORD_KEYS = ['schema', 'task_id', 'kind', 'created_utc', 'expectations_derived_from', 'spec', 'uses_worker_helpers', 'items', 'corrections'];
const ITEM_KEYS = ['path', 'sha256'];
const SPEC_KEYS = ['path', 'sha256'];
const CORRECTION_KEYS = ['utc', 'path', 'old_sha256', 'new_sha256', 'reason', 'attribution'];
const INPUT_KEYS = ['task_id', 'kind', 'created_utc', 'spec_path', 'spec_sha256', 'items', 'uses_worker_helpers'];
const ADD_KEYS = ['utc', 'path', 'new_sha256', 'reason', 'attribution'];
const EVIDENCE_KEYS = ['test_authored_by', 'test_matches_order', 'order_is_ambiguous', 'reproduced_in_clean_run', 'environment_difference_found'];
const HEX = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const TASK_ID = /^AWOS-[A-Za-z0-9._-]+$/;
const PATH_MAX = 200;

export class BasisError extends Error {
  constructor(message = 'Invalid acceptance basis input') { super(message); this.name = 'BasisError'; this.code = 'INVALID_INPUT'; }
}

export const KINDS = Object.freeze(['CODE_HIDDEN_TESTS', 'CHECKLIST']);
export const ATTRIBUTIONS = Object.freeze(['IMPLEMENTATION_DEFECT', 'TEST_FIXTURE_DEFECT', 'SPEC_AMBIGUITY', 'ENVIRONMENT', 'LEAD_EXPECTATION_ERROR']);

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const exact = (o, keys) => plain(o) && Object.keys(o).length === keys.length && keys.every((k, i) => Object.keys(o)[i] === k);
const pathOk = v => typeof v === 'string' && v.length > 0 && v.length <= PATH_MAX && !v.startsWith('/') && !v.includes('\\') && !v.includes('\0') && !v.split('/').some(s => s === '' || s === '.' || s === '..');
const hashOk = v => typeof v === 'string' && HEX.test(v);
const timestampOk = v => typeof v === 'string' && TIMESTAMP.test(v);
const orderedTime = v => v.replace(/\.(\d{1,3})Z$/, (_, f) => `.${f.padEnd(3, '0')}Z`).replace(/Z$/, '.000Z');
function invalid() { throw new BasisError(); }
function strictObject(input, keys) { if (!exact(input, keys)) invalid(); }
function validItemInput(item) { return exact(item, ITEM_KEYS) && pathOk(item.path) && hashOk(item.sha256); }
function deepCopy(v) { if (Array.isArray(v)) return v.map(deepCopy); if (plain(v)) { const out = {}; for (const k of Object.keys(v)) out[k] = deepCopy(v[k]); return out; } return v; }

export function createBasis(input) {
  strictObject(input, INPUT_KEYS);
  if (!TASK_ID.test(input.task_id) || !KINDS.includes(input.kind) || !timestampOk(input.created_utc) || !pathOk(input.spec_path) || !hashOk(input.spec_sha256) || typeof input.uses_worker_helpers !== 'boolean' || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > 30 || !input.items.every(validItemInput)) invalid();
  const seen = new Set();
  for (const item of input.items) { if (seen.has(item.path)) invalid(); seen.add(item.path); }
  return {
    schema: 'awos-acceptance-basis-v1', task_id: input.task_id, kind: input.kind, created_utc: input.created_utc,
    expectations_derived_from: 'TASK_ORDER', spec: { path: input.spec_path, sha256: input.spec_sha256 },
    uses_worker_helpers: input.uses_worker_helpers,
    items: input.items.map(item => ({ path: item.path, sha256: item.sha256 })), corrections: []
  };
}

export function validateBasis(record) {
  if (!plain(record)) invalid();
  const errors = [];
  const add = (code, path = null) => errors.push({ code, path });
  if (!exact(record, RECORD_KEYS) || record.schema !== 'awos-acceptance-basis-v1' || record.expectations_derived_from !== 'TASK_ORDER') add('BAD_SCHEMA', null);
  if (typeof record.task_id !== 'string' || !TASK_ID.test(record.task_id)) add('BAD_FIELD', 'task_id');
  if (!KINDS.includes(record.kind)) add('BAD_FIELD', 'kind');
  if (!timestampOk(record.created_utc)) add('BAD_FIELD', 'created_utc');
  if (!exact(record.spec, SPEC_KEYS) || !pathOk(record.spec?.path) || !hashOk(record.spec?.sha256)) add('BAD_FIELD', 'spec');
  if (typeof record.uses_worker_helpers !== 'boolean') add('BAD_FIELD', 'uses_worker_helpers');
  if (!Array.isArray(record.items) || record.items.length < 1 || record.items.length > 30) add('BAD_FIELD', 'items');
  const itemPaths = new Set();
  if (Array.isArray(record.items)) record.items.forEach((item, i) => {
    if (!exact(item, ITEM_KEYS) || !pathOk(item.path) || !hashOk(item.sha256)) add('BAD_FIELD', `items[${i}]`);
    if (pathOk(item?.path)) { if (itemPaths.has(item.path)) add('DUPLICATE_ITEM', `items[${i}].path`); itemPaths.add(item.path); }
  });
  if (!Array.isArray(record.corrections) || record.corrections.length > 50) add('BAD_FIELD', 'corrections');
  let priorUtc = timestampOk(record.created_utc) ? orderedTime(record.created_utc) : null;
  const chains = new Map();
  if (Array.isArray(record.corrections)) record.corrections.forEach((c, i) => {
    const cp = `corrections[${i}]`;
    const shape = exact(c, CORRECTION_KEYS);
    if (!shape || !timestampOk(c.utc) || !pathOk(c.path) || !hashOk(c.old_sha256) || !hashOk(c.new_sha256) || typeof c.reason !== 'string' || typeof c.attribution !== 'string') add('BAD_FIELD', cp);
    if (!shape || typeof c.reason !== 'string' || c.reason.trim().length < 10 || !ATTRIBUTIONS.includes(c.attribution) || c.old_sha256 === c.new_sha256) add('BAD_CORRECTION', cp);
    if (pathOk(c?.path) && !itemPaths.has(c.path)) add('CORRECTION_UNKNOWN_ITEM', `${cp}.path`);
    if (pathOk(c?.path) && itemPaths.has(c.path) && hashOk(c.old_sha256) && hashOk(c.new_sha256)) {
      const item = Array.isArray(record.items) ? record.items.find(x => x?.path === c.path) : null;
      const expectedOld = chains.has(c.path) ? chains.get(c.path) : item?.sha256;
      if (expectedOld !== c.old_sha256) add('CORRECTION_CHAIN_BROKEN', `${cp}.old_sha256`);
      chains.set(c.path, c.new_sha256);
    }
    if (timestampOk(c?.utc)) {
      const current = orderedTime(c.utc);
      if (priorUtc !== null && current < priorUtc) add('CORRECTION_ORDER', `${cp}.utc`);
      priorUtc = current;
    }
  });
  return { ok: errors.length === 0, errors };
}

export function addCorrection(record, correction) {
  strictObject(correction, ADD_KEYS);
  if (!validateBasis(record).ok) invalid();
  if (!timestampOk(correction.utc) || !pathOk(correction.path) || !hashOk(correction.new_sha256) || typeof correction.reason !== 'string' || correction.reason.trim().length < 10 || !ATTRIBUTIONS.includes(correction.attribution)) invalid();
  const item = record.items.find(x => x.path === correction.path);
  if (!item) invalid();
  const previous = [...record.corrections].reverse().find(c => c.path === correction.path);
  const old_sha256 = previous ? previous.new_sha256 : item.sha256;
  if (old_sha256 === correction.new_sha256) invalid();
  const lastUtc = record.corrections.length ? record.corrections[record.corrections.length - 1].utc : record.created_utc;
  if (orderedTime(correction.utc) < orderedTime(lastUtc)) invalid();
  const out = deepCopy(record);
  out.corrections.push({ utc: correction.utc, path: correction.path, old_sha256, new_sha256: correction.new_sha256, reason: correction.reason.trim(), attribution: correction.attribution });
  return out;
}

export function currentHashes(record) {
  const checked = validateBasis(record); if (!checked.ok) invalid();
  const hashes = {};
  for (const item of record.items) hashes[item.path] = item.sha256;
  for (const c of record.corrections) hashes[c.path] = c.new_sha256;
  return hashes;
}

export function verifyAgainst(record, actual) {
  const checked = validateBasis(record); if (!checked.ok) invalid();
  if (!plain(actual) || Object.values(actual).some(v => !hashOk(v))) invalid();
  const expected = currentHashes(record), matches = [], drift = [];
  for (const item of record.items) {
    const p = item.path;
    if (!own(actual, p)) drift.push({ path: p, expected_sha256: expected[p], actual_sha256: null, kind: 'MISSING' });
    else if (actual[p] === expected[p]) matches.push(p);
    else drift.push({ path: p, expected_sha256: expected[p], actual_sha256: actual[p], kind: 'SILENT_EDIT' });
  }
  return { ok: drift.length === 0, drift, matches };
}

export function attributeFailure(evidence) {
  strictObject(evidence, EVIDENCE_KEYS);
  if (!['LEAD', 'WORKER'].includes(evidence.test_authored_by) || ![true, false, null].includes(evidence.test_matches_order) || typeof evidence.order_is_ambiguous !== 'boolean' || ![true, false, null].includes(evidence.reproduced_in_clean_run) || typeof evidence.environment_difference_found !== 'boolean') invalid();
  if (evidence.environment_difference_found) return { attribution: 'ENVIRONMENT', fallback_defect_kind: 'UNKNOWN', reason: 'ENVIRONMENT_DIFFERENCE_FOUND' };
  if (evidence.order_is_ambiguous) return { attribution: 'SPEC_AMBIGUITY', fallback_defect_kind: 'UNKNOWN', reason: 'ORDER_AMBIGUOUS' };
  if (evidence.test_matches_order === false) return { attribution: evidence.test_authored_by === 'LEAD' ? 'LEAD_EXPECTATION_ERROR' : 'TEST_FIXTURE_DEFECT', fallback_defect_kind: 'TEST_DEFECT', reason: 'TEST_DOES_NOT_MATCH_ORDER' };
  if (evidence.test_matches_order === true && evidence.reproduced_in_clean_run === true) return { attribution: 'IMPLEMENTATION_DEFECT', fallback_defect_kind: 'IMPLEMENTATION_DEFECT', reason: 'TEST_MATCHES_ORDER_AND_FAILURE_REPRODUCES' };
  return { attribution: null, fallback_defect_kind: 'UNKNOWN', reason: 'ROOT_CAUSE_UNKNOWN' };
}
