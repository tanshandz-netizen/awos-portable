// P4-B regression tests (LEAD_AUTHORED). Each test reproduces a defect reported by the independent Reviewers
// (archived record P4-R1B and -R2B review-report.md) and is derived from the ORIGINAL order of the module,
// not from the implementation. Expected behaviour first; these failed before the fixes (see ADR-033).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { classifyOutcome } from '../../core/v22-failure.mjs';
import { decideFollowUp } from '../../core/v22-fallback.mjs';
import { route } from '../../core/v22-router.mjs';
import { buildDispatchEvidence } from '../../core/v22-evidence.mjs';
import { validatePlan, nextActions } from '../../core/v22-planner.mjs';
import { createTaskRecord, writeTaskRecord, persistTransition } from '../../core/v22-ledger.mjs';
import { ALL_CHECK_CODES, buildPreflightRecord, verifyPreflightRecord } from '../../core/v22-flow.mjs';

const project = fileURLToPath(new URL('../..', import.meta.url));
const H = 'a'.repeat(64);

// ---- R2-F01 (P0): FC says stop, FB must not clear it ----
const facts = (patch = {}) => ({ host_status: 'completed', summary: JSON.stringify({ error: 'Local checks failed' }), files_written: 1, out_of_scope_paths: [],
  requested_model: 'example', executed_model: 'example', upstream_status: null, receipt_recorded: true, retry_limit: 0, dispatch_count: 1, max_dispatches: 1,
  previous_execution_confirmed_not_started: false, ...patch });
const advise = (patch, gates = {}) => {
  const classification = classifyOutcome(facts(patch));
  const output = decideFollowUp({ classification, task: { model: 'example', reasoning_effort: 'low', escalation_chain: [], single_worker_possible: false },
    evidence: { acceptance_passed: null, defect_kind: 'NONE', records_diagnosed: false },
    gates: { cost_change_needed: false, permission_change_needed: false, stop_gate_involved: false, ...gates } });
  return { classification, output };
};
for (const [label, patch] of [['refusal with writes', {}], ['authorization refusal with writes', { summary: JSON.stringify({ error: 'Authorization expired' }) }], ['model mismatch with writes', { executed_model: 'other-model' }]]) {
  test(`FB keeps the FC stop: ${label}`, () => {
    const { classification, output } = advise(patch);
    assert.equal(classification.stop_further_dispatch, true);
    assert.equal(output.stop_further_dispatch, true);
    assert.equal(output.advisory_only, true); assert.equal(output.auto_action, false);
  });
}
test('FB: a cost hold lists no retry step (R2-F02)', () => {
  const { output } = advise({ host_status: 'failed', files_written: 0, retry_limit: 1, max_dispatches: 2, previous_execution_confirmed_not_started: true }, { cost_change_needed: true });
  assert.equal(output.retry_allowed, false);
  assert.ok(!output.next_steps.includes('RETRY_ONCE_AS_PRE_AUTHORIZED'));
  assert.ok(output.owner_decisions.includes('COST'));
});
test('FB: the uncertain-state recommendation does not call a writing ledger command read-only (R2-F27)', () => {
  const { output } = advise({ host_status: 'unknown', files_written: null });
  if (output.decision === 'RECONCILE_FIRST') assert.ok(!output.next_steps.includes('LEDGER_RECOVER_READ_ONLY') && output.next_steps.includes('DECIDE_LEDGER_RECOVER_SEPARATELY'));
});

// ---- R2-F09: a supplied but invalid effort ceiling must be rejected, an omitted one defaulted ----
const catalog = JSON.parse(await readFile(new URL('fixtures/router/catalog.json', import.meta.url)));
const providers = JSON.parse(await readFile(new URL('fixtures/router/providers.json', import.meta.url)));
const auth = (patch = {}) => ({ providers: ['example-worker'], models: ['luna', 'sol', 'astra'], max_effort: 'xhigh', runtime_modes: ['approval-required', 'auto-accept-edits'], valid_until_utc: '2026-12-31T00:00:00Z', max_concurrency: 1, ...patch });
const req = { task_id: 'AWOS-T', difficulty: 'routine', risk: 'low', size: 'small', dependencies: 'none', acceptance: 'mechanical', needs_write: false };
const routeWith = a => route(req, { catalog: structuredClone(catalog), providers: structuredClone(providers), authorization: a, now: '2026-12-05T23:40:00Z', active_dispatches: 0, ledger_state: null });
test('router: max_effort null is INVALID_INPUT (R2-F09)', () => assert.throws(() => routeWith(auth({ max_effort: null })), e => e.code === 'INVALID_INPUT'));
test('router: an omitted max_effort still routes with the default', () => { const a = auth(); delete a.max_effort; assert.equal(routeWith(a).ok, true); });

// ---- R2-F10: EV-1 must keep every supplied deliverable path, including __proto__ ----
test('EV-1 keeps a deliverable named __proto__ (R2-F10)', () => {
  const hashes = Object.create(null);
  for (const p of ['src/a.mjs', '__proto__']) Object.defineProperty(hashes, p, { value: H, enumerable: true, configurable: true, writable: true });
  const out = buildDispatchEvidence({
    ledger_state: { task_id: 'AWOS-X-1', attempt: 1, status: 'ACCEPTED', version: 5, dispatch_count: 1, tip_sha256: H },
    steps: [{ command: 'create', result: 'ok' }, { command: 'receipt --expected-version 3', result: 'ok' }, { command: 'verdict --accepted --expected-version 4', result: 'ok' }], receipt_sha256: H, review_sha256: H,
    host_ids: { taskId: 'node:t', childThreadId: 'thread:t', childRunId: 'run:t' },
    router_live_run: { tool: 'router', evidence: 'router.json', runs: 1, first_result: 'a', final_result: 'a', dispatched_with: 'a' },
    timing: { requested: '2026-12-06T10:00:00.000Z', completed: '2026-12-06T10:01:00.000Z' },
    deliverable_sha256_final: hashes,
    retry_statistics: { in_task_active_retries: 0, extra_authorized_followup_attempts: 0, cumulative_dispatches_for_this_development_task: 1, final_task_achieved: true },
  });
  const round = JSON.parse(JSON.stringify(out));
  assert.equal(Object.keys(round.deliverable_sha256_final).length, 2);
  assert.ok(Object.getOwnPropertyNames(round.deliverable_sha256_final).includes('__proto__'));
});

// ---- R2-F15 / R2-F16: planner ----
const pk = (id, extra = {}) => ({ id, title: id, mode: 'worker', task_id: `AWOS-${id}`, deliverable: 'd', acceptance: ['a'], depends_on: [], writes: [`src/${id}.mjs`], reads: [], judgement: { difficulty: 'routine', risk: 'low', size: 'small', dependencies: 'none', acceptance: 'tests', needs_write: true }, ...extra });
test('planner: package ids that match Object.prototype names schedule normally (R2-F15)', () => {
  const v = validatePlan({ plan_id: 'PLAN-X', goal: 'g', concurrency: 2, packages: [pk('toString'), pk('valueOf')] }, { max_concurrency: 2 });
  assert.equal(v.ok, true);
  const n = nextActions(v.plan, {});
  assert.deepEqual([...n.start].sort(), ['toString', 'valueOf']);
});
test('planner: a snapshot whose concurrency exceeds its own maximum is rejected (R2-F16)', () => {
  const v = validatePlan({ plan_id: 'PLAN-X', goal: 'g', concurrency: 1, packages: [pk('a')] }, { max_concurrency: 1 });
  const plan = structuredClone(v.plan); plan.concurrency = 2;
  assert.throws(() => nextActions(plan, {}), e => e.code === 'INVALID_INPUT');
});

// ---- R1-F07 (P0): a required parent directory sync that returns UNSUPPORTED must not be reported as OK ----
test('ledger: parent-directory sync ENOTSUP is reported as UNSUPPORTED (R1-F07)', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'awos-p4-')); t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const record = createTaskRecord({ task_id: 'AWOS-P4-001', attempt: 1, authorization_id: 'AUTH-P4-001', target: { provider_instance: 'example-worker', model: 'gpt-6-sol', reasoning_effort: 'high' },
    runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ['works'], stop_conditions: ['stop'], payload: 'body', created_utc: '2026-12-05T22:00:00Z', authorization_valid_until_utc: '2030-01-01T00:00:00Z' }); // PKG-4: delivery needs a finite validity
  await writeTaskRecord(root, record);
  const injected = { open: async (p, flags) => { const h = await fsp.open(p, flags);
    // PKG-5 Phase C (D4): the transitions directory exists from record creation, so the directory sync that remains (and must never be reported as OK when unsupported) is the directory's own.
    const isParentOfTransitions = flags === 'r' && path.basename(p) === 'task.transitions';
    return { writeFile: (...a) => h.writeFile(...a), close: () => h.close(), sync: async () => { if (isParentOfTransitions) throw Object.assign(new Error('x'), { code: 'ENOTSUP' }); return h.sync(); } }; } };
  const result = await persistTransition(root, 'AWOS-P4-001', 1, 1, 'DELIVERING', {}, { now: '2026-12-05T22:00:00Z', fs: injected });
  assert.equal(result.durability.dir_sync, 'UNSUPPORTED');
});

// ---- R1-F01 (P0): deliver requires a valid, current preflight record bound to this task and ledger version ----
const ledgerCli = path.join(project, 'cli/commands/v22-ledger-cli.mjs');
async function ledgerCase(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'awos-p4-cli-')); t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const input = { task_id: 'AWOS-P4-CLI', attempt: 1, authorization_id: 'AUTH-P4-CLI', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'example-worker', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits',
    allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ['works'], stop_conditions: ['stop'], payload: 'task body', created_utc: '2026-12-05T22:00:00Z' };
  await fsp.writeFile(path.join(dir, 'in.json'), JSON.stringify(input));
  const created = run(dir, 'create', ['--input', path.join(dir, 'in.json')]);
  assert.equal(created.body.ok, true);
  // PKG-5 Phase C (D1/D2): deliver re-judges the router and child authorization files at the system clock, so the case writes both and exposes their bindings.
  const child = path.join(dir, 'AWOS-P4-CLI', 'authorization.json'), router = path.join(dir, 'router-authorization.json');
  await fsp.writeFile(child, '{"authorization_id":"AUTH-P4-CLI"}\n'); await fsp.writeFile(router, `${JSON.stringify({ providers: ['codex'], valid_until_utc: '2030-12-31T00:00:00Z' })}\n`);
  const sha = b => createHash('sha256').update(b).digest('hex');
  return { dir, spec: created.body.task_spec_sha256, payload: created.body.payload_sha256, router, bound: { router_authorization_sha256: sha(await fsp.readFile(router)), child_authorization_sha256: sha(await fsp.readFile(child)), effective_valid_until_utc: '2030-01-01T00:00:00Z' } };
}
function run(dir, command, args) { const p = spawnSync(process.execPath, [ledgerCli, command, '--base', dir, ...args], { encoding: 'utf8' }); return { exit: p.status, body: JSON.parse(p.stdout.trim().split('\n').at(-1)) }; }
const goodResult = () => ({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] });
const realIso = (secondsAgo = 60) => new Date(Date.now() - secondsAgo * 1000).toISOString();
const record = (c, patch = {}) => ({ ...buildPreflightRecord(goodResult(), { task_id: 'AWOS-P4-CLI', attempt: 1, as_of_utc: realIso(60), ledger_version: 1, task_spec_sha256: c.spec, payload_sha256: c.payload, ...c.bound }), ...patch });
const deliverArgs = (c, extra = []) => ['--task', 'AWOS-P4-CLI', '--attempt', '1', '--expected-version', '1', '--observed-runtime-mode', 'auto-accept-edits', '--router-authorization-file', c.router, ...extra];
test('ledger deliver without a preflight record is refused and writes nothing (R1-F01)', async t => {
  const c = await ledgerCase(t);
  const r = run(c.dir, 'deliver', deliverArgs(c));
  assert.equal(r.body.ok, false); assert.equal(r.body.code, 'PREFLIGHT_REQUIRED'); assert.equal(r.exit, 3);
  assert.equal(run(c.dir, 'status', ['--task', 'AWOS-P4-CLI', '--attempt', '1']).body.status, 'READY');
});
for (const [label, patch, reason] of [
  ['another task', { task_id: 'AWOS-OTHER' }, 'TASK_ID_MISMATCH'],
  ['a different ledger version', { ledger_version: 2 }, 'LEDGER_VERSION_MISMATCH'],
  ['a different order hash', { payload_sha256: 'b'.repeat(64) }, 'PAYLOAD_HASH_MISMATCH'],
  ['a stale record', { as_of_utc: '2026-12-05T20:00:00Z' }, 'STALE'],
  ['a failing result', { result: { ok: false, findings: [{ code: 'AUTH_SCOPE_MISMATCH', severity: 'BLOCK', detail: 'x' }], passed: ALL_CHECK_CODES.filter(c => c !== 'AUTH_SCOPE_MISMATCH') } }, 'RESULT_NOT_OK'],
  ['a record that ran fewer checks', { result: { ok: true, findings: [], passed: ALL_CHECK_CODES.slice(0, 5) } }, 'CHECKS_NOT_ALL_RUN'],
]) test(`ledger deliver refuses a preflight record with ${label} (R1-F01)`, async t => {
  const c = await ledgerCase(t); const file = path.join(c.dir, 'pf.json'); await fsp.writeFile(file, JSON.stringify(record(c, patch)));
  const r = run(c.dir, 'deliver', deliverArgs(c, ['--preflight', file]));
  assert.equal(r.body.ok, false); assert.equal(r.body.code, 'PREFLIGHT_INVALID'); assert.ok(r.body.reasons.includes(reason), JSON.stringify(r.body)); assert.equal(r.exit, 3);
  assert.equal(run(c.dir, 'status', ['--task', 'AWOS-P4-CLI', '--attempt', '1']).body.status, 'READY');
});
test('ledger deliver refuses an old check-set record without check_set_version even when it looks complete (P5-A-R1)', async t => {
  const c = await ledgerCase(t); const file = path.join(c.dir, 'pf.json'); const rec = record(c); delete rec.check_set_version; await fsp.writeFile(file, JSON.stringify(rec));
  const r = run(c.dir, 'deliver', deliverArgs(c, ['--preflight', file]));
  assert.equal(r.body.code, 'PREFLIGHT_INVALID'); assert.ok(r.body.reasons.includes('CHECK_SET_VERSION_MISMATCH')); assert.equal(r.exit, 3);
  assert.equal(run(c.dir, 'status', ['--task', 'AWOS-P4-CLI', '--attempt', '1']).body.status, 'READY');
});
test('ledger deliver accepts a valid current preflight record, also when wrapped in the flow CLI output line (R1-F01)', async t => {
  const c = await ledgerCase(t); const file = path.join(c.dir, 'pf.json'); await fsp.writeFile(file, JSON.stringify({ ok: true, command: 'preflight', record: record(c) }));
  const r = run(c.dir, 'deliver', deliverArgs(c, ['--preflight', file]));
  assert.equal(r.body.ok, true, JSON.stringify(r.body)); assert.equal(r.body.status, 'DELIVERING'); assert.match(r.body.preflight_sha256, /^[0-9a-f]{64}$/);
});
test('verifyPreflightRecord is pure and rejects a WARN-free record with a BLOCK finding', () => {
  const rec = buildPreflightRecord({ ok: true, findings: [{ code: 'BASIS_MISSING', severity: 'BLOCK', detail: 'x' }], passed: ALL_CHECK_CODES.filter(c => c !== 'BASIS_MISSING') }, { task_id: 'AWOS-P4-CLI', attempt: 1, as_of_utc: '2026-12-05T21:59:00Z', ledger_version: 1, task_spec_sha256: H, payload_sha256: H });
  const v = verifyPreflightRecord(rec, { task_id: 'AWOS-P4-CLI', attempt: 1, ledger_version: 1, task_spec_sha256: H, payload_sha256: H, now: '2026-12-05T22:00:00Z' });
  assert.equal(v.ok, false); assert.ok(v.reasons.includes('BLOCKING_FINDING'));
});
