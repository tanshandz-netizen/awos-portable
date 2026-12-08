// PKG-5 Phase C integration tests (D1, D2, D4, D6, A1). Real CLIs, real files, real system clock; nothing here relies on a historical --now for deliver.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createBasis } from '../../core/v22-basis.mjs';
import { buildPreflightRecord, ALL_CHECK_CODES, effectiveAuthorizationExpiry, authorizationExpired, isRouterUtcTimestamp } from '../../core/v22-flow.mjs';
import { trustedSystemNowUtc, LedgerError, persistTransition, writeTaskRecord, createTaskRecord, loadState, checkDispatchAllowed, TRUSTED_CLOCK_MIN_UTC } from '../../core/v22-ledger.mjs';

const flowCli = fileURLToPath(new URL('../../cli/commands/v22-flow-cli.mjs', import.meta.url));
const ledgerCli = fileURLToPath(new URL('../../cli/commands/v22-ledger-cli.mjs', import.meta.url));
const TASK = 'AWOS-PKG5C-TEST';
const H = 'c'.repeat(64);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const iso = (offsetSeconds = 0) => new Date(Date.now() + offsetSeconds * 1000).toISOString();
const put = (path, value) => writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function run(cli, ...args) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.equal(r.stderr, '', r.stderr);
  return { exit: r.status, body: JSON.parse(r.stdout.trim().split('\n').at(-1)) };
}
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

// ---------------------------------------------------------------- D1: authorization expiry flows through preflight and deliver
test('D1 both authorizations valid: preflight binds them and deliver reserves; evidence carries the bindings', async (t) => {
  const e = await env(t); await attempt(e);
  const pf = preflight(e); assert.equal(pf.exit, 0, JSON.stringify(pf.body));
  const r = pf.body.record;
  assert.equal(r.schema, 'awos-preflight-run-v2'); assert.match(r.router_authorization_sha256, /^[0-9a-f]{64}$/); assert.match(r.child_authorization_sha256, /^[0-9a-f]{64}$/);
  assert.equal(r.effective_valid_until_utc, '2030-01-01T00:00:00Z'); assert.equal(pf.body.validity.limited_by, 'ledger');
  const d = deliver(e, 1, await recordFile(e, pf)); assert.equal(d.exit, 0, JSON.stringify(d.body)); assert.equal(d.body.status, 'DELIVERING');
  const st = ledger(e, 'status').body; assert.equal(st.dispatch_count, 1);
  const entry = JSON.parse(await readFile(join(e.taskDir, 'task.transitions', '000002.json'), 'utf8'));
  assert.equal(entry.evidence.router_authorization_sha256, r.router_authorization_sha256); assert.equal(entry.evidence.effective_valid_until_utc, r.effective_valid_until_utc); assert.equal(entry.evidence.observed_runtime_mode, 'auto-accept-edits');
});
test('D1 router expiry earlier than the ledger expiry becomes the effective limit (a later ledger expiry never extends it)', async (t) => {
  const e = await env(t, { routerUntil: '2029-06-01T00:00:00Z' }); await attempt(e, 1, { ledgerUntil: '2031-01-01T00:00:00Z' });
  const pf = preflight(e); assert.equal(pf.exit, 0, JSON.stringify(pf.body));
  assert.equal(pf.body.record.effective_valid_until_utc, '2029-06-01T00:00:00Z'); assert.equal(pf.body.validity.limited_by, 'router'); assert.equal(pf.body.validity.authorization_valid_until_utc, '2029-06-01T00:00:00Z');
});
test('D1 router expired while the ledger is still valid: preflight refuses with no record, and deliver refuses with no reservation', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e, 1, { ledgerUntil: '2031-01-01T00:00:00Z' });
  const good = preflight(e); assert.equal(good.exit, 0); const goodFile = await recordFile(e, good);
  // The router authorization is now replaced by an expired one (same file path); the old preflight record is reused.
  await put(e.routerAuth, { providers: ['codex'], valid_until_utc: '2020-01-01T00:00:00Z' });
  const pf = preflight(e); assert.equal(pf.exit, 3); assert.equal(pf.body.code, 'AUTH_EXPIRED'); assert.equal(pf.body.limited_by, 'router'); assert.equal(pf.body.record, undefined);
  const d = deliver(e, 1, goodFile); assert.equal(d.exit, 3); assert.equal(d.body.code, 'AUTH_EXPIRED'); assert.equal(d.body.limited_by, 'router');
  untouched(e);
});
test('D1 ledger expired while the router is still valid: refused at deliver with no reservation', async (t) => {
  const e = await env(t); await attempt(e, 1, { ledgerUntil: '2026-12-01T00:00:00Z' });
  const pf = preflight(e, 1, '2026-11-30T00:00:00Z'); // evidence as of a time when the ledger authorization was still valid
  assert.equal(pf.exit, 0, JSON.stringify(pf.body));
  const d = deliver(e, 1, await recordFile(e, pf)); assert.equal(d.exit, 3); assert.ok(['AUTH_EXPIRED', 'PREFLIGHT_INVALID'].includes(d.body.code), JSON.stringify(d.body));
  assert.equal(ledger(e, 'check-dispatch').body.code, 'AUTH_EXPIRED');
  untouched(e);
});
test('D1 exactly at either expiry is refused (pure rule, and the ledger at the exact instant)', async () => {
  assert.equal(authorizationExpired('2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z'), true);
  assert.equal(authorizationExpired('2030-01-01T00:00:00Z', '2029-12-31T23:59:59.999Z'), false);
  assert.equal(authorizationExpired('not-a-time', '2029-12-31T23:59:59Z'), true, 'an unparseable limit never allows');
  const e1 = effectiveAuthorizationExpiry({ router_valid_until_utc: '2030-01-01T00:00:00Z', ledger_valid_until_utc: '2030-01-01T00:00:00Z' });
  assert.equal(e1.ok, true); assert.equal(authorizationExpired(e1.effective_valid_until_utc, '2030-01-01T00:00:00Z'), true);
  const dir = await mkdtemp(join(tmpdir(), 'awos-pkg5c-')); try {
    await writeTaskRecord(dir, createTaskRecord({ task_id: TASK, attempt: 1, authorization_id: 'AUTH-X-1', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ['x'], stop_conditions: ['y'], payload: 'p', created_utc: '2026-12-05T22:00:00Z' }));
    await assert.rejects(persistTransition(dir, TASK, 1, 1, 'DELIVERING', { observed_runtime_mode: 'auto-accept-edits' }, { now: '2030-01-01T00:00:00Z' }), (x) => x instanceof LedgerError && x.code === 'AUTH_EXPIRED');
    assert.equal((await persistTransition(dir, TASK, 1, 1, 'DELIVERING', { observed_runtime_mode: 'auto-accept-edits' }, { now: '2029-12-31T23:59:59Z' })).result, 'PERSISTED');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('D1 router expiry missing or invalid is refused by preflight and by deliver (no record, no reservation)', async (t) => {
  for (const bad of [undefined, null, '', 12345, '2030-02-30T00:00:00Z', '2030-01-01T00:00:00.5Z', '2030-01-01 00:00:00Z', '2030-01-01T00:00:00+00:00']) {
    const e = await env(t); await attempt(e);
    const good = preflight(e); assert.equal(good.exit, 0); const file = await recordFile(e, good);
    await put(e.routerAuth, { providers: ['codex'], ...(bad === undefined ? {} : { valid_until_utc: bad }) });
    const pf = preflight(e); assert.equal(pf.exit, 3, String(bad)); assert.equal(pf.body.code, 'AUTH_INVALID'); assert.equal(pf.body.source, 'router'); assert.equal(pf.body.record, undefined);
    const d = deliver(e, 1, file); assert.equal(d.exit, 3, String(bad)); assert.equal(d.body.code, 'AUTH_INVALID');
    untouched(e);
  }
  assert.equal(isRouterUtcTimestamp('2030-01-01T00:00:00.500Z'), true); assert.equal(isRouterUtcTimestamp('2030-01-01T00:00:00.5Z'), false); // the router syntax is stricter than the ledger syntax (documented)
});
test('D1 an authorization that expires between preflight and deliver is refused', async (t) => {
  const e = await env(t, { routerUntil: iso(+5) }); await attempt(e);
  const pf = preflight(e); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); const file = await recordFile(e, pf);
  assert.equal(pf.body.record.effective_valid_until_utc.length > 0, true);
  await sleep(5600);
  const d = deliver(e, 1, file); assert.equal(d.exit, 3, JSON.stringify(d.body)); assert.equal(d.body.code, 'AUTH_EXPIRED'); assert.equal(d.body.limited_by, 'router');
  untouched(e);
});
test('D1 a changed authorization invalidates the old preflight (router file, child file, extended expiry)', async (t) => {
  for (const change of ['router-extended', 'router-other-content', 'child']) {
    const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
    const pf = preflight(e); assert.equal(pf.exit, 0); const file = await recordFile(e, pf);
    if (change === 'router-extended') await put(e.routerAuth, { providers: ['codex'], valid_until_utc: '2029-01-01T00:00:00Z' });
    if (change === 'router-other-content') await put(e.routerAuth, { providers: ['codex', 'extra'], valid_until_utc: JSON.parse(await readFile(e.routerAuth, 'utf8')).valid_until_utc });
    if (change === 'child') { const f = join(e.taskDir, 'authorization.json'); await put(f, { ...JSON.parse(await readFile(f, 'utf8')), scope: { model: 'gpt-6-sol', reasoning_effort: 'high', runtime_mode: 'auto-accept-edits', write_paths: ['src/a.mjs', 'src/b.mjs'], soft_timeout_minutes: 40, project_dir: '/proj', work_read_scope: ['AGENTS.md, src/'], read_allowlist: ['AGENTS.md'] } }); }
    const d = deliver(e, 1, file); assert.equal(d.exit, 3, change); assert.equal(d.body.code, 'PREFLIGHT_INVALID', change);
    const want = change === 'child' ? 'CHILD_AUTHORIZATION_CHANGED' : 'ROUTER_AUTHORIZATION_CHANGED';
    assert.ok(d.body.reasons.includes(want) || d.body.reasons.includes('EFFECTIVE_EXPIRY_CHANGED'), `${change}: ${JSON.stringify(d.body.reasons)}`);
    assert.match(d.body.hint, /Re-run the flow preflight/);
    untouched(e);
  }
});
test('D1 a v1 (unbound) preflight record, and a record with a missing binding, cannot deliver', async (t) => {
  const e = await env(t); const { rec } = await attempt(e);
  const v1 = buildPreflightRecord({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] }, { task_id: TASK, attempt: 1, as_of_utc: iso(-10), ledger_version: 1, task_spec_sha256: rec.task_spec_sha256, payload_sha256: rec.payload_sha256 });
  const f1 = join(e.dir, 'v1.json'); await put(f1, v1);
  const d1 = deliver(e, 1, f1); assert.equal(d1.exit, 3); assert.ok(d1.body.reasons.includes('BAD_SCHEMA') || d1.body.reasons.includes('BAD_KEYS'), JSON.stringify(d1.body.reasons));
  const pf = preflight(e); const broken = { ...pf.body.record }; delete broken.child_authorization_sha256; const f2 = join(e.dir, 'broken.json'); await put(f2, broken);
  const d2 = deliver(e, 1, f2); assert.equal(d2.exit, 3); assert.ok(d2.body.reasons.includes('BAD_KEYS'));
  untouched(e);
});
test('D1 the router authorization file is required by deliver', async (t) => {
  const e = await env(t); await attempt(e); const pf = preflight(e); const file = await recordFile(e, pf);
  const args = deliverArgs(e, 1, file); const i = args.indexOf('--router-authorization-file'); args.splice(i, 2);
  const r = run(ledgerCli, ...args); assert.equal(r.exit, 2); assert.equal(r.body.code, 'USAGE'); untouched(e);
});

// ---------------------------------------------------------------- D2: no historical-clock path to a real dispatch
test('D2 deliver accepts no --now: an expired task cannot become dispatchable by supplying a past time', async (t) => {
  const e = await env(t); await attempt(e, 1, { ledgerUntil: '2026-12-01T00:00:00Z' });
  const pf = preflight(e, 1, '2026-11-30T00:00:00Z'); assert.equal(pf.exit, 0); const file = await recordFile(e, pf);
  const r = run(ledgerCli, ...deliverArgs(e, 1, file), '--now', '2026-11-30T00:00:00Z'); assert.equal(r.exit, 2); assert.equal(r.body.code, 'USAGE'); assert.match(r.body.message, /system clock/);
  const real = deliver(e, 1, file); assert.equal(real.exit, 3); // the real clock judges the expired authorization (STALE record and/or expired ledger)
  untouched(e);
});
test('D2 check-dispatch with --now is a labelled simulation and never a dispatch qualification', async (t) => {
  const e = await env(t); await attempt(e, 1, { ledgerUntil: '2026-12-01T00:00:00Z' });
  const real = ledger(e, 'check-dispatch'); assert.equal(real.body.ok, false); assert.equal(real.body.code, 'AUTH_EXPIRED'); assert.equal(real.body.simulated_clock, undefined);
  const sim = ledger(e, 'check-dispatch', 1, '--now', '2026-11-30T00:00:00Z'); assert.equal(sim.body.simulated_clock, true); assert.equal(sim.body.dispatch_qualification, false); assert.match(sim.body.note, /deliver uses the system clock/);
  untouched(e);
});
test('D2 a preflight taken at a historical time cannot deliver (STALE); a future one cannot either', async (t) => {
  const e = await env(t); await attempt(e);
  for (const [asOf, reason] of [[iso(-3600), 'STALE'], [iso(+3600), 'FROM_THE_FUTURE']]) {
    const pf = preflight(e, 1, asOf); assert.equal(pf.exit, 0, JSON.stringify(pf.body));
    const d = deliver(e, 1, await recordFile(e, pf)); assert.equal(d.exit, 3); assert.equal(d.body.code, 'PREFLIGHT_INVALID'); assert.ok(d.body.reasons.includes(reason), JSON.stringify(d.body.reasons));
    untouched(e);
  }
});
test('D2 injectable clocks stay available at module level, and the trusted system clock refuses an implausible time', () => {
  assert.equal(trustedSystemNowUtc(() => new Date('2027-05-06T07:08:09Z')), '2027-05-06T07:08:09.000Z');
  for (const bad of [new Date('2025-12-31T23:59:59Z'), new Date('2100-01-01T00:00:00Z'), new Date('invalid')]) assert.throws(() => trustedSystemNowUtc(() => bad), (x) => x instanceof LedgerError && x.code === 'CLOCK_UNTRUSTED');
  assert.throws(() => trustedSystemNowUtc(() => 'not a date'), (x) => x.code === 'CLOCK_UNTRUSTED');
  assert.equal(TRUSTED_CLOCK_MIN_UTC, '2026-01-01T00:00:00.000Z');
  assert.ok(Date.parse(trustedSystemNowUtc()) > Date.parse(TRUSTED_CLOCK_MIN_UTC));
});

// ---------------------------------------------------------------- D4: loss of required history is refused conservatively
test('D4 creation establishes the history structure: marker and transitions directory', async (t) => {
  const e = await env(t); await attempt(e);
  const names = await readdir(e.taskDir); assert.ok(names.includes('task.history-init.json')); assert.ok(names.includes('task.transitions'));
  const marker = JSON.parse(await readFile(join(e.taskDir, 'task.history-init.json'), 'utf8')); assert.equal(marker.schema, 'awos-history-init-v1'); assert.equal(marker.attempt, 1);
});
test("D4 reproduced case: a STOPPED_UNCERTAIN task whose transitions directory is gone is CORRUPT, never READY or dispatchable", async (t) => {
  const e = await env(t); await attempt(e); await reject(e, 1).catch(() => {}); // a task that has been dispatched
  const e2 = await env(t); await attempt(e2);
  const pf = preflight(e2); const file = await recordFile(e2, pf); assert.equal(deliver(e2, 1, file).exit, 0);
  assert.equal(ledger(e2, 'uncertain', 1, '--expected-version', '2', '--reason', 'host unknown').body.status, 'STOPPED_UNCERTAIN');
  await rm(join(e2.taskDir, 'task.transitions'), { recursive: true, force: true });
  const st = ledger(e2, 'status'); assert.equal(st.exit, 4); assert.equal(st.body.code, 'CORRUPT');
  const cd = ledger(e2, 'check-dispatch'); assert.equal(cd.body.ok, false); assert.equal(cd.body.code, 'CORRUPT'); assert.notEqual(cd.body.code, 'READY');
  const d = deliver(e2, 1, file, 'auto-accept-edits', 1); assert.equal(d.exit === 0, false, JSON.stringify(d.body));
  assert.equal(await readdir(e2.taskDir).then((n) => n.includes('task.transitions')), false, 'the missing directory was not silently re-created');
});
test('D4 a READY record whose directory is removed, or whose marker does not match the record, is CORRUPT', async (t) => {
  const e = await env(t); await attempt(e);
  await rm(join(e.taskDir, 'task.transitions'), { recursive: true, force: true });
  assert.equal(ledger(e, 'status').body.code, 'CORRUPT');
  const e2 = await env(t); await attempt(e2); await put(join(e2.taskDir, 'task.history-init.json'), { schema: 'awos-history-init-v1', task_id: TASK, attempt: 1, task_spec_sha256: H, reason: 'forged' });
  assert.equal(ledger(e2, 'status').body.code, 'CORRUPT');
  const e3 = await env(t); await attempt(e3); await put(join(e3.taskDir, 'task.history-init.json'), 'not json');
  assert.equal(ledger(e3, 'status').body.code, 'CORRUPT');
});
test('D4 a legacy record (no marker, no directory) is readable but not dispatchable until migrated with an explicit confirmation', async (t) => {
  const e = await env(t); await attempt(e);
  await rm(join(e.taskDir, 'task.transitions'), { recursive: true, force: true }); await rm(join(e.taskDir, 'task.history-init.json'));
  const st = ledger(e, 'status'); assert.equal(st.exit, 0); assert.equal(st.body.status, 'READY'); assert.equal(st.body.history_unverified, true);
  const cd = ledger(e, 'check-dispatch'); assert.equal(cd.body.ok, false); assert.equal(cd.body.code, 'HISTORY_UNVERIFIED'); assert.equal(cd.body.redispatch_allowed, false);
  const pf = preflight(e); const file = await recordFile(e, pf);
  const d = deliver(e, 1, file); assert.equal(d.exit, 4); assert.equal(d.body.code, 'HISTORY_UNVERIFIED'); assert.equal(ledger(e, 'status').body.dispatch_count, 0);
  const rec = ledger(e, 'recover'); assert.equal(rec.body.action, 'READY_NOT_DISPATCHABLE'); assert.equal(rec.body.blocked_by, 'HISTORY_UNVERIFIED'); assert.equal(rec.body.redispatch_allowed, false);
  // migration needs the explicit flag
  const noFlag = ledger(e, 'migrate-history'); assert.equal(noFlag.exit, 2); assert.equal(ledger(e, 'status').body.history_unverified, true);
  const ok = ledger(e, 'migrate-history', 1, '--confirm-no-prior-dispatch'); assert.equal(ok.exit, 0, JSON.stringify(ok.body)); assert.equal(ok.body.result, 'MIGRATED');
  assert.equal(ledger(e, 'check-dispatch').body.ok, true);
  assert.equal(ledger(e, 'migrate-history', 1, '--confirm-no-prior-dispatch').body.result, 'NOT_NEEDED');
});
test('D4 a legacy record whose directory still exists is read as before; migration never touches a record with real history', async (t) => {
  const e = await env(t); await attempt(e); await rm(join(e.taskDir, 'task.history-init.json'));
  assert.equal(ledger(e, 'status').body.history_unverified, undefined); assert.equal(ledger(e, 'check-dispatch').body.ok, true);
  const e2 = await env(t); await attempt(e2);
  const pf = preflight(e2); assert.equal(deliver(e2, 1, await recordFile(e2, pf)).exit, 0);
  const mig = ledger(e2, 'migrate-history', 1, '--confirm-no-prior-dispatch'); assert.equal(mig.body.result, 'NOT_NEEDED'); // history intact: nothing is re-initialized
  assert.equal(ledger(e2, 'status').body.status, 'DELIVERING'); assert.equal(ledger(e2, 'status').body.dispatch_count, 1);
});
test('D4 stated limit: deleting BOTH the marker and the directory of a dispatched task is indistinguishable from a legacy record ONLY when its delivery confirmation is gone too (LEDGER_TAMPER_RESISTANCE = NOT_GUARANTEED)', async (t) => {
  const e = await env(t); await attempt(e);
  const pf = preflight(e); assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
  await rm(join(e.taskDir, 'task.history-init.json')); await rm(join(e.taskDir, 'task.transitions'), { recursive: true, force: true });
  // PKG-5 Round 4 (R3-2): while the delivery confirmation survives, the removed history is recognised as removed: HISTORY_BLOCKED, and the operator flag cannot override it.
  assert.equal(ledger(e, 'migrate-history', 1, '--confirm-no-prior-dispatch').body.code, 'HISTORY_BLOCKED'); assert.equal(ledger(e, 'check-dispatch').body.ok, false);
  // The remaining, disclosed limit: with ALL evidence gone (the confirmation too) the record is indistinguishable from a legacy one. Not dispatchable by default; the only control left is the
  // operator's explicit confirmation, an assertion the package cannot verify. This test pins that this limit exists and is documented.
  await rm(join(e.taskDir, 'task.delivery-confirmed.json'));
  assert.equal(ledger(e, 'status').body.history_unverified, true); assert.equal(ledger(e, 'check-dispatch').body.code, 'HISTORY_UNVERIFIED');
  const mig = ledger(e, 'migrate-history', 1, '--confirm-no-prior-dispatch'); assert.equal(mig.body.ok, true);
});
test('D4 DUPLICATE_SAME is a repeat, not a new dispatch qualification', async (t) => {
  const e = await env(t); const { rec } = await attempt(e);
  const pf = preflight(e); assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
  const again = run(ledgerCli, 'create', '--base', e.base, '--input', join(e.dir, 'input.json'));
  assert.equal(again.exit, 0); assert.equal(again.body.result, 'DUPLICATE_SAME'); assert.equal(again.body.task_spec_sha256, rec.task_spec_sha256);
  const cd = ledger(e, 'check-dispatch'); assert.equal(cd.body.ok, false); assert.equal(cd.body.code, 'UNCERTAIN');
  assert.equal(ledger(e, 'status').body.dispatch_count, 1);
});

// ---------------------------------------------------------------- D6: replacement attempt 2 completes the full CLI flow
test('D6 attempt 2 full flow: create, check-dispatch, preflight --attempt 2, deliver --attempt 2', async (t) => {
  const e = await env(t); await attempt(e, 1); await reject(e, 1);
  const two = await attempt(e, 2, { ledgerUntil: '2030-06-01T00:00:00Z' }); assert.equal(two.created.exit, 0, JSON.stringify(two.created.body)); assert.equal(two.created.body.attempt, 2);
  assert.equal(ledger(e, 'check-dispatch', 2).body.ok, true);
  const pf = preflight(e, 2); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); assert.equal(pf.body.record.attempt, 2); assert.equal(pf.body.record.task_spec_sha256, two.rec.task_spec_sha256); assert.equal(pf.body.record.effective_valid_until_utc, '2030-06-01T00:00:00Z');
  const d = deliver(e, 2, await recordFile(e, pf, 'pf2.json')); assert.equal(d.exit, 0, JSON.stringify(d.body)); assert.equal(d.body.attempt, 2); assert.equal(d.body.status, 'DELIVERING');
  assert.equal(ledger(e, 'status', 1).body.status, 'REJECTED'); assert.equal(ledger(e, 'status', 2).body.dispatch_count, 1);
  assert.ok((await readdir(e.taskDir)).includes('task.attempt-2.transitions'));
});
test('D6 an attempt-1 preflight cannot serve attempt 2; specs, authorizations and hashes do not mix across attempts', async (t) => {
  const e = await env(t); const one = await attempt(e, 1); const pf1 = preflight(e, 1); const f1 = await recordFile(e, pf1, 'pf1.json');
  await reject(e, 1);
  const two = await attempt(e, 2); assert.notEqual(one.rec.task_spec_sha256, two.rec.task_spec_sha256);
  const d = deliver(e, 2, f1); assert.equal(d.exit, 3); assert.equal(d.body.code, 'PREFLIGHT_INVALID');
  for (const reason of ['ATTEMPT_MISMATCH', 'TASK_SPEC_HASH_MISMATCH', 'CHILD_AUTHORIZATION_CHANGED']) assert.ok(d.body.reasons.includes(reason), `${reason}: ${JSON.stringify(d.body.reasons)}`);
  untouched(e, 2);
  // the flow CLI reads attempt 2's own files: a record bound to attempt 2 carries attempt 2's child authorization hash, not attempt 1's
  const pf2 = preflight(e, 2); assert.notEqual(pf2.body.record.child_authorization_sha256, pf1.body.record.child_authorization_sha256);
  // --attempt must match the task record's own attempt
  const bad = run(flowCli, ...preflightArgs(e, 2, iso(-2)).map((a, i, all) => (all[i - 1] === '--attempt' ? '1' : a))); assert.notEqual(bad.exit, 0);
});
test('D6 creating a new attempt cannot bypass an unresolved earlier attempt or the cumulative dispatch quota', async (t) => {
  // READY
  let e = await env(t); await attempt(e, 1);
  let r = (await attempt(e, 2)).created; assert.equal(r.exit !== 0, true); assert.equal(r.body.code, 'CONFLICT'); assert.match(r.body.message, /READY/);
  // STOPPED_UNCERTAIN
  e = await env(t); await attempt(e, 1); const pf = preflight(e); assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
  r = (await attempt(e, 2)).created; assert.equal(r.body.code, 'CONFLICT'); assert.match(r.body.message, /DELIVERING/);
  assert.equal(ledger(e, 'uncertain', 1, '--expected-version', '2', '--reason', 'host unknown').exit, 0);
  r = (await attempt(e, 2)).created; assert.equal(r.body.code, 'CONFLICT'); assert.match(r.body.message, /STOPPED_UNCERTAIN/);
  assert.equal((await readdir(e.taskDir)).includes('task.attempt-2.json'), false, 'no attempt-2 record was written');
  // a missing earlier attempt
  e = await env(t); r = (await attempt(e, 2)).created; assert.equal(r.exit !== 0, true); assert.match(r.body.message, /attempt 1 is missing/);
  // cumulative quota: one dispatch already used, a replacement asking for three more would exceed the per-task ceiling of 3
  e = await env(t); await attempt(e, 1); await reject(e, 1);
  r = (await attempt(e, 2, { maxDispatches: 3 })).created; assert.equal(r.body.code, 'DISPATCH_LIMIT');
  r = (await attempt(e, 2, { maxDispatches: 2 })).created; assert.equal(r.exit, 0, JSON.stringify(r.body));
});

// ---------------------------------------------------------------- A1: the recover prompt no longer pairs READY_TO_DELIVER with redispatch_allowed false
test('A1 recover names the blocking code instead of READY_TO_DELIVER when dispatch is not allowed', async (t) => {
  const e = await env(t); await attempt(e, 1, { ledgerUntil: '2026-12-01T00:00:00Z' });
  const r = ledger(e, 'recover'); assert.equal(r.body.action, 'READY_NOT_DISPATCHABLE'); assert.equal(r.body.blocked_by, 'AUTH_EXPIRED'); assert.equal(r.body.redispatch_allowed, false);
  const ok = await env(t); await attempt(ok, 1);
  const g = ledger(ok, 'recover'); assert.equal(g.body.action, 'READY_TO_DELIVER'); assert.equal(g.body.redispatch_allowed, true); assert.equal(g.body.blocked_by, undefined);
});
