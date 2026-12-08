// PKG-5 Phase C ROUND 2 regression tests (D1-a, D1-b, D6, D8). Written first as failing reproductions of the Reviewer's findings against the Round 1 candidate.
// Real CLIs, real files, real system clock; faults are injected with test/fixtures/v22-read-hook.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createBasis } from '../../core/v22-basis.mjs';
import { buildPreflightRecord, verifyPreflightRecord, ALL_CHECK_CODES, effectiveAuthorizationExpiry, authorizationExpired, isRouterUtcTimestamp } from '../../core/v22-flow.mjs';
import { trustedSystemNowUtc, LedgerError, persistTransition, writeTaskRecord, createTaskRecord, loadState, checkDispatchAllowed, TRUSTED_CLOCK_MIN_UTC } from '../../core/v22-ledger.mjs';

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
const hook = fileURLToPath(new URL('./fixtures/v22-read-hook.cjs', import.meta.url));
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
async function attempt(e, n = 1, { ledgerUntil = '2030-01-01T00:00:00Z', maxDispatches } = {}) {
  const authId = `AUTH-CHILD-${n}`;
  const order = `Task id: ${TASK} (attempt ${n}). Own authorization id: ${authId}, issued under the parent authorization AUTH-PARENT.\nIssued by the Claude Lead thread T1 for the project /proj.\nWorker: Codex gpt-6-sol, reasoning high, runtimeMode auto-accept-edits (chosen by the router). Soft time limit: 40 minutes.\n\n## 1. Allowed writes (nothing else, ever)\n- src/a.mjs\nYou may read, read-only: AGENTS.md, src/\n`;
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


const sha256File = async (f) => sha(await readFile(f));
const hookEnv = (target, onRead, extra = {}) => ({ NODE_OPTIONS: `--require ${JSON.stringify(hook)}`, AWOS_TEST_TARGET: target, AWOS_TEST_ON_READ: String(onRead), ...extra });

// ---------------------------------------------------------------- D1-a: parse, validate and hash ONE snapshot of the bytes
test('D1-a router authorization swapped between two reads: the bound hash is the hash of the bytes that were validated, and delivery cannot use the swapped file', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
  const original = await sha256File(e.routerAuth);
  const swapped = join(e.dir, 'router-swapped.json'); await put(swapped, { providers: ['someone-else'], valid_until_utc: iso(+7200) });
  const pf = runEnv(flowCli, hookEnv(e.routerAuth, 1, { AWOS_TEST_REPLACE: swapped }), ...preflightArgs(e, 1, iso(-2)));
  if (pf.exit === 0) assert.equal(pf.body.record.router_authorization_sha256, original, 'the record must bind the bytes that passed validation, not the swapped file');
  assert.notEqual(pf.body.record?.router_authorization_sha256, await sha256File(swapped), 'a hash that grants qualification must never be the hash of unvalidated bytes');
  const file = join(e.dir, 'pf-swap.json'); await put(file, pf.body.record ?? {});
  const d = deliver(e, 1, file); assert.notEqual(d.exit, 0, 'delivery must refuse: the router file on disk is no longer the one that was validated'); untouched(e);
});
test('D1-a child authorization swapped between two reads: the bound hash is the hash of the validated bytes, and delivery cannot use the swapped file', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
  const childFile = join(e.taskDir, 'authorization.json'); const original = await sha256File(childFile);
  const swapped = join(e.dir, 'child-swapped.json'); await put(swapped, { ...JSON.parse(await readFile(childFile, 'utf8')), scope: { model: 'gpt-6-sol', reasoning_effort: 'high', runtime_mode: 'approval-required', write_paths: ['src/a.mjs'], soft_timeout_minutes: 40, project_dir: '/proj', work_read_scope: ['AGENTS.md, src/'], read_allowlist: ['AGENTS.md'] } });
  const pf = runEnv(flowCli, hookEnv(childFile, 1, { AWOS_TEST_REPLACE: swapped }), ...preflightArgs(e, 1, iso(-2)));
  if (pf.exit === 0) assert.equal(pf.body.record.child_authorization_sha256, original, 'the record must bind the bytes that passed validation');
  assert.notEqual(pf.body.record?.child_authorization_sha256, await sha256File(swapped));
  const file = join(e.dir, 'pf-swap.json'); await put(file, pf.body.record ?? {});
  const d = deliver(e, 1, file); assert.notEqual(d.exit, 0); untouched(e);
});

// ---------------------------------------------------------------- D1-b: time is re-checked after every blocking step of deliver
test('D1-b a delayed read inside deliver cannot reserve after the effective deadline (real clock)', async (t) => {
  const e = await env(t, { routerUntil: iso(+4) }); await attempt(e);
  const pf = preflight(e, 1, iso(-1)); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); const file = await recordFile(e, pf);
  const until = new Date(Date.parse(pf.body.record.effective_valid_until_utc) + 400).toISOString(); // the preflight file is read only after the router authorization expired
  const d = runEnv(ledgerCli, hookEnv(file, 1, { AWOS_TEST_DELAY_UNTIL: until }), ...deliverArgs(e, 1, file));
  assert.notEqual(d.exit, 0, 'a reservation must not be created after the deadline: ' + JSON.stringify(d.body)); assert.equal(d.body.code, 'AUTH_EXPIRED');
  untouched(e);
});

// ---------------------------------------------------------------- D6: the two bypass paths, verbatim in shape
test('D6 bypass 1: a replacement attempt stored on disk while attempt 1 is still READY cannot be migrated into a dispatchable state', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e, 1);
  // The illegal attempt 2 record is placed on disk directly (creation refuses it), as a legacy-shaped record with its own files.
  const input = { task_id: TASK, attempt: 2, authorization_id: 'AUTH-CHILD-2', authorization_valid_until_utc: '2030-06-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 40, acceptance: ['x'], stop_conditions: ['y'], payload: 'order two', created_utc: iso(-600) };
  await put(join(e.taskDir, 'task.attempt-2.json'), createTaskRecord(input));
  const mig = ledger(e, 'migrate-history', 2, '--confirm-no-prior-dispatch');
  const cd = ledger(e, 'check-dispatch', 2);
  assert.equal(cd.body.ok, false, `check-dispatch must not qualify attempt 2 while attempt 1 is READY (migrate: ${JSON.stringify(mig.body)}; check: ${JSON.stringify(cd.body)})`);
  assert.equal(ledger(e, 'status', 2).body.dispatch_count ?? 0, 0);
});
test('D6 bypass 2: attempt 2 reusing attempt 1\'s authorization id, child authorization and order cannot deliver', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); const one = await attempt(e, 1); await reject(e, 1);
  // Attempt 2 is created from attempt 1's own order and authorization id; its per-attempt files are copies of attempt 1's.
  const input = JSON.parse(await readFile(join(e.dir, 'input.json'), 'utf8')); const inputFile = join(e.dir, 'input.attempt-2.json'); await put(inputFile, { ...input, attempt: 2 });
  const created = run(ledgerCli, 'create', '--base', e.base, '--input', inputFile);
  for (const [from, to] of [['authorization.json', 'authorization.attempt-2.json'], ['acceptance-basis.json', 'acceptance-basis.attempt-2.json']]) await writeFile(join(e.taskDir, to), await readFile(join(e.taskDir, from)));
  await writeFile(join(e.dir, 'parent.attempt-2.json'), await readFile(join(e.dir, 'parent.json')));
  await writeFile(join(e.dir, 'order.attempt-2.md'), await readFile(one.orderFile)); // still labelled "attempt 1"
  const pf = run(flowCli, ...preflightArgs(e, 2, iso(-2), join(e.dir, 'order.attempt-2.md')));
  let delivered = false; let detail = JSON.stringify({ created: created.body, preflight: pf.body.code ?? pf.body.findings });
  if (created.exit === 0 && pf.exit === 0) { const d = deliver(e, 2, await recordFile(e, pf, 'pf-reuse.json')); delivered = d.exit === 0; detail += JSON.stringify(d.body); }
  assert.equal(delivered, false, 'attempt 2 must not reach a reservation with attempt 1\'s authority: ' + detail);
});

// ---------------------------------------------------------------- D8: history initialization failure must not misreport
test('D8 a regular file blocking task.transitions: no dispatchable task, no NOT_PUBLISHED while a task exists, repeat create never reports plain success', async (t) => {
  const e = await env(t);
  const input = { task_id: TASK, attempt: 1, authorization_id: 'AUTH-CHILD-1', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 40, acceptance: ['x'], stop_conditions: ['y'], payload: 'p', created_utc: iso(-600) };
  const inputFile = join(e.dir, 'in.json'); await put(inputFile, input);
  await writeFile(join(e.taskDir, 'task.transitions'), 'a regular file where the directory must be');
  const first = run(ledgerCli, 'create', '--base', e.base, '--input', inputFile);
  const published = (await readdir(e.taskDir)).includes('task.json');
  assert.notEqual(first.exit, 0, 'initialization failed, so create must not report success');
  assert.equal(published && first.body.detail?.outcome === 'NOT_PUBLISHED', false, 'the record is published, so the result must not say NOT_PUBLISHED: ' + JSON.stringify(first.body));
  const again = run(ledgerCli, 'create', '--base', e.base, '--input', inputFile);
  assert.equal(again.exit === 0 && again.body.result === 'DUPLICATE_SAME', false, 'a repeat create must not report success while the history is incomplete: ' + JSON.stringify(again.body));
  assert.equal(ledger(e, 'check-dispatch').body.ok, false);
});

// ---------------------------------------------------------------- D1-a: normal path and the other swap-related refusals
test('D1-a a normal authorization passes preflight and deliver; the bound hashes equal the hashes of the files on disk', async (t) => {
  const e = await env(t); await attempt(e);
  const pf = preflight(e); assert.equal(pf.exit, 0, JSON.stringify(pf.body));
  assert.equal(pf.body.record.router_authorization_sha256, await sha256File(e.routerAuth)); assert.equal(pf.body.record.child_authorization_sha256, await sha256File(join(e.taskDir, 'authorization.json')));
  assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
});
test('D1-a a router authorization that does not list the task provider is refused by preflight; a Worker mode that differs from the task authorization is refused', async (t) => {
  const e = await env(t); await attempt(e);
  await put(e.routerAuth, { providers: ['someone-else'], valid_until_utc: iso(+3600) });
  const bad = preflight(e); assert.equal(bad.exit, 3); assert.ok(bad.body.findings.some((f) => f.code === 'PROVIDER_INSTANCE_MISMATCH'));
  const e2 = await env(t); await attempt(e2); const f = join(e2.taskDir, 'authorization.json');
  const child = JSON.parse(await readFile(f, 'utf8')); child.scope.runtime_mode = 'approval-required'; await put(f, child);
  const mode = preflight(e2); assert.equal(mode.exit, 3); assert.ok(mode.body.findings.some((x) => x.code === 'RUNTIME_MODE_INVALID'));
});

// ---------------------------------------------------------------- D1-b: every commit point of deliver
const deliverWith = (e, file, extra) => runEnv(ledgerCli, { NODE_OPTIONS: `--require ${JSON.stringify(hook)}`, ...extra }, ...deliverArgs(e, 1, file));
test('D1-b a slow publish that crosses the deadline is never reported as dispatchable: the reservation is kept as STOPPED_UNCERTAIN, count 1', async (t) => {
  for (const kind of ['link', 'sync']) {
    const e = await env(t, { routerUntil: iso(+4) }); await attempt(e);
    const pf = preflight(e, 1, iso(-1)); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); const file = await recordFile(e, pf);
    const until = new Date(Date.parse(pf.body.record.effective_valid_until_utc) + 400).toISOString();
    const d = deliverWith(e, file, kind === 'link' ? { AWOS_TEST_LINK_MATCH: '000002.json', AWOS_TEST_LINK_DELAY_UNTIL: until } : { AWOS_TEST_SYNC_MATCH: 'task.transitions', AWOS_TEST_SYNC_DELAY_UNTIL: until });
    assert.notEqual(d.exit, 0, `${kind}: ${JSON.stringify(d.body)}`); assert.equal(d.body.code, 'EXPIRED_DURING_DELIVERY', kind); assert.equal(d.body.status, 'STOPPED_UNCERTAIN'); assert.equal(d.body.dispatch_count, 1);
    const st = ledger(e, 'status').body; assert.equal(st.status, 'STOPPED_UNCERTAIN'); assert.equal(st.dispatch_count, 1, 'the count is kept, never reset');
    assert.equal(ledger(e, 'check-dispatch').body.ok, false);
    const entry = JSON.parse(await readFile(join(e.taskDir, 'task.transitions', '000003.json'), 'utf8')); assert.equal(entry.to, 'STOPPED_UNCERTAIN'); assert.equal(entry.evidence.expired_during_delivery, true);
  }
});
test('D1-b a preflight that passes 1800 s of age while deliver is processing is refused (STALE) with no reservation', async (t) => {
  const e = await env(t); await attempt(e);
  const pf = preflight(e, 1, iso(-1799)); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); const file = await recordFile(e, pf);
  const d = runEnv(ledgerCli, hookEnv(file, 1, { AWOS_TEST_DELAY_UNTIL: iso(+1.6) }), ...deliverArgs(e, 1, file));
  assert.notEqual(d.exit, 0, JSON.stringify(d.body)); assert.equal(d.body.code, 'PREFLIGHT_INVALID'); assert.ok(d.body.reasons.includes('STALE')); untouched(e);
});
test('D1-b exact expiry: the pure rule refuses at the exact instant and the verifier names it', () => {
  assert.equal(authorizationExpired('2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z'), true); assert.equal(authorizationExpired('2030-01-01T00:00:00Z', '2030-01-01T00:00:00.001Z'), true); assert.equal(authorizationExpired('2030-01-01T00:00:00Z', '2029-12-31T23:59:59.999Z'), false);
  const bound = { router_authorization_sha256: H, child_authorization_sha256: H, effective_valid_until_utc: '2030-01-01T00:00:00Z' };
  const rec = buildPreflightRecord({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] }, { task_id: TASK, attempt: 1, as_of_utc: '2029-12-31T23:59:00Z', ledger_version: 1, task_spec_sha256: H, payload_sha256: H, ...bound });
  const base = { task_id: TASK, attempt: 1, ledger_version: 1, task_spec_sha256: H, payload_sha256: H, ...bound };
  assert.ok(verifyPreflightRecord(rec, { ...base, now: '2030-01-01T00:00:00Z' }).reasons.includes('AUTHORIZATION_EXPIRED'));
  assert.equal(verifyPreflightRecord(rec, { ...base, now: '2029-12-31T23:59:30Z' }).ok, true);
});
test('D1-b success within validity: deliver, then recheck immediately before the host call, then dispatched', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
  const pf = preflight(e); const d = deliver(e, 1, await recordFile(e, pf)); assert.equal(d.exit, 0, JSON.stringify(d.body));
  const rc = ledger(e, 'recheck', 1, '--router-authorization-file', e.routerAuth, '--observed-runtime-mode', 'auto-accept-edits'); assert.equal(rc.exit, 0, JSON.stringify(rc.body)); assert.equal(rc.body.code, 'DIAGNOSTIC_OK'); assert.equal(rc.body.status, 'DELIVERING');
  assert.equal(ledger(e, 'status').body.version, 2, 'recheck changes nothing');
  assert.equal(ledger(e, 'dispatched', 1, '--expected-version', '2', '--run-id', 'r', '--host-task-id', 'h', '--child-thread-id', 'c').exit, 0);
});
test('D1-b recheck refuses after the deadline, after an authorization changed, outside DELIVERING, with a disallowed mode, and accepts no --now', async (t) => {
  const e = await env(t, { routerUntil: iso(+5) }); await attempt(e);
  const rc = (mode = 'auto-accept-edits', ...x) => ledger(e, 'recheck', 1, '--router-authorization-file', e.routerAuth, '--observed-runtime-mode', mode, ...x);
  assert.equal(rc().body.code, 'RECHECK_NOT_APPLICABLE'); // READY
  const pf = preflight(e, 1, iso(-1)); assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
  assert.equal(rc('full-access').body.code, 'RUNTIME_MODE_DRIFT'); assert.equal(rc('auto-accept-edits', '--now', iso()).exit, 2);
  assert.equal(rc().exit, 0);
  await sleep(5300); const late = rc(); assert.equal(late.exit, 3); assert.equal(late.body.code, 'AUTH_EXPIRED');
  const e2 = await env(t, { routerUntil: iso(+3600) }); await attempt(e2);
  assert.equal(deliver(e2, 1, await recordFile(e2, preflight(e2))).exit, 0);
  await put(e2.routerAuth, { providers: ['codex'], valid_until_utc: iso(+7200) });
  const changed = ledger(e2, 'recheck', 1, '--router-authorization-file', e2.routerAuth, '--observed-runtime-mode', 'auto-accept-edits'); assert.equal(changed.body.code, 'AUTHORIZATION_CHANGED');
});

// ---------------------------------------------------------------- D6: eligibility at every entry point, withdraw, attempt-bound authorization
async function storedAttempt2(e) { // an illegal attempt 2 placed on disk directly (creation refuses it)
  const input = { task_id: TASK, attempt: 2, authorization_id: 'AUTH-CHILD-2', authorization_valid_until_utc: '2030-06-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 40, acceptance: ['x'], stop_conditions: ['y'], payload: 'order two', created_utc: iso(-600) };
  await put(join(e.taskDir, 'task.attempt-2.json'), createTaskRecord(input));
}
test('D6 a stored attempt 2 is refused at check-dispatch, migrate-history, deliver and preflight for every unresolved predecessor; reading it stays allowed', async (t) => {
  const states = { READY: async () => {}, DELIVERING: async (e) => { assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0); }, STOPPED_UNCERTAIN: async (e) => { assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0); assert.equal(ledger(e, 'uncertain', 1, '--expected-version', '2', '--reason', 'unknown').exit, 0); } };
  for (const [name, setup] of Object.entries(states)) {
    const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e, 1); await setup(e); await storedAttempt2(e);
    assert.equal(ledger(e, 'status', 2).exit, 0, `${name}: reading the illegal attempt stays allowed`);
    const cd = ledger(e, 'check-dispatch', 2); assert.equal(cd.body.ok, false, name); assert.ok(['HISTORY_UNVERIFIED', 'REPLACEMENT_BLOCKED'].includes(cd.body.code), name);
    // (the stored attempt 2 above is legacy-shaped: migration must be refused by the shared eligibility check; then it is given a verified history so the later checks isolate the rule)
    assert.equal(ledger(e, 'migrate-history', 2, '--confirm-no-prior-dispatch').body.ok, false, name); assert.equal(ledger(e, 'status', 2).body.history_unverified, true, `${name}: not migrated`);
    await mkdir(join(e.taskDir, 'task.attempt-2.transitions')); await put(join(e.taskDir, 'task.attempt-2.history-init.json'), { schema: 'awos-history-init-v1', task_id: TASK, attempt: 2, task_spec_sha256: JSON.parse(await readFile(join(e.taskDir, 'task.attempt-2.json'), 'utf8')).task_spec_sha256, reason: 'test' });
    const cd2 = ledger(e, 'check-dispatch', 2); assert.equal(cd2.body.code, 'REPLACEMENT_BLOCKED', `${name}: ${JSON.stringify(cd2.body)}`);
    const d = run(ledgerCli, ...deliverArgs(e, 2, join(e.dir, 'none.json'))); assert.notEqual(d.exit, 0, name); assert.equal(d.body.code, 'REPLACEMENT_BLOCKED', name);
    assert.match(cd2.body.reason, new RegExp(name === 'READY' ? 'READY' : name));
    assert.equal(ledger(e, 'status', 2).body.dispatch_count ?? 0, 0, name);
  }
});
test('D6 preflight --attempt 2 is refused while attempt 1 is unresolved, and needs its own child authorization attempt and order label', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e, 1); await reject(e, 1);
  const two = await attempt(e, 2); assert.equal(two.created.exit, 0, JSON.stringify(two.created.body));
  assert.equal(preflight(e, 2).exit, 0, 'a legitimate replacement preflights');
  const childFile = join(e.taskDir, 'authorization.attempt-2.json'); const child = JSON.parse(await readFile(childFile, 'utf8'));
  delete child.attempt; await put(childFile, child); const noAttempt = preflight(e, 2); assert.equal(noAttempt.exit, 3); assert.equal(noAttempt.body.code, 'AUTH_ATTEMPT_MISMATCH');
  await put(childFile, { ...child, attempt: 1 }); assert.equal(preflight(e, 2).body.code, 'AUTH_ATTEMPT_MISMATCH');
  await put(childFile, { ...child, attempt: 2 });
  const order = join(e.dir, 'order.attempt-2.md'); await writeFile(order, (await readFile(order, 'utf8')).replace('(attempt 2)', '(attempt 1)'));
  const bad = preflight(e, 2); assert.equal(bad.exit, 3); assert.ok(bad.body.findings.some((f) => f.code === 'ORDER_HASH_MISMATCH' || f.code === 'ORDER_HEADER_MISMATCH'), JSON.stringify(bad.body.findings));
});
test('D6 the same authorization id cannot be reused by a replacement attempt (create)', async (t) => {
  const e = await env(t); await attempt(e, 1); await reject(e, 1);
  const input = JSON.parse(await readFile(join(e.dir, 'input.json'), 'utf8')); const f = join(e.dir, 'dup.json'); await put(f, { ...input, attempt: 2 });
  const r = run(ledgerCli, 'create', '--base', e.base, '--input', f); assert.notEqual(r.exit, 0); assert.match(r.body.message, /authorization id of attempt 1/);
});
test('D6 withdraw: a verified READY attempt is closed lawfully (CANCELLED, count 0) and only then can it be replaced; unverifiable or dispatched ones cannot be withdrawn', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e, 1);
  assert.equal((await attempt(e, 2)).created.exit !== 0, true, 'a READY attempt blocks its replacement');
  assert.equal(ledger(e, 'withdraw', 1, '--expected-version', '1').exit, 2, 'a reason is required');
  const w = ledger(e, 'withdraw', 1, '--expected-version', '1', '--reason', 'order was wrong, never dispatched'); assert.equal(w.exit, 0, JSON.stringify(w.body)); assert.equal(w.body.status, 'CANCELLED');
  const st = ledger(e, 'status', 1).body; assert.equal(st.status, 'CANCELLED'); assert.equal(st.dispatch_count, 0);
  const entry = JSON.parse(await readFile(join(e.taskDir, 'task.transitions', '000002.json'), 'utf8')); assert.equal(entry.evidence.withdrawn, true);
  const two = await attempt(e, 2); assert.equal(two.created.exit, 0, JSON.stringify(two.created.body));
  const pf = preflight(e, 2); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); assert.equal(deliver(e, 2, await recordFile(e, pf, 'pf2.json')).exit, 0);
  // dispatched attempt: no withdraw
  const e2 = await env(t, { routerUntil: iso(+3600) }); await attempt(e2); assert.equal(deliver(e2, 1, await recordFile(e2, preflight(e2))).exit, 0);
  assert.notEqual(ledger(e2, 'withdraw', 1, '--expected-version', '2', '--reason', 'x').exit, 0);
  // unverifiable legacy record: refused, and the guide's path is a new linked task
  const e3 = await env(t); await attempt(e3); await rm(join(e3.taskDir, 'task.transitions'), { recursive: true, force: true }); await rm(join(e3.taskDir, 'task.history-init.json'));
  const leg = ledger(e3, 'withdraw', 1, '--expected-version', '1', '--reason', 'x'); assert.notEqual(leg.exit, 0); assert.equal(leg.body.code, 'HISTORY_UNVERIFIED');
});

// ---------------------------------------------------------------- D8: history initialization and repeat create
const createInput = (e, extra = {}) => ({ task_id: TASK, attempt: 1, authorization_id: 'AUTH-CHILD-1', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 40, acceptance: ['x'], stop_conditions: ['y'], payload: 'p', created_utc: iso(-600), ...extra });
const create = async (e, extra) => { const f = join(e.dir, 'create-input.json'); await put(f, createInput(e, extra)); return run(ledgerCli, 'create', '--base', e.base, '--input', f); };
test('D8 normal create establishes marker and directory; a normal repeat create is DUPLICATE_SAME', async (t) => {
  const e = await env(t); const a = await create(e); assert.equal(a.exit, 0, JSON.stringify(a.body)); assert.equal(a.body.result, 'CREATED');
  assert.ok((await readdir(e.taskDir)).includes('task.history-init.json')); assert.ok((await readdir(e.taskDir)).includes('task.transitions'));
  const b = await create(e); assert.equal(b.exit, 0); assert.equal(b.body.result, 'DUPLICATE_SAME');
});
test('D8 a blocked transitions path publishes nothing, writes no marker, and every retry says the same', async (t) => {
  const e = await env(t); await writeFile(join(e.taskDir, 'task.transitions'), 'a regular file');
  for (let i = 0; i < 2; i += 1) { const r = await create(e); assert.notEqual(r.exit, 0); assert.equal(r.body.code, 'HISTORY_BLOCKED'); }
  const names = await readdir(e.taskDir); assert.equal(names.includes('task.json'), false, 'nothing was published'); assert.equal(names.includes('task.history-init.json'), false);
  assert.equal(await readFile(join(e.taskDir, 'task.transitions'), 'utf8'), 'a regular file', 'user content untouched');
});
test('D8 existing history entries or a foreign marker are never overwritten or deleted and block the create', async (t) => {
  const e = await env(t); await mkdir(join(e.taskDir, 'task.transitions')); await writeFile(join(e.taskDir, 'task.transitions', '000002.json'), '{"old":"history"}');
  const a = await create(e); assert.notEqual(a.exit, 0); assert.equal(a.body.code, 'HISTORY_BLOCKED'); assert.equal(await readFile(join(e.taskDir, 'task.transitions', '000002.json'), 'utf8'), '{"old":"history"}'); assert.equal((await readdir(e.taskDir)).includes('task.json'), false);
  const e2 = await env(t); await put(join(e2.taskDir, 'task.history-init.json'), { schema: 'awos-history-init-v1', task_id: TASK, attempt: 1, task_spec_sha256: H, reason: 'foreign' });
  const b = await create(e2); assert.notEqual(b.exit, 0); assert.ok(['CORRUPT', 'HISTORY_BLOCKED'].includes(b.body.code), JSON.stringify(b.body)); assert.equal((await readdir(e2.taskDir)).includes('task.json'), false);
});
test('D8 a repeat create after a partial initialization never reports success and never rebuilds the history', async (t) => {
  const e = await env(t); assert.equal((await create(e)).exit, 0);
  await rm(join(e.taskDir, 'task.transitions'), { recursive: true, force: true }); // marker without directory
  const a = await create(e); assert.notEqual(a.exit, 0); assert.equal(a.body.code, 'CORRUPT'); assert.equal((await readdir(e.taskDir)).includes('task.transitions'), false, 'not silently re-created');
  await rm(join(e.taskDir, 'task.history-init.json')); // neither marker nor directory
  const b = await create(e); assert.notEqual(b.exit, 0); assert.equal(b.body.code, 'HISTORY_UNVERIFIED'); assert.equal((await readdir(e.taskDir)).includes('task.transitions'), false);
  assert.equal(ledger(e, 'check-dispatch').body.ok, false);
});
test('D8 check-dispatch after an initialization exception refuses conservatively (the history path became a file)', async (t) => {
  const e = await env(t); await attempt(e);
  await rm(join(e.taskDir, 'task.transitions'), { recursive: true, force: true }); await writeFile(join(e.taskDir, 'task.transitions'), 'file');
  const cd = ledger(e, 'check-dispatch'); assert.equal(cd.body.ok, false); assert.notEqual(cd.body.code, 'READY');
  const pf = preflight(e); assert.notEqual(pf.exit, 0, 'the preflight itself refuses: there is no record to deliver'); assert.equal(pf.body.record, undefined);
});
test('D8 an initialization fault AFTER the record was published is reported as PUBLISHED_HISTORY_INCOMPLETE, leaves a non-dispatchable task, and a repeat create never reports success', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'awos-pkg5r2-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const rec = createTaskRecord({ task_id: TASK, attempt: 1, authorization_id: 'AUTH-CHILD-1', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 40, acceptance: ['x'], stop_conditions: ['y'], payload: 'p', created_utc: iso(-600) });
  const failing = { mkdir: async (...a) => { if (String(a[0]).endsWith('task.transitions')) throw Object.assign(new Error('x'), { code: 'EIO' }); return (await import('node:fs/promises')).mkdir(...a); } };
  await assert.rejects(writeTaskRecord(dir, rec, { historyFs: failing }), (e) => e instanceof LedgerError && e.code === 'IO_ERROR' && e.detail?.outcome === 'PUBLISHED_HISTORY_INCOMPLETE' && /was published/.test(e.message));
  assert.ok((await readdir(join(dir, TASK))).includes('task.json'), 'the record really is published, and the result said so');
  await assert.rejects(writeTaskRecord(dir, rec), (e) => e instanceof LedgerError && ['CORRUPT', 'HISTORY_UNVERIFIED'].includes(e.code), 'a repeat create must not report success');
  const cd = await checkDispatchAllowed(dir, TASK, 1); assert.equal(cd.ok, false); assert.notEqual(cd.code, 'READY');
  assert.equal((await readdir(join(dir, TASK))).includes('task.transitions'), false, 'the directory was not rebuilt');
});
