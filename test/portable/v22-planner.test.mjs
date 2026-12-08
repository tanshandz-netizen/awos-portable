import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PlannerError, PACKAGE_STATUSES, validatePlan, nextActions, suggestMode } from '../../core/v22-planner.mjs';

const J = { difficulty: 'moderate', risk: 'medium', size: 'small', dependencies: 'some', acceptance: 'tests', needs_write: true };
const P = (id = 'A', change = {}) => ({ id, title: `Title ${id}`, mode: 'worker', task_id: `AWOS-${id}`, deliverable: `Deliver ${id}`, acceptance: ['Test'], judgement: { ...J }, ...change });
const plan = (packages = [P()], change = {}) => ({ plan_id: 'PLAN-X', goal: 'Goal', packages, ...change });
const check = (packages, change, options = {}) => validatePlan(plan(packages, change), options);
const err = (input, code, options) => { const r = validatePlan(input, options); assert.equal(r.ok, false); assert(r.errors.some(e => e.code === code), JSON.stringify(r)); return r; };
const valid = (packages, change, options) => { const r = check(packages, change, options); assert.equal(r.ok, true, JSON.stringify(r)); return r.plan; };
const freeze = x => { if (x && typeof x === 'object') { Object.values(x).forEach(freeze); Object.freeze(x); } return x; };

test('constant and error', () => { assert(Object.isFrozen(PACKAGE_STATUSES)); assert.deepEqual(PACKAGE_STATUSES, ['PENDING','RUNNING','DONE','FAILED','CANCELLED','UNCERTAIN']); assert.equal(new PlannerError('X').code, 'X'); });
test('minimal plan defaults', () => { const r = valid([P()]); assert.equal(r.concurrency, 1); assert.equal(r.max_concurrency, 1); assert.deepEqual(r.order, ['A']); assert.deepEqual(r.waves, [['A']]); assert.deepEqual(r.packages[0].parallel_with, []); });
test('plan and options must be plain', () => { for (const x of [null, [], 1, 'x', new Date()]) assert.throws(() => validatePlan(x), e => e.code === 'INVALID_INPUT'); for (const x of [null, [], { max_concurrency: 0 }, { x: 1 }]) assert.throws(() => validatePlan(plan(), x), e => e.code === 'INVALID_INPUT'); });

for (const [name, change, code] of [
  ['unknown plan key', { extra: 1 }, 'BAD_PLAN_SHAPE'], ['missing goal', { goal: undefined }, 'BAD_PLAN_SHAPE'],
  ['bad plan id', { plan_id: 'bad' }, 'BAD_ID'], ['empty packages', { packages: [] }, 'TOO_MANY_PACKAGES'],
  ['too many packages', { packages: Array.from({ length: 21 }, (_, i) => P(`X${i}`)) }, 'TOO_MANY_PACKAGES'],
  ['bad concurrency', { concurrency: 0 }, 'BAD_PLAN_SHAPE'], ['excess concurrency', { concurrency: 2 }, 'CONCURRENCY_EXCEEDS_LIMIT']
]) test(name, () => err(plan([P()], change), code));

for (const [name, patch, code] of [
  ['bad id', { id: '_x' }, 'BAD_ID'], ['bad title', { title: '' }, 'BAD_PLAN_SHAPE'],
  ['bad mode', { mode: 'other' }, 'BAD_PLAN_SHAPE'], ['bad deliverable', { deliverable: '' }, 'BAD_PLAN_SHAPE'],
  ['empty acceptance', { acceptance: [] }, 'BAD_PLAN_SHAPE'], ['bad acceptance value', { acceptance: [1] }, 'BAD_PLAN_SHAPE'],
  ['unknown package key', { extra: 1 }, 'BAD_PLAN_SHAPE'], ['missing task id', { task_id: undefined }, 'BAD_ID'],
  ['invalid task id', { task_id: 'bad' }, 'BAD_ID'], ['missing judgement', { judgement: undefined }, 'BAD_PLAN_SHAPE'],
  ['bad judgement enum', { judgement: { ...J, risk: 'other' } }, 'BAD_PLAN_SHAPE'],
  ['unknown judgement key', { judgement: { ...J, extra: 1 } }, 'BAD_PLAN_SHAPE'],
  ['direct with task id', { mode: 'direct' }, 'BAD_PLAN_SHAPE'],
  ['duplicate dependency', { depends_on: ['B', 'B'] }, 'DUPLICATE_ENTRY'],
  ['duplicate write', { writes: ['a', 'a'] }, 'DUPLICATE_ENTRY'], ['duplicate read', { reads: ['a', 'a'] }, 'DUPLICATE_ENTRY'],
  ['too many writes', { writes: Array(31).fill('a') }, 'BAD_PLAN_SHAPE'],
  ['too many reads', { reads: Array(51).fill('a') }, 'BAD_PLAN_SHAPE']
]) test(name, () => err(plan([P('A', patch)]), code));

test('missing task and judgement have dedicated codes', () => { const x = P(); delete x.task_id; delete x.judgement; const r = validatePlan(plan([x])); assert.deepEqual(r.errors.map(e => e.code), ['MISSING_TASK_ID', 'MISSING_JUDGEMENT']); });
test('duplicate ids and task ids', () => { err(plan([P('A'), P('A', { task_id: 'AWOS-B' })]), 'DUPLICATE_ID'); err(plan([P('A'), P('B', { task_id: 'AWOS-A' })]), 'DUPLICATE_TASK_ID'); });

for (const value of ['a', 'a/b', 'a/', 'a.b/x-y_2', 'a/b/']) test(`valid path ${value}`, () => { assert(valid([P('A', { writes: [value] })])); });
for (const value of ['', '/a', 'a//b', 'a/./b', 'a/../b', '~x/a', 'a/~x', 'a\\b', 'a\0b', 'a'.repeat(201)]) test(`bad path ${JSON.stringify(value)}`, () => err(plan([P('A', { writes: [value] })]), 'BAD_PATH'));
test('bad path in reads', () => err(plan([P('A', { reads: ['../a'] })]), 'BAD_PATH'));
test('path errors include path', () => { const r = err(plan([P('A', { writes: ['/x'] })]), 'BAD_PATH'); assert.equal(r.errors.find(e => e.code === 'BAD_PATH').path, '/x'); });

test('unknown dependency', () => err(plan([P('A', { depends_on: ['Z'] })]), 'UNKNOWN_DEPENDENCY'));
test('self dependency', () => err(plan([P('A', { depends_on: ['A'] })]), 'SELF_DEPENDENCY'));
for (const [name, packages, cycles] of [
  ['two cycle', [P('A', { depends_on: ['B'] }), P('B', { depends_on: ['A'] })], [['A', 'B']]],
  ['three cycle', [P('A', { depends_on: ['B'] }), P('B', { depends_on: ['C'] }), P('C', { depends_on: ['A'] })], [['A', 'B', 'C']]],
  ['separate cycles', [P('A', { depends_on: ['B'] }), P('B', { depends_on: ['A'] }), P('C', { depends_on: ['D'] }), P('D', { depends_on: ['C'] })], [['A', 'B'], ['C', 'D']]]
]) test(name, () => { const r = err(plan(packages), 'DEPENDENCY_CYCLE'); assert.deepEqual(r.errors.filter(e => e.code === 'DEPENDENCY_CYCLE').map(e => e.packages), cycles); });

test('unordered writes overlap', () => { const r = err(plan([P('A', { writes: ['src/'] }), P('B', { writes: ['src/a.mjs'] })]), 'WRITE_OVERLAP'); assert.equal(r.errors.find(e => e.code === 'WRITE_OVERLAP').path, 'src/'); });
test('nested path overlap without trailing slash', () => err(plan([P('A', { writes: ['src/a'] }), P('B', { writes: ['src/a/b'] })]), 'WRITE_OVERLAP'));
test('non-prefix path does not overlap', () => valid([P('A', { writes: ['src/a'] }), P('B', { writes: ['src/ab'] })]));
test('ordered writes warn', () => { const r = valid([P('A', { writes: ['src/'] }), P('B', { depends_on: ['A'], writes: ['src/a'] })]); assert.deepEqual(r.warnings, [{ code: 'COUPLED_WRITES', packages: ['A', 'B'] }]); });
test('transitive ordered writes warn', () => { const r = valid([P('A', { writes: ['src/a'] }), P('B', { depends_on: ['A'] }), P('C', { depends_on: ['B'], writes: ['src/a'] })]); assert.deepEqual(r.warnings, [{ code: 'COUPLED_WRITES', packages: ['A', 'C'] }]); });
test('unordered read then write race', () => err(plan([P('A', { reads: ['src/a'] }), P('B', { writes: ['src/'] })]), 'READ_WRITE_RACE'));
test('unordered write then read race', () => err(plan([P('A', { writes: ['src/'] }), P('B', { reads: ['src/a'] })]), 'READ_WRITE_RACE'));
test('ordered read/write both directions safe', () => { valid([P('A', { reads: ['src/a'] }), P('B', { depends_on: ['A'], writes: ['src/a'] })]); valid([P('A', { writes: ['src/a'] }), P('B', { depends_on: ['A'], reads: ['src/a'] })]); });
test('direct package participates in ownership', () => { const d = P('A', { mode: 'direct', writes: ['src/'] }); delete d.task_id; delete d.judgement; err(plan([d, P('B', { writes: ['src/a'] })]), 'WRITE_OVERLAP'); });
test('all errors collected in phase order', () => { const r = validatePlan(plan([P('A', { writes: ['/bad'] }), P('B', { depends_on: ['Z'], writes: ['x'] }), P('C', { writes: ['x'] })])); assert.deepEqual(r.errors.map(e => e.code), ['BAD_PATH', 'UNKNOWN_DEPENDENCY', 'WRITE_OVERLAP']); });

test('topological tie order', () => { const r = valid([P('C', { depends_on: ['A'] }), P('B'), P('A')]); assert.deepEqual(r.order, ['B', 'A', 'C']); assert.deepEqual(r.waves, [['B', 'A'], ['C']]); });
test('diamond waves and parallel', () => { const r = valid([P('A'), P('B', { depends_on: ['A'] }), P('C', { depends_on: ['A'] }), P('D', { depends_on: ['B', 'C'] })]); assert.deepEqual(r.waves, [['A'], ['B', 'C'], ['D']]); assert.deepEqual(r.packages.map(p => p.parallel_with), [[], ['C'], ['B'], []]); });
test('chain has no parallel', () => { const r = valid([P('A'), P('B', { depends_on: ['A'] }), P('C', { depends_on: ['B'] })]); assert(r.packages.every(p => p.parallel_with.length === 0)); });
test('independent packages all parallel', () => { const r = valid([P('A'), P('B'), P('C')]); assert.deepEqual(r.packages.map(p => p.parallel_with), [['B','C'],['A','C'],['A','B']]); });
test('mixed graph parallel', () => { const r = valid([P('A'), P('B', { depends_on: ['A'] }), P('C'), P('D', { depends_on: ['B'] })]); assert.deepEqual(r.packages.find(p => p.id === 'B').parallel_with, ['C']); });
test('route key order and values', () => { const r = valid([P()]); assert.deepEqual(Object.keys(r.packages[0].route_request), ['task_id','difficulty','risk','size','dependencies','acceptance','needs_write']); assert.deepEqual(r.packages[0].route_request, { task_id:'AWOS-A', ...J }); });
test('direct has null task and route', () => { const d = P('D', { mode: 'direct' }); delete d.task_id; delete d.judgement; const r = valid([d]); assert.equal(r.packages[0].task_id, null); assert.equal(r.packages[0].route_request, null); });
test('concurrency 2 allowed by option', () => { const r = valid([P()], { concurrency: 2 }, { max_concurrency: 2 }); assert.equal(r.concurrency, 2); assert.equal(r.max_concurrency, 2); });

for (const [name, j, mode] of [
  ['routine direct', { ...J, difficulty:'routine', risk:'low', size:'small', dependencies:'none' }, 'direct'],
  ['moderate direct', { ...J, risk:'low', size:'small', dependencies:'none' }, 'direct'],
  ['complex worker', { ...J, difficulty:'complex', risk:'low', size:'small', dependencies:'none' }, 'worker'],
  ['hard worker', { ...J, difficulty:'hard', risk:'low', size:'small', dependencies:'none' }, 'worker'],
  ['risk worker', { ...J, risk:'high', size:'small', dependencies:'none' }, 'worker'],
  ['size worker', { ...J, risk:'low', size:'large', dependencies:'none' }, 'worker'],
  ['dependency worker', { ...J, risk:'low', size:'small', dependencies:'many' }, 'worker']
]) test(name, () => assert.equal(suggestMode(j).mode, mode));
test('suggest rejects bad judgement', () => { for (const j of [null, {}, { ...J, extra: 1 }, { ...J, needs_write: 'yes' }]) assert.throws(() => suggestMode(j), e => e.code === 'INVALID_INPUT'); });

test('start limited to one slot', () => { const r = nextActions(valid([P('A'), P('B')]), {}); assert.deepEqual(r.start, ['A']); assert.deepEqual(r.waiting, []); assert.equal(r.free_slots, 1); });
test('start two slots', () => { const r = nextActions(valid([P('A'), P('B')], { concurrency:2 }, { max_concurrency:2 }), {}); assert.deepEqual(r.start, ['A','B']); assert.equal(r.free_slots, 2); });
test('running occupies slot', () => { const r = nextActions(valid([P('A'), P('B')]), { A:'RUNNING' }); assert.deepEqual(r.start, []); assert.deepEqual(r.running, ['A']); assert.equal(r.free_slots, 0); });
test('uncertain occupies slot', () => { const r = nextActions(valid([P('A'), P('B')]), { A:'UNCERTAIN' }); assert.deepEqual(r.start, []); assert.deepEqual(r.uncertain, ['A']); assert.equal(r.free_slots, 0); });
test('direct ready not slot limited', () => { const a=P('A',{mode:'direct'}), b=P('B',{mode:'direct'}); for(const p of [a,b]) { delete p.task_id; delete p.judgement; } const r=nextActions(valid([a,b,P('C')]),{ C:'RUNNING' }); assert.deepEqual(r.direct_ready,['A','B']); assert.equal(r.free_slots,0); });
test('waiting for direct dependency', () => { const r=nextActions(valid([P('A'),P('B',{depends_on:['A']})]),{}); assert.deepEqual(r.waiting,['B']); });
for (const status of ['FAILED','CANCELLED','UNCERTAIN']) test(`transitive block ${status}`, () => { const r=nextActions(valid([P('A'),P('B',{depends_on:['A']}),P('C',{depends_on:['B']})]),{A:status}); assert.deepEqual(r.blocked,[{id:'B',because:['A']},{id:'C',because:['A']}]); });
test('all bad ancestors listed', () => { const r=nextActions(valid([P('A'),P('B'),P('C',{depends_on:['A','B']})]),{A:'FAILED',B:'CANCELLED'}); assert.deepEqual(r.blocked,[{id:'C',because:['A','B']}]); });
test('independent branch starts after failure', () => { const r=nextActions(valid([P('A'),P('B',{depends_on:['A']}),P('C')]),{A:'FAILED'}); assert.deepEqual(r.start,['C']); assert.deepEqual(r.failed,['A']); });
test('complete and stuck', () => { const p=valid([P('A')]); assert.equal(nextActions(p,{A:'DONE'}).complete,true); assert.equal(nextActions(p,{A:'FAILED'}).stuck,true); });
test('unknown status and id rejected', () => { const p=valid([P('A')]); for(const s of [{Z:'DONE'},{A:'OTHER'},null,[]]) assert.throws(()=>nextActions(p,s), e=>e.code==='INVALID_INPUT'); });
test('invalid validated shape rejected', () => { for(const x of [null,{}, {order:[],waves:[],packages:[],concurrency:0}]) assert.throws(()=>nextActions(x,{}),e=>e.code==='INVALID_INPUT'); const p=valid([P('A'),P('B',{depends_on:['A']})]); assert.throws(()=>nextActions({...p,waves:[['B'],['A']]},{}),e=>e.code==='INVALID_INPUT'); assert.throws(()=>nextActions({...p,order:['B','A']},{}),e=>e.code==='INVALID_INPUT'); });
test('frozen inputs and determinism', () => { const input=freeze(plan([P('A'),P('B')])); const options=freeze({max_concurrency:1}); const a=validatePlan(input,options); assert.deepEqual(validatePlan(input,options),a); const statuses=freeze({A:'DONE'}); assert.deepEqual(nextActions(freeze(a.plan),statuses),nextActions(a.plan,statuses)); });
test('pure module source', async () => { const source=await readFile(new URL('../../core/v22-planner.mjs',import.meta.url),'utf8'); for(const pattern of [/\bimport\b/, /\bfs\b/, /\bfetch\b/, /\bhttp\b/, /\bnet\b/, /child_process/, /process\.env/, /Date\.now/, /new Date/, /Math\.random/]) assert(!pattern.test(source),String(pattern)); });
