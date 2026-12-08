import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createBasis, validateBasis, addCorrection, currentHashes, verifyAgainst, attributeFailure, BasisError, KINDS, ATTRIBUTIONS } from '../../core/v22-basis.mjs';

const H = 'a'.repeat(64), H2 = 'b'.repeat(64), H3 = 'c'.repeat(64), H4 = 'd'.repeat(64);
const time = '2026-12-06T12:00:00Z', later = '2026-12-06T12:00:01Z';
const baseInput = () => ({ task_id: 'AWOS-V22-T6', kind: 'CODE_HIDDEN_TESTS', created_utc: time, spec_path: 'state/order.md', spec_sha256: H, items: [{ path: 'src/a.mjs', sha256: H }, { path: 'test/a.test.mjs', sha256: H2 }], uses_worker_helpers: false });
const basis = () => createBasis(baseInput());
const freezeDeep = v => { if (v && typeof v === 'object') { Object.freeze(v); Object.values(v).forEach(freezeDeep); } return v; };
const validEvidence = () => ({ test_authored_by: 'LEAD', test_matches_order: true, order_is_ambiguous: false, reproduced_in_clean_run: true, environment_difference_found: false });

test('createBasis preserves exact record key order and item order', () => {
  const r = basis();
  assert.deepEqual(Object.keys(r), ['schema','task_id','kind','created_utc','expectations_derived_from','spec','uses_worker_helpers','items','corrections']);
  assert.deepEqual(r.items.map(x => x.path), ['src/a.mjs','test/a.test.mjs']);
  assert.deepEqual(r.corrections, []);
});
for (const [name, change] of [
  ['unknown key', x => { x.extra = 1; }], ['missing task', x => { delete x.task_id; }], ['wrong task type', x => { x.task_id = 2; }],
  ['bad task syntax', x => { x.task_id = 'TASK'; }], ['bad kind', x => { x.kind = 'OTHER'; }], ['bad kind type', x => { x.kind = 4; }],
  ['bad timestamp', x => { x.created_utc = 'yesterday'; }], ['bad timestamp type', x => { x.created_utc = 3; }],
  ['bad spec path', x => { x.spec_path = '../order'; }], ['bad spec hash', x => { x.spec_sha256 = 'A'.repeat(64); }],
  ['bad item list type', x => { x.items = {}; }], ['empty items', x => { x.items = []; }], ['too many items', x => { x.items = Array.from({length:31}, (_,i)=>({path:`p${i}`,sha256:H})); }],
  ['bad item shape', x => { x.items[0].extra = true; }], ['bad item path', x => { x.items[0].path = 'a//b'; }], ['bad item hash', x => { x.items[0].sha256 = 'z'; }],
  ['duplicate item path', x => { x.items[1].path = x.items[0].path; }], ['bad helper flag', x => { x.uses_worker_helpers = 0; }]
]) test(`createBasis rejects ${name}`, () => { const x = baseInput(); change(x); assert.throws(() => createBasis(x), e => e instanceof BasisError && e.code === 'INVALID_INPUT'); });

test('validateBasis accepts a valid basis', () => assert.deepEqual(validateBasis(basis()), { ok: true, errors: [] }));
const mutateRecord = fn => { const r = basis(); fn(r); return r; };
const validationCases = [
  ['BAD_SCHEMA', r => { r.schema = 'wrong'; }], ['BAD_SCHEMA', r => { r.expectations_derived_from = 'WORKER'; }],
  ['BAD_SCHEMA', r => { const schema = r.schema; delete r.schema; r.schema = schema; }],
  ['BAD_FIELD', r => { r.task_id = 1; }], ['BAD_FIELD', r => { r.kind = 'BAD'; }], ['BAD_FIELD', r => { r.created_utc = 'bad'; }],
  ['BAD_FIELD', r => { r.spec.sha256 = 'bad'; }], ['BAD_FIELD', r => { r.uses_worker_helpers = 'false'; }],
  ['BAD_FIELD', r => { r.items = []; }], ['BAD_FIELD', r => { r.items[0].path = '/absolute'; }], ['DUPLICATE_ITEM', r => { r.items[1].path = r.items[0].path; }],
  ['BAD_FIELD', r => { r.corrections = {}; }], ['BAD_CORRECTION', r => { r.corrections = [{ utc: later, path: 'src/a.mjs', old_sha256: H, new_sha256: H, reason: 'long enough reason', attribution: 'ENVIRONMENT' }]; }],
  ['BAD_CORRECTION', r => { r.corrections = [{ utc: later, path: 'src/a.mjs', old_sha256: H, new_sha256: H2, reason: ' short ', attribution: 'ENVIRONMENT' }]; }],
  ['CORRECTION_UNKNOWN_ITEM', r => { r.corrections = [{ utc: later, path: 'other', old_sha256: H, new_sha256: H2, reason: 'long enough reason', attribution: 'ENVIRONMENT' }]; }],
  ['CORRECTION_CHAIN_BROKEN', r => { r.corrections = [{ utc: later, path: 'src/a.mjs', old_sha256: H2, new_sha256: H3, reason: 'long enough reason', attribution: 'ENVIRONMENT' }]; }],
  ['CORRECTION_ORDER', r => { r.corrections = [{ utc: '2026-12-06T11:00:00Z', path: 'src/a.mjs', old_sha256: H, new_sha256: H2, reason: 'long enough reason', attribution: 'ENVIRONMENT' }]; }]
];
for (const [code, change, index] of validationCases.map((v,i)=>[...v,i])) test(`validateBasis reports ${code} case ${index}`, () => {
  const result = validateBasis(mutateRecord(change)); assert.equal(result.ok, false); assert.equal(result.errors[0].code, code);
});
test('validateBasis throws only for non-plain values', () => { for (const x of [null, [], 1, 'x']) assert.throws(() => validateBasis(x), BasisError); });
test('validateBasis detects correction order and chain errors in documented order', () => {
  const r = basis(); r.corrections = [
    { utc: later, path: 'src/a.mjs', old_sha256: H, new_sha256: H2, reason: 'reason is long enough', attribution: 'ENVIRONMENT' },
    { utc: time, path: 'src/a.mjs', old_sha256: H3, new_sha256: H4, reason: 'reason is long enough', attribution: 'ENVIRONMENT' }
  ];
  assert.deepEqual(validateBasis(r).errors.map(e => e.code), ['CORRECTION_CHAIN_BROKEN','CORRECTION_ORDER']);
});

test('addCorrection appends chained correction and trims reason', () => {
  const r = basis(), next = addCorrection(r, { utc: later, path: 'src/a.mjs', new_sha256: H3, reason: '  explained edit reason  ', attribution: 'LEAD_EXPECTATION_ERROR' });
  assert.deepEqual(next.corrections[0], { utc: later, path: 'src/a.mjs', old_sha256: H, new_sha256: H3, reason: 'explained edit reason', attribution: 'LEAD_EXPECTATION_ERROR' });
  assert.equal(r.corrections.length, 0);
});
test('addCorrection chains repeated path and permits a second item', () => {
  let r = basis(); r = addCorrection(r, { utc: later, path: 'src/a.mjs', new_sha256: H3, reason: 'first explained change', attribution: 'IMPLEMENTATION_DEFECT' });
  r = addCorrection(r, { utc: '2026-12-06T12:00:02Z', path: 'src/a.mjs', new_sha256: H4, reason: 'second explained change', attribution: 'IMPLEMENTATION_DEFECT' });
  r = addCorrection(r, { utc: '2026-12-06T12:00:03Z', path: 'test/a.test.mjs', new_sha256: H3, reason: 'third explained change', attribution: 'TEST_FIXTURE_DEFECT' });
  assert.deepEqual(r.corrections.map(c => c.old_sha256), [H,H3,H2]);
});
for (const [name, correction] of [
  ['short reason', { utc: later,path:'src/a.mjs',new_sha256:H2,reason:'tiny',attribution:'ENVIRONMENT' }],
  ['bad attribution', { utc: later,path:'src/a.mjs',new_sha256:H2,reason:'long enough reason',attribution:'NOPE' }],
  ['unknown path', { utc: later,path:'missing',new_sha256:H2,reason:'long enough reason',attribution:'ENVIRONMENT' }],
  ['same hash', { utc: later,path:'src/a.mjs',new_sha256:H,reason:'long enough reason',attribution:'ENVIRONMENT' }],
  ['backwards time', { utc:'2026-12-06T11:00:00Z',path:'src/a.mjs',new_sha256:H2,reason:'long enough reason',attribution:'ENVIRONMENT' }],
  ['unknown key', { utc:later,path:'src/a.mjs',new_sha256:H2,reason:'long enough reason',attribution:'ENVIRONMENT',extra:1 }],
  ['missing key', { utc:later,path:'src/a.mjs',new_sha256:H2,reason:'long enough reason' }]
]) test(`addCorrection rejects ${name}`, () => assert.throws(() => addCorrection(basis(), correction), BasisError));
test('addCorrection rejects an invalid existing record', () => { const r=basis(); r.task_id='bad'; assert.throws(() => addCorrection(r,{utc:later,path:'src/a.mjs',new_sha256:H2,reason:'long enough reason',attribution:'ENVIRONMENT'}),BasisError); });
test('addCorrection does not mutate deeply frozen inputs', () => { const r=freezeDeep(basis()); const out=addCorrection(r,{utc:later,path:'src/a.mjs',new_sha256:H3,reason:'long enough reason',attribution:'ENVIRONMENT'}); assert.equal(r.corrections.length,0); assert.equal(out.corrections.length,1); });

test('currentHashes retains item order and original hashes', () => { const r=basis(); assert.deepEqual(currentHashes(r),{'src/a.mjs':H,'test/a.test.mjs':H2}); });
test('currentHashes reflects latest correction', () => { let r=addCorrection(basis(),{utc:later,path:'src/a.mjs',new_sha256:H3,reason:'long enough reason',attribution:'ENVIRONMENT'}); r=addCorrection(r,{utc:'2026-12-06T12:00:02Z',path:'src/a.mjs',new_sha256:H4,reason:'another long reason',attribution:'ENVIRONMENT'}); assert.deepEqual(currentHashes(r),{'src/a.mjs':H4,'test/a.test.mjs':H2}); });
test('verifyAgainst reports matches', () => assert.deepEqual(verifyAgainst(basis(),{'src/a.mjs':H,'test/a.test.mjs':H2}),{ok:true,drift:[],matches:['src/a.mjs','test/a.test.mjs']}));
test('verifyAgainst reports SILENT_EDIT', () => assert.deepEqual(verifyAgainst(basis(),{'src/a.mjs':H3,'test/a.test.mjs':H2}).drift,[{path:'src/a.mjs',expected_sha256:H,actual_sha256:H3,kind:'SILENT_EDIT'}]));
test('verifyAgainst reports MISSING', () => assert.deepEqual(verifyAgainst(basis(),{'test/a.test.mjs':H2}).drift,[{path:'src/a.mjs',expected_sha256:H,actual_sha256:null,kind:'MISSING'}]));
test('verifyAgainst ignores extra valid hashes', () => assert.equal(verifyAgainst(basis(),{'src/a.mjs':H,'test/a.test.mjs':H2,'extra':H3}).ok,true));
test('verifyAgainst recognizes explained edits', () => { const r=addCorrection(basis(),{utc:later,path:'src/a.mjs',new_sha256:H3,reason:'long enough reason',attribution:'ENVIRONMENT'}); assert.deepEqual(verifyAgainst(r,{'src/a.mjs':H3,'test/a.test.mjs':H2}).matches,['src/a.mjs','test/a.test.mjs']); });
test('verifyAgainst rejects malformed actual input', () => { for (const x of [null,[],{x:'bad'},{x:H, nested:{x:H}}]) assert.throws(()=>verifyAgainst(basis(),x),BasisError); });

const attribution = (overrides={}) => attributeFailure({...validEvidence(),...overrides});
test('attributeFailure environment branch', () => assert.deepEqual(attribution({environment_difference_found:true}),{attribution:'ENVIRONMENT',fallback_defect_kind:'UNKNOWN',reason:'ENVIRONMENT_DIFFERENCE_FOUND'}));
test('attributeFailure ambiguity branch', () => assert.deepEqual(attribution({order_is_ambiguous:true}),{attribution:'SPEC_AMBIGUITY',fallback_defect_kind:'UNKNOWN',reason:'ORDER_AMBIGUOUS'}));
test('attributeFailure lead test mismatch', () => assert.deepEqual(attribution({test_matches_order:false}),{attribution:'LEAD_EXPECTATION_ERROR',fallback_defect_kind:'TEST_DEFECT',reason:'TEST_DOES_NOT_MATCH_ORDER'}));
test('attributeFailure worker test mismatch', () => assert.equal(attribution({test_authored_by:'WORKER',test_matches_order:false}).attribution,'TEST_FIXTURE_DEFECT'));
test('attributeFailure reproducible implementation defect', () => assert.deepEqual(attribution(),{attribution:'IMPLEMENTATION_DEFECT',fallback_defect_kind:'IMPLEMENTATION_DEFECT',reason:'TEST_MATCHES_ORDER_AND_FAILURE_REPRODUCES'}));
test('attributeFailure unknown root cause', () => assert.deepEqual(attribution({reproduced_in_clean_run:null}),{attribution:null,fallback_defect_kind:'UNKNOWN',reason:'ROOT_CAUSE_UNKNOWN'}));
test('attributeFailure precedence environment then ambiguity then mismatch', () => assert.equal(attribution({environment_difference_found:true,order_is_ambiguous:true,test_matches_order:false}).attribution,'ENVIRONMENT'));
test('attributeFailure precedence ambiguity before test mismatch', () => assert.equal(attribution({order_is_ambiguous:true,test_matches_order:false}).attribution,'SPEC_AMBIGUITY'));
test('attributeFailure strict input', () => { for (const x of [{}, {...validEvidence(),extra:1}, {...validEvidence(),test_authored_by:'OTHER'}, {...validEvidence(),test_matches_order:0}, {...validEvidence(),order_is_ambiguous:null}, {...validEvidence(),reproduced_in_clean_run:0}, {...validEvidence(),environment_difference_found:0}]) assert.throws(()=>attributeFailure(x),BasisError); });
test('KINDS and ATTRIBUTIONS are frozen and ordered', () => { assert.deepEqual(KINDS,['CODE_HIDDEN_TESTS','CHECKLIST']); assert.deepEqual(ATTRIBUTIONS,['IMPLEMENTATION_DEFECT','TEST_FIXTURE_DEFECT','SPEC_AMBIGUITY','ENVIRONMENT','LEAD_EXPECTATION_ERROR']); assert.equal(Object.isFrozen(KINDS),true); assert.equal(Object.isFrozen(ATTRIBUTIONS),true); });
test('createBasis is deterministic and accepts deep-frozen input', () => { const x=freezeDeep(baseInput()); assert.deepEqual(createBasis(x),createBasis(x)); });
test('validateBasis and verification do not mutate deep-frozen records', () => { const r=freezeDeep(basis()); assert.deepEqual(validateBasis(r),{ok:true,errors:[]}); assert.equal(verifyAgainst(r,{'src/a.mjs':H,'test/a.test.mjs':H2}).ok,true); });
test('module is pure and has no prohibited dependencies or effects', async () => { const source=await readFile(new URL('../../core/v22-basis.mjs',import.meta.url),'utf8'); for (const pattern of [/^\s*import\s/m,/\bfs\b/,/\bhttp\b/,/child_process/,/process\.env/,/Date\.now/,/new Date/,/Math\.random/,/fetch\(/]) assert.equal(pattern.test(source),false,`unexpected source pattern ${pattern}`); });
