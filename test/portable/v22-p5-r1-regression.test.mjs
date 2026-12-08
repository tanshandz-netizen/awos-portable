// P5-A-R1 regression tests (LEAD_AUTHORED). Copy of the Lead hidden acceptance tests that were written from
// archived record P5-A-R1/task-spec.md BEFORE any implementation (original: acceptance-basis/hidden-rem.test.mjs, hash in acceptance-basis.json).
// Paths are relative to the project root: run with `node --test test/*.test.mjs` from the root.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const R = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const flow = await import(pathToFileURL(path.join(R, 'core/v22-flow.mjs')).href);
const ledger = await import(pathToFileURL(path.join(R, 'core/v22-ledger.mjs')).href);
const { CHECK_CODES, CHECK_SET_VERSION, CONSISTENCY_CODES, ALL_CHECK_CODES, CHECK_SEVERITY, checkConsistency, combineResults, buildPreflightRecord, verifyPreflightRecord, FlowError } = flow;
const H = 'a'.repeat(64);

// ---------- S1 ----------
test('S1 constants', () => {
  assert.equal(CHECK_SET_VERSION, 3); // M2-T02: was 2
  assert.deepEqual([...CONSISTENCY_CODES], ['PARENT_CHILD_NOT_LISTED', 'DISPATCH_ATTEMPTS_EXCEEDED', 'ORDER_HEADER_MISMATCH', 'SOFT_LIMIT_MISMATCH', 'READ_SCOPE_MISMATCH', 'WRITE_PATH_MISMATCH', 'ORDER_PATH_OUTSIDE_SCOPE', 'PROJECT_DIR_MISMATCH', 'BASIS_SPEC_HASH_MISMATCH']);
  assert.equal(CHECK_CODES.length, 21);
  assert.deepEqual([...ALL_CHECK_CODES], [...CHECK_CODES, ...CONSISTENCY_CODES, 'PROVIDER_INSTANCE_MISMATCH']); // M2-T02: the original 30 plus the mandatory Provider check
  assert.equal(ALL_CHECK_CODES.length, 31);
  for (const x of [CONSISTENCY_CODES, ALL_CHECK_CODES, CHECK_SEVERITY]) assert.ok(Object.isFrozen(x));
  assert.deepEqual(Object.keys(CHECK_SEVERITY).sort(), [...ALL_CHECK_CODES].sort());
  assert.deepEqual(ALL_CHECK_CODES.filter(c => CHECK_SEVERITY[c] === 'WARN'), ['BASIS_USES_WORKER_HELPERS']);
  assert.ok(ALL_CHECK_CODES.every(c => ['BLOCK', 'WARN'].includes(CHECK_SEVERITY[c])));
});
const ctx = { task_id: 'AWOS-X-1', attempt: 1, as_of_utc: '2026-12-06T21:00:00Z', ledger_version: 1, task_spec_sha256: H, payload_sha256: H };
const exp = { task_id: 'AWOS-X-1', attempt: 1, ledger_version: 1, task_spec_sha256: H, payload_sha256: H, now: '2026-12-06T21:01:00Z' };
const good = () => ({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] });
const warn = () => ({ ok: true, findings: [{ code: 'BASIS_USES_WORKER_HELPERS', severity: 'WARN', detail: 'x' }], passed: ALL_CHECK_CODES.filter(c => c !== 'BASIS_USES_WORKER_HELPERS') });
const verify = (r, patch = {}) => { const rec = { ...buildPreflightRecord(r, ctx), ...patch }; return verifyPreflightRecord(rec, exp); };
test('S1 record key set and version', () => {
  assert.deepEqual(Object.keys(buildPreflightRecord(good(), ctx)), ['schema', 'check_set_version', 'task_id', 'attempt', 'as_of_utc', 'ledger_version', 'task_spec_sha256', 'payload_sha256', 'result']);
  assert.equal(buildPreflightRecord(good(), ctx).check_set_version, 3); // M2-T02: was 2
});
test('S1 genuine records are accepted', () => {
  assert.deepEqual(verify(good()), { ok: true, reasons: [] });
  assert.deepEqual(verify(warn()), { ok: true, reasons: [] });
});
const reject = (name, result, reason, patch) => test(`S1 rejects ${name}`, () => { const v = verify(result, patch); assert.equal(v.ok, false); assert.ok(v.reasons.includes(reason), JSON.stringify(v)); });
reject('a duplicated passed entry', { ...good(), passed: [...ALL_CHECK_CODES, ALL_CHECK_CODES[0]] }, 'PASSED_INVALID');
reject('an unknown passed entry', { ...good(), passed: [...ALL_CHECK_CODES, 'NOT_A_CHECK'] }, 'PASSED_INVALID');
reject('an unknown WARN finding', { ok: true, findings: [{ code: 'NOT_A_CHECK', severity: 'WARN', detail: 'x' }], passed: [...ALL_CHECK_CODES] }, 'FINDING_INVALID');
reject('WARN for a BLOCK-class code', { ok: true, findings: [{ code: 'ROUTER_TARGET_MISMATCH', severity: 'WARN', detail: 'x' }], passed: ALL_CHECK_CODES.filter(c => c !== 'ROUTER_TARGET_MISMATCH') }, 'FINDING_INVALID');
reject('BLOCK for the WARN-class code', { ok: false, findings: [{ code: 'BASIS_USES_WORKER_HELPERS', severity: 'BLOCK', detail: 'x' }], passed: ALL_CHECK_CODES.filter(c => c !== 'BASIS_USES_WORKER_HELPERS') }, 'FINDING_INVALID');
reject('a repeated finding code', { ok: true, findings: [warn().findings[0], warn().findings[0]], passed: warn().passed }, 'FINDING_INVALID');
reject('a finding with an extra key', { ok: true, findings: [{ ...warn().findings[0], extra: 1 }], passed: warn().passed }, 'FINDING_INVALID');
reject('a finding that is not an object', { ok: true, findings: ['BASIS_USES_WORKER_HELPERS'], passed: warn().passed }, 'FINDING_INVALID');
reject('a code that is both passed and a finding', { ok: true, findings: [warn().findings[0]], passed: [...ALL_CHECK_CODES] }, 'OUTCOME_CONFLICT');
reject('a missing check', { ...good(), passed: ALL_CHECK_CODES.slice(1) }, 'CHECKS_NOT_ALL_RUN');
reject('only the 21 old checks', { ...good(), passed: [...CHECK_CODES] }, 'CHECKS_NOT_ALL_RUN');
reject('ok true with a BLOCK finding', { ok: true, findings: [{ code: 'PLAN_NOT_OK', severity: 'BLOCK', detail: 'x' }], passed: ALL_CHECK_CODES.filter(c => c !== 'PLAN_NOT_OK') }, 'RESULT_NOT_OK');
reject('ok false', { ok: false, findings: [], passed: [...ALL_CHECK_CODES] }, 'RESULT_NOT_OK');
test('S1 an old-version record is rejected even if everything else is valid', () => {
  const rec = buildPreflightRecord(good(), ctx); rec.check_set_version = 1;
  const v1 = verifyPreflightRecord(rec, exp); assert.equal(v1.ok, false); assert.ok(v1.reasons.includes('CHECK_SET_VERSION_MISMATCH'));
  const old = { ...buildPreflightRecord(good(), ctx) }; delete old.check_set_version;
  const v2 = verifyPreflightRecord(old, exp); assert.equal(v2.ok, false); assert.ok(v2.reasons.includes('BAD_KEYS')); assert.ok(v2.reasons.includes('CHECK_SET_VERSION_MISMATCH'));
});
test('S1 existing binding rules still apply', () => {
  for (const [patch, reason] of [[{ task_id: 'AWOS-OTHER' }, 'TASK_ID_MISMATCH'], [{ ledger_version: 2 }, 'LEDGER_VERSION_MISMATCH'], [{ payload_sha256: 'b'.repeat(64) }, 'PAYLOAD_HASH_MISMATCH'], [{ task_spec_sha256: 'b'.repeat(64) }, 'TASK_SPEC_HASH_MISMATCH'], [{ as_of_utc: '2026-12-06T20:00:00Z' }, 'STALE'], [{ as_of_utc: '2026-12-06T21:02:00Z' }, 'FROM_THE_FUTURE']]) assert.ok(verify(good(), patch).reasons.includes(reason), reason);
});
test('S1 combineResults', () => {
  const a = { ok: true, findings: [], passed: ['A'] }, b = { ok: false, findings: [{ code: 'B', severity: 'BLOCK', detail: 'x' }], passed: ['C'] };
  assert.deepEqual(combineResults(a, b), { ok: false, findings: b.findings, passed: ['A', 'C'] });
  assert.deepEqual(combineResults(a, a), { ok: true, findings: [], passed: ['A', 'A'] });
  assert.throws(() => combineResults(null, a), e => e instanceof FlowError && e.code === 'INVALID_INPUT');
  assert.throws(() => combineResults(a, { ok: true }), e => e instanceof FlowError);
});

// ---------- S2 ----------
const readLine = 'AGENTS.md, docs/, src/, state/communication/AWOS-X-1/, state/communication/P/authorization.json (and the git history).';
const order = (over = {}) => `# AWOS-X-1 task order: t

Task id: AWOS-X-1 (attempt 1). Own authorization id: AUTH-AWOS-X-1-001, issued under the parent authorization AUTH-P-001.
Issued by the Claude Lead thread T1 for the project /project/example.
Worker: Codex gpt-6.2-astra, reasoning xhigh, runtimeMode auto-accept-edits (chosen by the router). Soft time limit: 45 minutes.

## 0. Verify
Read allowlist for this verification: state/communication/ZZZ-HEADER-ONLY/task.json.

## 1. Allowed writes (nothing else, ever)
- state/communication/AWOS-X-1/review-report.md
- state/communication/AWOS-X-1/scratch/ce-01.mjs
You may read, read-only: ${readLine}
Do NOT open state/communication/OTHER/ or .awos-pilot/secret/ at all. Never read state/communication/FORBIDDEN/x.md.
Use the file state/communication/AWOS-X-1/scratch/ce-01.mjs; the parent record is state/communication/P/authorization.json.
`.replace(/__/g, '__');
const input = () => ({
  task_id: 'AWOS-X-1', order_text: order(),
  parent: { authorization_id: 'AUTH-P-001', children: { 'AWOS-X-1': 'AUTH-AWOS-X-1-001' }, dispatch_accounting: { authorized_objectives: 1, authorized_dispatch_attempts: 3, actual_dispatch_attempts: 2 } },
  child: { task_id: 'AWOS-X-1', authorization_id: 'AUTH-AWOS-X-1-001', parent_authorization_id: 'AUTH-P-001', scope: { model: 'gpt-6.2-astra', reasoning_effort: 'xhigh', runtime_mode: 'auto-accept-edits', soft_timeout_minutes: 45, project_dir: '/project/example', work_read_scope: [readLine], write_paths: ['state/communication/AWOS-X-1/review-report.md', 'state/communication/AWOS-X-1/scratch/ce-01.mjs'], read_allowlist: ['AGENTS.md', 'state/communication/AWOS-X-1/task.json'] } },
  task_record: { task_id: 'AWOS-X-1', target: { model: 'gpt-6.2-astra', reasoning_effort: 'xhigh' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['state/communication/AWOS-X-1/review-report.md', 'state/communication/AWOS-X-1/scratch/ce-01.mjs'], soft_timeout_minutes: 45, payload_sha256: H },
  basis: { spec_sha256: H },
});
const mut = fn => { const d = input(); fn(d); return d; };
test('S2 a consistent input passes all nine checks', () => {
  const r = checkConsistency(input());
  assert.equal(r.ok, true); assert.deepEqual(r.findings, []); assert.deepEqual(r.passed, [...CONSISTENCY_CODES]);
});
const cases = [
  ['PARENT_CHILD_NOT_LISTED', d => { d.parent.children = {}; }],
  ['PARENT_CHILD_NOT_LISTED', d => { d.parent.children['AWOS-X-1'] = 'AUTH-OTHER'; }],
  ['PARENT_CHILD_NOT_LISTED', d => { d.child.parent_authorization_id = 'AUTH-ELSE'; }],
  ['PARENT_CHILD_NOT_LISTED', d => { d.task_record.task_id = 'AWOS-X-2'; }],
  ['DISPATCH_ATTEMPTS_EXCEEDED', d => { d.parent.dispatch_accounting.actual_dispatch_attempts = 3; }],
  ['DISPATCH_ATTEMPTS_EXCEEDED', d => { d.parent.dispatch_accounting.authorized_objectives = 0; }],
  ['ORDER_HEADER_MISMATCH', d => { d.order_text = d.order_text.replace('Task id: AWOS-X-1 (attempt', 'Task id: AWOS-X-9 (attempt'); }],
  ['ORDER_HEADER_MISMATCH', d => { d.order_text = d.order_text.replace('AUTH-AWOS-X-1-001', 'AUTH-AWOS-X-1-002'); }],
  ['ORDER_HEADER_MISMATCH', d => { d.order_text = d.order_text.replace('AUTH-P-001', 'AUTH-P-002'); }],
  ['ORDER_HEADER_MISMATCH', d => { d.order_text = d.order_text.replace('reasoning xhigh', 'reasoning high'); }],
  ['ORDER_HEADER_MISMATCH', d => { d.child.scope.runtime_mode = 'approval-required'; }],
  ['SOFT_LIMIT_MISMATCH', d => { d.task_record.soft_timeout_minutes = 40; }],
  ['SOFT_LIMIT_MISMATCH', d => { d.order_text = d.order_text.replace('45 minutes', '60 minutes'); }],
  ['READ_SCOPE_MISMATCH', d => { d.child.scope.work_read_scope = [readLine + ' extra']; }],
  ['READ_SCOPE_MISMATCH', d => { d.child.scope.work_read_scope = [readLine, 'second']; }],
  ['READ_SCOPE_MISMATCH', d => { d.order_text = d.order_text.replace('You may read, read-only:', 'You may read:'); }],
  ['WRITE_PATH_MISMATCH', d => { d.task_record.allowed_paths = [d.task_record.allowed_paths[0]]; }],
  ['WRITE_PATH_MISMATCH', d => { d.child.scope.write_paths = [...d.child.scope.write_paths, 'src/extra.mjs']; }],
  ['WRITE_PATH_MISMATCH', d => { d.order_text = d.order_text.replace('- state/communication/AWOS-X-1/scratch/ce-01.mjs\n', '- state/communication/AWOS-X-1/scratch/ce-02.mjs\n'); }],
  ['WRITE_PATH_MISMATCH', d => { d.task_record.allowed_paths = [d.task_record.allowed_paths[0], d.task_record.allowed_paths[0]]; }],
  ['ORDER_PATH_OUTSIDE_SCOPE', d => { d.order_text += 'Also read state/communication/AWOS-Y-9/review-report.md for the spec.\n'; }],
  ['ORDER_PATH_OUTSIDE_SCOPE', d => { d.order_text += 'The notes are in .awos-pilot/AWOS-Z/task.json.\n'; }],
  ['PROJECT_DIR_MISMATCH', d => { d.child.scope.project_dir = '/project/other'; }],
  ['PROJECT_DIR_MISMATCH', d => { d.order_text = d.order_text.replace(/^Issued by .*$/m, 'Issued by the Lead.'); }],
  ['BASIS_SPEC_HASH_MISMATCH', d => { d.basis.spec_sha256 = 'b'.repeat(64); }],
];
for (const [code, fn] of cases) test(`S2 ${code}: ${fn.toString().slice(0, 70)}`, () => {
  const r = checkConsistency(mut(fn));
  assert.deepEqual(r.findings.map(f => f.code), [code]);
  assert.equal(r.findings[0].severity, 'BLOCK'); assert.equal(r.ok, false);
  assert.ok(!r.passed.includes(code)); assert.equal(r.passed.length, 8);
});
test('S2 sentences with do-not/never wording and header/section 0 paths are exempt', () => {
  assert.equal(checkConsistency(input()).ok, true); // the order contains FORBIDDEN, OTHER, secret and ZZZ-HEADER-ONLY paths in exempt places
});
test('S2 a path that is a directory prefix of an allowed item or has an allowed prefix passes', () => {
  const d = mut(d => { d.order_text += 'Look at state/communication/AWOS-X-1/scratch/ce-01.mjs and state/communication/AWOS-X-1/ now.\n'; });
  assert.equal(checkConsistency(d).ok, true);
});
test('S2 null basis skips only the basis hash check', () => {
  const r = checkConsistency(mut(d => { d.basis = null; }));
  assert.equal(r.ok, true); assert.deepEqual(r.passed, CONSISTENCY_CODES.slice(0, 8)); assert.deepEqual(r.findings, []);
});
test('S2 strict input shape and purity', async () => {
  for (const fn of [d => { delete d.parent; }, d => { d.extra = 1; }, d => { d.parent.dispatch_accounting.extra = 1; }, d => { delete d.child.scope.project_dir; }, d => { d.child.scope.write_paths = 'x'; }, d => { d.task_record.soft_timeout_minutes = '45'; }, d => { d.order_text = 5; }, d => { delete d.parent.dispatch_accounting; }])
    assert.throws(() => checkConsistency(mut(fn)), e => e instanceof FlowError && e.code === 'INVALID_INPUT');
  const d = input(), before = JSON.stringify(d); checkConsistency(d); assert.equal(JSON.stringify(d), before);
  const src = await fsp.readFile(path.join(R, 'core/v22-flow.mjs'), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m); for (const f of ['node:', 'process.', 'Date.now', 'new Date(', 'Math.random', 'fetch(']) assert.ok(!src.includes(f), f);
});
test('S2 producer and verifier agree: a combined all-pass result is accepted, any BLOCK is rejected', () => {
  const base = { ok: true, findings: [], passed: [...CHECK_CODES] };
  const provider = { ok: true, findings: [], passed: ['PROVIDER_INSTANCE_MISMATCH'] }; // M2-T02: the third part of the combined result
  assert.deepEqual(verify(combineResults(combineResults(base, checkConsistency(input())), provider)), { ok: true, reasons: [] });
  const bad = combineResults(base, checkConsistency(mut(d => { d.child.scope.project_dir = '/x'; })));
  assert.equal(verify(bad).ok, false);
  const nullBasis = combineResults(base, checkConsistency(mut(d => { d.basis = null; })));
  assert.ok(verify(nullBasis).reasons.includes('CHECKS_NOT_ALL_RUN'));
});

// ---------- S4 ----------
const LC = { task_id: 'AWOS-S4-1', attempt: 1, authorization_id: 'AUTH-S4', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ['works'], stop_conditions: ['stop'], payload: 'body', created_utc: '2026-12-06T10:00:00Z' };
function recordingFs(opts = {}) {
  const log = [];
  return { log, fs: { open: async (p, flags) => {
    const h = await fsp.open(p, flags);
    return { writeFile: (...a) => h.writeFile(...a), close: () => h.close(), sync: async () => {
      if (flags === 'r') { log.push(p); const hit = (opts.fail ?? []).find(f => p.endsWith(f.suffix)); if (hit) throw Object.assign(new Error('x'), { code: hit.code }); }
      return h.sync(); } };
  } } };
}
async function tmp(t) { const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'awos-r1-')); t.after(() => fsp.rm(d, { recursive: true, force: true })); return d; }
test('S4 multi-level creation syncs every changed directory in order and reports OK', async t => {
  const root = await tmp(t); const base = path.join(root, 'a', 'b');
  const { log, fs } = recordingFs();
  const rec = ledger.createTaskRecord(LC);
  const res = await ledger.writeTaskRecord(base, rec, { fs });
  assert.deepEqual(log.map(p => path.relative(root, p)), ['', 'a', path.join('a', 'b'), path.join('a', 'b', 'AWOS-S4-1')]);
  assert.deepEqual(res.durability, { file_sync: 'OK', dir_sync: 'OK' });
});
for (const code of ['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']) for (const suffix of ['', 'a', 'a/b', 'a/b/AWOS-S4-1']) {
  test(`S4 ${code} on the sync of ${suffix || 'the base parent'} gives UNSUPPORTED`, async t => {
    const root = await tmp(t); const base = path.join(root, 'a', 'b');
    const target = suffix === '' ? path.basename(root) : suffix;
    const { fs } = recordingFs({ fail: [{ suffix: target, code }] });
    const res = await ledger.writeTaskRecord(base, ledger.createTaskRecord(LC), { fs });
    assert.equal(res.durability.dir_sync, 'UNSUPPORTED');
  });
}
test('S4 a real I/O error on an intermediate level before publication is IO_ERROR NOT_PUBLISHED and leaves no record', async t => {
  const root = await tmp(t); const base = path.join(root, 'a', 'b');
  const { fs } = recordingFs({ fail: [{ suffix: 'a', code: 'EIO' }] });
  await assert.rejects(ledger.writeTaskRecord(base, ledger.createTaskRecord(LC), { fs }), e => e.code === 'IO_ERROR' && e.detail?.outcome === 'NOT_PUBLISHED');
  await assert.rejects(fsp.readFile(path.join(base, 'AWOS-S4-1', 'task.json')), { code: 'ENOENT' });
});
test('S4 a real I/O error on the destination sync after publication is PUBLISHED_NOT_DURABLE', async t => {
  const root = await tmp(t); const base = path.join(root, 'a', 'b');
  let seen = 0; const { fs } = recordingFs();
  const wrapped = { open: async (p, flags) => { const h = await fs.open(p, flags); return { ...h, sync: async () => { if (flags === 'r' && p.endsWith('AWOS-S4-1')) throw Object.assign(new Error('x'), { code: 'EIO' }); return h.sync(); } }; } };
  await assert.rejects(ledger.writeTaskRecord(base, ledger.createTaskRecord(LC), { fs: wrapped }), e => e.code === 'IO_ERROR' && e.detail?.outcome === 'PUBLISHED_NOT_DURABLE');
  void seen;
});
test('S4 single-level creation and an existing directory behave as before', async t => {
  const root = await tmp(t);
  const one = recordingFs(); await ledger.writeTaskRecord(root, ledger.createTaskRecord(LC), { fs: one.fs });
  assert.deepEqual(one.log.map(p => path.relative(root, p)), ['', 'AWOS-S4-1']);
  const two = recordingFs(); const res = await ledger.persistTransition(root, 'AWOS-S4-1', 1, 1, 'DELIVERING', {}, { now: '2026-12-06T10:00:00Z', fs: two.fs });
  // PKG-5 Phase C (D4): the transitions directory now exists from record creation, so the first delivery syncs only that existing directory (its parent was synchronised when it was created).
  assert.deepEqual(two.log.map(p => path.relative(root, p)), [path.join('AWOS-S4-1', 'task.transitions')]);
  assert.deepEqual(res.durability, { file_sync: 'OK', dir_sync: 'OK' });
});
