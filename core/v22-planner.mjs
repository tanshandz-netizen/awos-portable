export class PlannerError extends Error {
  constructor(code, message = code) { super(message); this.name = 'PlannerError'; this.code = code; }
}

export const PACKAGE_STATUSES = Object.freeze(['PENDING', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED', 'UNCERTAIN']);

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exact = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
const str = (value, max) => typeof value === 'string' && value.length >= 1 && value.length <= max;
const positive = value => Number.isSafeInteger(value) && value >= 1;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const planPattern = /^PLAN-[A-Za-z0-9._-]{1,60}$/;
const taskPattern = /^AWOS-[A-Za-z0-9._-]+$/;
const judgementKeys = ['difficulty', 'risk', 'size', 'dependencies', 'acceptance', 'needs_write'];
const judgementValues = {
  difficulty: ['routine', 'moderate', 'complex', 'hard'], risk: ['low', 'medium', 'high'],
  size: ['small', 'medium', 'large'], dependencies: ['none', 'some', 'many'],
  acceptance: ['mechanical', 'tests', 'judgment']
};
const validJudgement = value => exact(value, judgementKeys) && judgementKeys.every(key => own(value, key) && (key === 'needs_write' ? typeof value[key] === 'boolean' : judgementValues[key].includes(value[key])));
const validPath = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !value.startsWith('/') && !value.includes('\\') && !value.includes('\0') && value.split('/').every((part, i, all) => (part !== '' || i === all.length - 1) && (part === '' || (part !== '.' && part !== '..' && !part.startsWith('~'))));
const overlap = (a, b) => {
  const x = a.endsWith('/') ? a.slice(0, -1) : a;
  const y = b.endsWith('/') ? b.slice(0, -1) : b;
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
};
const sorted = ids => [...ids].sort();
const compareErrors = (a, b) => a.code.localeCompare(b.code) || a.packages.join('\0').localeCompare(b.packages.join('\0')) || (a.path ?? '').localeCompare(b.path ?? '');

export function suggestMode(judgement) {
  if (!validJudgement(judgement)) throw new PlannerError('INVALID_INPUT', 'Invalid judgement');
  const direct = ['routine', 'moderate'].includes(judgement.difficulty) && judgement.risk === 'low' && judgement.size === 'small' && judgement.dependencies === 'none';
  return direct ? { mode: 'direct', reason: 'Routine small low-risk task without dependencies' } : { mode: 'worker', reason: 'Task benefits from a worker package' };
}

export function validatePlan(plan, options = {}) {
  if (!plain(plan) || !exact(options, ['max_concurrency']) || (own(options, 'max_concurrency') && !positive(options.max_concurrency))) throw new PlannerError('INVALID_INPUT', 'Invalid plan or options');
  const errors = [];
  const add = (code, packages = [], detail = code, path) => errors.push({ code, packages: sorted(packages), ...(path === undefined ? {} : { path }), detail });
  const max = options.max_concurrency ?? 1;
  const planKeys = ['plan_id', 'goal', 'concurrency', 'packages'];
  if (!exact(plan, planKeys) || !own(plan, 'plan_id') || !own(plan, 'goal') || !own(plan, 'packages') || !str(plan.goal, 500) || !Array.isArray(plan.packages)) add('BAD_PLAN_SHAPE', [], 'Invalid plan fields');
  if (typeof plan.plan_id !== 'string' || !planPattern.test(plan.plan_id)) add('BAD_ID', [], 'Invalid plan id');
  if (own(plan, 'concurrency') && !positive(plan.concurrency)) add('BAD_PLAN_SHAPE', [], 'Invalid concurrency');
  if (Array.isArray(plan.packages) && (plan.packages.length < 1 || plan.packages.length > 20)) add('TOO_MANY_PACKAGES', [], 'Package count outside 1..20');
  if (positive(plan.concurrency ?? 1) && (plan.concurrency ?? 1) > max) add('CONCURRENCY_EXCEEDS_LIMIT', [], 'Concurrency exceeds maximum');
  const entries = [];
  const ids = new Map();
  const tasks = new Map();
  for (const [index, pkg] of (Array.isArray(plan.packages) ? plan.packages : []).entries()) {
    const label = typeof pkg?.id === 'string' ? pkg.id : `#${index}`;
    const before = errors.length;
    const keys = ['id', 'title', 'mode', 'deliverable', 'acceptance', 'depends_on', 'writes', 'reads', 'task_id', 'judgement'];
    if (!exact(pkg, keys) || !own(pkg, 'id') || !own(pkg, 'title') || !own(pkg, 'mode') || !own(pkg, 'deliverable') || !own(pkg, 'acceptance') || !str(pkg.title, 120) || !['direct', 'worker'].includes(pkg.mode) || !str(pkg.deliverable, 500) || !Array.isArray(pkg.acceptance) || pkg.acceptance.length < 1 || pkg.acceptance.length > 10 || !pkg.acceptance.every(x => str(x, 300))) add('BAD_PLAN_SHAPE', [label], 'Invalid package fields');
    if (typeof pkg?.id !== 'string' || !idPattern.test(pkg.id)) add('BAD_ID', [label], 'Invalid package id');
    if (typeof pkg?.id === 'string') { if (ids.has(pkg.id)) add('DUPLICATE_ID', [pkg.id], 'Duplicate package id'); else ids.set(pkg.id, index); }
    for (const [key, limit] of [['depends_on', 20], ['writes', 30], ['reads', 50]]) {
      const array = pkg?.[key];
      if (array === undefined) continue;
      if (!Array.isArray(array) || array.length > limit || (key === 'depends_on' && !array.every(x => typeof x === 'string'))) { add('BAD_PLAN_SHAPE', [label], `Invalid ${key}`); continue; }
      const seen = new Set();
      for (const value of array) {
        if (key !== 'depends_on' && !validPath(value)) add('BAD_PATH', [label], `Invalid ${key} path`, typeof value === 'string' ? value : undefined);
        if (seen.has(value)) add('DUPLICATE_ENTRY', [label], `Duplicate ${key} entry`);
        seen.add(value);
      }
    }
    if (pkg?.mode === 'worker') {
      if (!own(pkg, 'task_id')) add('MISSING_TASK_ID', [label], 'Worker needs task id');
      else if (typeof pkg.task_id !== 'string' || pkg.task_id.length > 100 || !taskPattern.test(pkg.task_id)) add('BAD_ID', [label], 'Invalid task id');
      else { if (tasks.has(pkg.task_id)) add('DUPLICATE_TASK_ID', sorted([tasks.get(pkg.task_id), label]), 'Duplicate task id'); else tasks.set(pkg.task_id, label); }
      if (!own(pkg, 'judgement')) add('MISSING_JUDGEMENT', [label], 'Worker needs judgement');
      else if (!validJudgement(pkg.judgement)) add('BAD_PLAN_SHAPE', [label], 'Invalid judgement');
    } else if (pkg?.mode === 'direct') {
      if (own(pkg, 'task_id')) add('BAD_PLAN_SHAPE', [label], 'Direct package cannot have task id');
      if (own(pkg, 'judgement') && !validJudgement(pkg.judgement)) add('BAD_PLAN_SHAPE', [label], 'Invalid judgement');
    }
    if (before === errors.length) entries.push({ ...pkg, index, depends_on: pkg.depends_on ?? [], writes: pkg.writes ?? [], reads: pkg.reads ?? [] });
  }
  const byId = new Map(entries.map(p => [p.id, p]));
  const graphErrors = [];
  const graphAdd = (code, packages, detail) => graphErrors.push({ code, packages: sorted(packages), detail });
  for (const p of entries) for (const dep of p.depends_on) {
    if (dep === p.id) graphAdd('SELF_DEPENDENCY', [p.id], 'Package depends on itself');
    else if (!byId.has(dep)) graphAdd('UNKNOWN_DEPENDENCY', [p.id, dep], 'Unknown dependency');
  }
  const edges = new Map(entries.map(p => [p.id, p.depends_on.filter(id => byId.has(id) && id !== p.id)]));
  let serial = 0;
  const numbers = new Map(), lows = new Map(), stack = [], onStack = new Set(), cycles = [];
  const visit = id => {
    numbers.set(id, serial); lows.set(id, serial++); stack.push(id); onStack.add(id);
    for (const dep of edges.get(id)) {
      if (!numbers.has(dep)) { visit(dep); lows.set(id, Math.min(lows.get(id), lows.get(dep))); }
      else if (onStack.has(dep)) lows.set(id, Math.min(lows.get(id), numbers.get(dep)));
    }
    if (lows.get(id) === numbers.get(id)) {
      const group = []; let popped;
      do { popped = stack.pop(); onStack.delete(popped); group.push(popped); } while (popped !== id);
      if (group.length > 1) cycles.push(group);
    }
  };
  for (const p of entries) if (!numbers.has(p.id)) visit(p.id);
  cycles.sort((a, b) => Math.min(...a.map(id => byId.get(id).index)) - Math.min(...b.map(id => byId.get(id).index)));
  for (const group of cycles) graphAdd('DEPENDENCY_CYCLE', group, 'Dependency cycle');
  errors.push(...graphErrors);
  const ancestorMemo = new Map();
  const ancestors = (id, seen = new Set()) => {
    if (ancestorMemo.has(id)) return ancestorMemo.get(id);
    const result = new Set();
    for (const dep of edges.get(id) ?? []) if (!seen.has(dep)) { result.add(dep); for (const a of ancestors(dep, new Set([...seen, id]))) result.add(a); }
    ancestorMemo.set(id, result); return result;
  };
  const ownership = [], warnings = [];
  for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
    const a = entries[i], b = entries[j], pair = sorted([a.id, b.id]);
    const ordered = ancestors(a.id).has(b.id) || ancestors(b.id).has(a.id);
    const write = a.writes.find(x => b.writes.some(y => overlap(x, y)));
    if (write !== undefined) {
      if (ordered) warnings.push({ code: 'COUPLED_WRITES', packages: pair });
      else ownership.push({ code: 'WRITE_OVERLAP', packages: pair, path: write, detail: 'Unordered write paths overlap' });
    }
    if (!ordered) {
      const read = a.reads.find(x => b.writes.some(y => overlap(x, y))) ?? b.reads.find(x => a.writes.some(y => overlap(x, y)));
      if (read !== undefined) ownership.push({ code: 'READ_WRITE_RACE', packages: pair, path: read, detail: 'Unordered read and write paths overlap' });
    }
  }
  errors.push(...ownership.sort(compareErrors));
  if (errors.length) return { ok: false, code: 'INVALID_PLAN', errors };
  const remaining = new Set(entries.map(p => p.id)), order = [], waveOf = new Map();
  while (remaining.size) {
    const ready = entries.find(p => remaining.has(p.id) && p.depends_on.every(dep => !remaining.has(dep)));
    if (!ready) throw new PlannerError('INVALID_INPUT', 'Invalid graph');
    remaining.delete(ready.id); order.push(ready.id);
    waveOf.set(ready.id, ready.depends_on.length ? 1 + Math.max(...ready.depends_on.map(dep => waveOf.get(dep))) : 0);
  }
  const waves = [];
  for (const p of entries) { const n = waveOf.get(p.id); (waves[n] ??= []).push(p.id); }
  const packages = order.map(id => {
    const p = byId.get(id);
    return {
      id, index: p.index, title: p.title, mode: p.mode, deliverable: p.deliverable,
      acceptance: [...p.acceptance], depends_on: [...p.depends_on], writes: [...p.writes], reads: [...p.reads],
      task_id: p.mode === 'worker' ? p.task_id : null, wave: waveOf.get(id),
      parallel_with: order.filter(other => other !== id && !ancestors(id).has(other) && !ancestors(other).has(id)),
      route_request: p.mode === 'direct' ? null : { task_id: p.task_id, difficulty: p.judgement.difficulty, risk: p.judgement.risk, size: p.judgement.size, dependencies: p.judgement.dependencies, acceptance: p.judgement.acceptance, needs_write: p.judgement.needs_write }
    };
  });
  return { ok: true, plan: { plan_id: plan.plan_id, goal: plan.goal, concurrency: plan.concurrency ?? 1, max_concurrency: max, order, waves, packages, warnings: warnings.sort(compareErrors) } };
}

export function nextActions(validated, statuses = {}) {
  if (!plain(validated) || !plain(statuses) || !positive(validated.concurrency) || !positive(validated.max_concurrency) || validated.concurrency > validated.max_concurrency || !Array.isArray(validated.order) || !Array.isArray(validated.waves) || !Array.isArray(validated.packages) || validated.order.length < 1 || validated.order.length !== validated.packages.length || !validated.order.every((id, i) => typeof id === 'string' && validated.packages[i]?.id === id) || !validated.packages.every(p => plain(p) && ['direct', 'worker'].includes(p.mode) && Number.isSafeInteger(p.index) && p.index >= 0 && Number.isSafeInteger(p.wave) && p.wave >= 0 && Array.isArray(p.depends_on) && p.depends_on.every(id => typeof id === 'string' && validated.order.includes(id))) || !validated.waves.every(w => Array.isArray(w) && w.length > 0) || validated.waves.flat().length !== validated.order.length || new Set(validated.waves.flat()).size !== validated.order.length || !validated.order.every(id => validated.waves.flat().includes(id))) throw new PlannerError('INVALID_INPUT', 'Invalid validated plan');
  const byId = new Map(validated.packages.map(p => [p.id, p]));
  if (byId.size !== validated.order.length || new Set(validated.packages.map(p => p.index)).size !== validated.order.length || validated.order.some((id, i) => byId.get(id).depends_on.some(dep => validated.order.indexOf(dep) >= i)) || validated.waves.some((wave, i) => wave.some(id => byId.get(id)?.wave !== i)) || validated.packages.some(p => p.wave !== (p.depends_on.length ? 1 + Math.max(...p.depends_on.map(id => byId.get(id).wave)) : 0))) throw new PlannerError('INVALID_INPUT', 'Inconsistent validated plan');
  if (Object.entries(statuses).some(([id, value]) => !byId.has(id) || !PACKAGE_STATUSES.includes(value))) throw new PlannerError('INVALID_INPUT', 'Invalid statuses');
  const status = id => (Object.hasOwn(statuses, id) ? statuses[id] : 'PENDING'); // P4-B (R2-F15): inherited names such as toString must not count as statuses
  const ancestor = (id, seen = new Set()) => { for (const dep of byId.get(id).depends_on) if (!seen.has(dep)) { seen.add(dep); ancestor(dep, seen); } return seen; };
  const result = { ok: true, start: [], direct_ready: [], waiting: [], blocked: [], running: [], done: [], failed: [], cancelled: [], uncertain: [], free_slots: 0, complete: false, stuck: false };
  const occupied = validated.packages.filter(p => p.mode === 'worker' && ['RUNNING', 'UNCERTAIN'].includes(status(p.id))).length;
  result.free_slots = Math.max(0, validated.concurrency - occupied);
  for (const p of validated.packages) {
    const s = status(p.id);
    if (s !== 'PENDING') { result[s.toLowerCase()].push(p.id); continue; }
    const because = sorted([...ancestor(p.id)].filter(id => ['FAILED', 'CANCELLED', 'UNCERTAIN'].includes(status(id))));
    if (because.length) result.blocked.push({ id: p.id, because });
    else if (p.depends_on.some(id => status(id) !== 'DONE')) result.waiting.push(p.id);
    else if (p.mode === 'direct') result.direct_ready.push(p.id);
    else if (result.start.length < result.free_slots) result.start.push(p.id);
  }
  result.complete = result.done.length === validated.order.length;
  result.stuck = result.running.length === 0 && result.start.length === 0 && result.direct_ready.length === 0 && !result.complete;
  return result;
}
