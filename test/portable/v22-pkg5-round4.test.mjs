// PKG-5 Phase C ROUND 4 regression tests (Lead-implemented). R3-1 (recheck is diagnostic only), R3-2 (migrate refuses while dispatch evidence survives), R3-3 (exact parent identity).
// Written FIRST as failing reproductions of the Round 3 Reviewer's findings against the Round 3 candidate. Real CLIs, real files, real clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createBasis } from '../../core/v22-basis.mjs';
import { parseOrderHeader } from '../../core/v22-flow.mjs';

const flowCli = fileURLToPath(new URL('../../cli/commands/v22-flow-cli.mjs', import.meta.url));
const ledgerCli = fileURLToPath(new URL('../../cli/commands/v22-ledger-cli.mjs', import.meta.url));
const TASK = 'AWOS-PKG5C-TEST';
const H = 'c'.repeat(64);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const iso = (offsetSeconds = 0) => new Date(Date.now() + offsetSeconds * 1000).toISOString();
const put = (path, value) => writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function run(cli, ...args) { return runEnv(cli, {}, ...args); }
function runEnv(cli, extra, ...args) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...extra } });
  assert.equal(r.stderr, '', r.stderr);
  return { exit: r.status, body: JSON.parse(r.stdout.trim().split('\n').at(-1)) };
}
const hook = fileURLToPath(new URL('./fixtures/v22-pkg5-round3-hook.cjs', import.meta.url));
const sfx = (attempt, name, ext) => (attempt === 1 ? `${name}.${ext}` : `${name}.attempt-${attempt}.${ext}`);

// A complete preflight-able project. One environment can hold several attempts of the same task.
async function env(t, { routerUntil = '2030-12-31T00:00:00Z' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'awos-pkg5c-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'root'), base = join(dir, 'base'), taskDir = join(base, TASK);
  await mkdir(join(root, 'hidden'), { recursive: true }); await mkdir(taskDir, { recursive: true });
  const hiddenText = 'export const pass = true;\n';
  await put(join(root, 'hidden/check.mjs'), hiddenText);
  const e = { dir, root, base, taskDir, hiddenText, routerAuth: join(dir, 'router-authorization.json') };
  await put(e.routerAuth, { providers: ['codex'], models: ['luna', 'sol', 'astra'], max_effort: 'xhigh', runtime_modes: ['approval-required', 'auto-accept-edits'], max_concurrency: 2, valid_until_utc: routerUntil });
  await put(join(dir, 'plan.json'), { ok: true, plan: { packages: [{ id: 'P1', mode: 'worker', task_id: TASK }] } });
  await put(join(dir, 'judgement.json'), { task_id: TASK, recorded_utc: iso(-400), recorded_before_router_run: true });
  await put(join(dir, 'router.json'), { ok: true, decision: { task_id: TASK, primary: { provider: 'codex', model: 'gpt-6-sol', effort: 'high', runtime_mode: 'auto-accept-edits' } } });
  await put(join(dir, 'slots.json'), { capacity: 2, entries: [] });
  e.routerRun = iso(-300);
  return e;
}
// Creates the ledger record (real CLI) and every per-attempt file for one attempt.
async function attempt(e, n = 1, { ledgerUntil = '2030-01-01T00:00:00Z', maxDispatches, orderText } = {}) {
  const authId = `AUTH-CHILD-${n}`;
  const order = orderText ?? `Task id: ${TASK} (attempt ${n}). Own authorization id: ${authId}, issued under the parent authorization AUTH-PARENT.\nIssued by the Claude Lead thread T1 for the project /proj.\nWorker: Codex gpt-6-sol, reasoning high, runtimeMode auto-accept-edits (chosen by the router). Soft time limit: 40 minutes.\n\n## 1. Allowed writes (nothing else, ever)\n- src/a.mjs\nYou may read, read-only: AGENTS.md, src/\n`;
  const orderFile = join(e.dir, sfx(n, 'order', 'md')); await put(orderFile, order);
  const input = { task_id: TASK, attempt: n, authorization_id: authId, authorization_valid_until_utc: ledgerUntil, ...(maxDispatches ? { max_dispatches: maxDispatches } : {}), target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 40, acceptance: ['x'], stop_conditions: ['y'], payload: order, created_utc: iso(-600) };
  const inputFile = join(e.dir, sfx(n, 'input', 'json')); await put(inputFile, input);
  const created = run(ledgerCli, 'create', '--base', e.base, '--input', inputFile);
  if (created.exit !== 0) return { created };
  const rec = JSON.parse(await readFile(join(e.taskDir, sfx(n, 'task', 'json')), 'utf8'));
  const child = { task_id: TASK, authorization_id: authId, ...(n > 1 ? { attempt: n } : {}), parent_authorization_id: 'AUTH-PARENT', creates_new_owner_authority: false, task_spec_sha256: rec.task_spec_sha256, payload_sha256: rec.payload_sha256, scope: { model: 'gpt-6-sol', reasoning_effort: 'high', runtime_mode: 'auto-accept-edits', write_paths: ['src/a.mjs'], soft_timeout_minutes: 40, project_dir: '/proj', work_read_scope: ['AGENTS.md, src/'], read_allowlist: ['AGENTS.md'] } };
  await put(join(e.taskDir, sfx(n, 'authorization', 'json')), child);
  await put(join(e.taskDir, sfx(n, 'acceptance-basis', 'json')), createBasis({ task_id: TASK, kind: 'CODE_HIDDEN_TESTS', created_utc: '2026-11-01T00:00:00Z' /* before any as-of used here, including the historical ones (BASIS_NOT_BEFORE_DISPATCH is a real control) */, spec_path: 'order.md', spec_sha256: rec.payload_sha256, items: [{ path: 'hidden/check.mjs', sha256: sha(e.hiddenText) }], uses_worker_helpers: false }));
  await put(join(e.dir, sfx(n, 'parent', 'json')), { authorization_id: 'AUTH-PARENT', task_id: 'AWOS-PARENT', children: { [TASK]: authId }, dispatch_accounting: { authorized_objectives: 1, authorized_dispatch_attempts: 3, actual_dispatch_attempts: n - 1 } });
  return { created, rec, orderFile };
}
const preflightArgs = (e, n, asOf, orderFile) => ['preflight', '--base', e.base, '--root', e.root, '--task', TASK, ...(n > 1 ? ['--attempt', String(n)] : []), '--plan-file', join(e.dir, 'plan.json'), '--judgement-file', join(e.dir, 'judgement.json'), '--router-file', join(e.dir, 'router.json'), '--router-run-utc', e.routerRun, '--parent-authorization-file', join(e.dir, sfx(n, 'parent', 'json')), '--order-file', orderFile ?? join(e.dir, sfx(n, 'order', 'md')), '--slots-file', join(e.dir, 'slots.json'), '--as-of', asOf, '--router-authorization-file', e.routerAuth];
const preflight = (e, n = 1, asOf = iso(-2)) => run(flowCli, ...preflightArgs(e, n, asOf));
async function recordFile(e, result, name = 'preflight-record.json') { const f = join(e.dir, name); await put(f, result.body.record); return f; }
const deliverArgs = (e, n, file, mode = 'auto-accept-edits', version = 1) => ['deliver', '--base', e.base, '--task', TASK, '--attempt', String(n), '--expected-version', String(version), '--observed-runtime-mode', mode, '--preflight', file, '--router-authorization-file', e.routerAuth];
const deliver = (e, n, file, mode, version) => run(ledgerCli, ...deliverArgs(e, n, file, mode, version));
const ledger = (e, command, n = 1, ...extra) => run(ledgerCli, command, '--base', e.base, '--task', TASK, '--attempt', String(n), ...extra);
const untouched = (e, n = 1) => { const s = ledger(e, 'status', n).body; assert.equal(s.status, 'READY'); assert.equal(s.dispatch_count, 0); assert.equal(s.version, 1); };
// Drives one attempt to REJECTED through the real CLIs.
async function reject(e, n) {
  const pf = preflight(e, n); assert.equal(pf.exit, 0, JSON.stringify(pf.body));
  const d = deliver(e, n, await recordFile(e, pf, `pf-${n}.json`)); assert.equal(d.exit, 0, JSON.stringify(d.body));
  assert.equal(ledger(e, 'dispatched', n, '--expected-version', '2', '--run-id', 'r', '--host-task-id', 'h', '--child-thread-id', 'c').exit, 0);
  assert.equal(ledger(e, 'receipt', n, '--expected-version', '3', '--receipt-sha256', H).exit, 0);
  assert.equal(ledger(e, 'verdict', n, '--expected-version', '4', '--rejected', '--review-sha256', H).exit, 0);
}

const hookEnv = (extra) => ({ NODE_OPTIONS: `--require ${JSON.stringify(hook)}`, ...extra });
const recheck = (e, n = 1, mode = 'auto-accept-edits') => ledger(e, 'recheck', n, '--router-authorization-file', e.routerAuth, '--observed-runtime-mode', mode);
const status = (e, n = 1) => ledger(e, 'status', n).body;


const confirmFile = (e, n = 1) => join(e.taskDir, n === 1 ? 'task.delivery-confirmed.json' : `task.attempt-${n}.delivery-confirmed.json`);
const check = (e, n = 1) => ledger(e, 'check-dispatch', n);
const goodOrder = (parentText) => `Task id: ${TASK} (attempt 1). Own authorization id: AUTH-CHILD-1, issued under the parent authorization ${parentText}\nIssued by the Claude Lead thread T1 for the project /proj.\nWorker: Codex gpt-6-sol, reasoning high, runtimeMode auto-accept-edits (chosen by the router). Soft time limit: 40 minutes.\n\n## 1. Allowed writes (nothing else, ever)\n- src/a.mjs\nYou may read, read-only: AGENTS.md, src/\n`;

// ---------------------------------------------------------------- R3-1: recheck is diagnostic only; an UNCERTAIN delivery is never rechecked OK
test('R3-1 a confirmation published and then a directory-sync failure: deliver is UNCERTAIN and the ledger leaves DELIVERING; recheck must NOT say DIAGNOSTIC_OK', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); const file = await recordFile(e, preflight(e));
  const d = runEnv(ledgerCli, hookEnv({ AWOS_R4_DIRSYNC_FAIL_AFTER_SUFFIX: '/task.delivery-confirmed.json' }), ...deliverArgs(e, 1, file));
  assert.notEqual(d.exit, 0, JSON.stringify(d.body)); assert.equal(d.body.code, 'UNCERTAIN', JSON.stringify(d.body));
  const s = status(e); assert.equal(s.dispatch_count, 1, 'the consumed reservation is never reset'); assert.equal(s.status, 'STOPPED_UNCERTAIN', 'the status must leave DELIVERING (a confirmation error is recorded conservatively)');
  const rc = recheck(e); assert.notEqual(rc.body.code, 'DIAGNOSTIC_OK', JSON.stringify(rc.body)); assert.notEqual(rc.exit, 0);
  assert.equal(check(e).body.ok, false, 'nothing is dispatchable');
});
test('R3-1 recheck output states that it is diagnostic only and grants no dispatch qualification', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0);
  const rc = recheck(e); assert.equal(rc.body.code, 'DIAGNOSTIC_OK', JSON.stringify(rc.body));
  assert.equal(rc.body.diagnostic_only, true); assert.equal(rc.body.dispatch_qualification, false);
  assert.equal(status(e).version, 2, 'recheck never changes the ledger');
});
test('R3-1 optional --preflight: MATCH with the bound preflight, NOT_VERIFIED when absent, MISMATCH (veto) with different bytes, unreadable is refused', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); const file = await recordFile(e, preflight(e)); assert.equal(deliver(e, 1, file).exit, 0);
  const rc = (...extra) => ledger(e, 'recheck', 1, '--router-authorization-file', e.routerAuth, '--observed-runtime-mode', 'auto-accept-edits', ...extra);
  const none = rc(); assert.equal(none.body.code, 'DIAGNOSTIC_OK'); assert.equal(none.body.preflight_binding, 'NOT_VERIFIED', 'absent must not imply verified'); assert.equal(none.body.dispatch_qualification, false);
  const match = rc('--preflight', file); assert.equal(match.body.code, 'DIAGNOSTIC_OK', JSON.stringify(match.body)); assert.equal(match.body.preflight_binding, 'MATCH'); assert.equal(match.body.dispatch_qualification, false);
  const other = join(e.dir, 'other-preflight.json'); const rec = JSON.parse(await readFile(file, 'utf8')); rec.note = 'different bytes'; await put(other, rec);
  const bad = rc('--preflight', other); assert.equal(bad.body.code, 'PREFLIGHT_BINDING_MISMATCH', JSON.stringify(bad.body)); assert.equal(bad.body.preflight_binding, 'MISMATCH'); assert.notEqual(bad.exit, 0); assert.equal(bad.body.ok, false);
  const gone = rc('--preflight', join(e.dir, 'nope.json')); assert.equal(gone.body.ok, false); assert.equal(gone.body.preflight_binding, 'NOT_VERIFIED');
  assert.equal(status(e).version, 2, 'recheck never changes the ledger');
});
test('R3-1 the final pre-host check keeps its veto after a successful deliver: an authorization that expired or changed in between refuses (no DIAGNOSTIC_OK)', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0);
  await put(e.routerAuth, { providers: ['codex'], models: ['luna', 'sol', 'astra'], max_effort: 'xhigh', runtime_modes: ['approval-required', 'auto-accept-edits'], max_concurrency: 2, valid_until_utc: iso(-5) });
  const expired = recheck(e); assert.equal(expired.body.code, 'AUTH_EXPIRED', JSON.stringify(expired.body)); assert.notEqual(expired.exit, 0);
  await put(e.routerAuth, { providers: ['codex'], models: ['luna'], max_effort: 'xhigh', runtime_modes: ['approval-required', 'auto-accept-edits'], max_concurrency: 2, valid_until_utc: iso(+3600) });
  assert.equal(recheck(e).body.code, 'AUTHORIZATION_CHANGED'); assert.equal(recheck(e, 1, 'full-access').body.code, 'RUNTIME_MODE_DRIFT');
});

// ---------------------------------------------------------------- R3-2: migrate-history never resets a consumed reservation while evidence survives
test('R3-2 STOPPED_UNCERTAIN with transitions and marker deleted but the confirmation kept: migrate-history --confirm-no-prior-dispatch is refused (HISTORY_BLOCKED) and nothing is reset', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0);
  assert.equal(ledger(e, 'uncertain', 1, '--expected-version', '2', '--reason', 'x').exit, 0); assert.equal(status(e).version, 3);
  await rm(join(e.taskDir, 'task.transitions'), { recursive: true }); await rm(join(e.taskDir, 'task.history-init.json'));
  const m = ledger(e, 'migrate-history', 1, '--confirm-no-prior-dispatch'); assert.equal(m.body.code, 'HISTORY_BLOCKED', JSON.stringify(m.body)); assert.equal(m.exit, 4);
  assert.equal((await readdir(e.taskDir)).includes('task.history-init.json'), false, 'no marker was written');
  assert.ok((await readdir(e.taskDir)).includes('task.delivery-confirmed.json'), 'evidence kept');
  assert.notEqual(status(e).status === 'READY' && status(e).history_unverified !== true, true);
});
test('R3-2 only the entries inside task.transitions deleted (directory, marker, record, confirmation stay): the task is not dispatchable READY and deliver cannot persist a second reservation', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0);
  for (const f of await readdir(join(e.taskDir, 'task.transitions'))) await rm(join(e.taskDir, 'task.transitions', f));
  const c = check(e); assert.equal(c.body.ok, false, JSON.stringify(c.body));
  const d = deliver(e, 1, await recordFile(e, preflight(e), 'pf-2.json'), 'auto-accept-edits', 1); assert.notEqual(d.exit, 0, JSON.stringify(d.body));
  assert.equal((await readdir(join(e.taskDir, 'task.transitions'))).length, 0, 'no second reservation entry was persisted');
});
test('R3-2 a genuine legacy record (no marker, no confirmation) still migrates with the operator flag', async (t) => {
  const e = await env(t); await attempt(e); await rm(join(e.taskDir, 'task.transitions'), { recursive: true }); await rm(join(e.taskDir, 'task.history-init.json'));
  assert.equal(status(e).history_unverified, true); const m = ledger(e, 'migrate-history', 1, '--confirm-no-prior-dispatch'); assert.equal(m.body.result, 'MIGRATED', JSON.stringify(m.body));
});

// ---------------------------------------------------------------- R3-3: the parent authorization identity is matched exactly
for (const [label, parentText, ok] of [['exact id', 'AUTH-PARENT.', true], ['id followed by more characters (prefix match)', 'AUTH-PARENT-EXTRA.', false], ['id with a digit appended', 'AUTH-PARENT2.', false], ['a longer id that merely ends with it', 'XAUTH-PARENT.', false], ['no id at all', '.', false], ['a different id', 'AUTH-OTHER.', false]]) {
  test(`R3-3 parent authorization in the order header: ${label} -> ${ok ? 'passes' : 'ORDER_HEADER_MISMATCH'}`, async (t) => {
    const e = await env(t, { routerUntil: iso(+3600) }); const a = await attempt(e, 1, { orderText: goodOrder(parentText) }); assert.equal(a.created.exit, 0, JSON.stringify(a.created.body));
    const r = preflight(e);
    if (ok) assert.equal(r.exit, 0, JSON.stringify(r.body));
    else { assert.notEqual(r.exit, 0, JSON.stringify(r.body)); assert.ok(r.body.findings?.some((f) => f.code === 'ORDER_HEADER_MISMATCH'), JSON.stringify(r.body)); }
  });
}
