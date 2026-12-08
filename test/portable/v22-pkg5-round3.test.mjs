// PKG-5 Phase C ROUND 3 regression tests (Lead-implemented; the private acceptance copy stays in lead-private). D9, D10, D12 and invariants I1-I5 across entries.
// Written FIRST as failing reproductions of the Reviewer's new probes against the Round 2 candidate. Real CLIs, real files, real clock.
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

const hookEnv = (extra) => ({ NODE_OPTIONS: `--require ${JSON.stringify(hook)}`, ...extra });
const recheck = (e, n = 1, mode = 'auto-accept-edits') => ledger(e, 'recheck', n, '--router-authorization-file', e.routerAuth, '--observed-runtime-mode', mode);
const status = (e, n = 1) => ledger(e, 'status', n).body;

// ---------------------------------------------------------------- D9 / I2: recheck cannot regain eligibility
test('D9 stale preflight + failed conservative write: deliver is UNCERTAIN and a following recheck must NOT say DIAGNOSTIC_OK', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
  const stamp = iso(-1796); const pf = preflight(e, 1, stamp); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); const file = await recordFile(e, pf);
  const ageEnd = new Date(Date.parse(stamp) + 1800200).toISOString(); // the preflight turns 1800 s old while the reservation is being published
  const d = runEnv(ledgerCli, hookEnv({ AWOS_R3_LINK_SUFFIX: '/000002.json', AWOS_R3_LINK_UNTIL: ageEnd, AWOS_R3_FAIL_SUFFIX: '/000003.json' }), ...deliverArgs(e, 1, file));
  assert.notEqual(d.exit, 0, 'the delivery was not clean: ' + JSON.stringify(d.body));
  const rc = recheck(e);
  assert.notEqual(rc.body.code, 'DIAGNOSTIC_OK', 'recheck must not re-create eligibility from a DELIVERING record whose delivery was uncertain: ' + JSON.stringify({ deliver: d.body, state: status(e), recheck: rc.body }));
  assert.notEqual(rc.exit, 0);
  assert.equal(status(e).dispatch_count <= 1, true);
});
test('D9 a reservation that crossed the effective expiry and whose conservative write failed is not recheckable either', async (t) => {
  const e = await env(t, { routerUntil: iso(+5) }); await attempt(e);
  const pf = preflight(e, 1, iso(-1)); assert.equal(pf.exit, 0, JSON.stringify(pf.body)); const file = await recordFile(e, pf);
  const until = new Date(Date.parse(pf.body.record.effective_valid_until_utc) + 400).toISOString();
  const d = runEnv(ledgerCli, hookEnv({ AWOS_R3_LINK_SUFFIX: '/000002.json', AWOS_R3_LINK_UNTIL: until, AWOS_R3_FAIL_SUFFIX: '/000003.json' }), ...deliverArgs(e, 1, file));
  assert.notEqual(d.exit, 0, JSON.stringify(d.body));
  const rc = recheck(e); assert.notEqual(rc.body.code, 'DIAGNOSTIC_OK', JSON.stringify({ deliver: d.body, state: status(e), recheck: rc.body })); assert.notEqual(rc.exit, 0);
});
test('D9 a normal delivery is still recheckable (DIAGNOSTIC_OK) and recheck changes nothing; a bare DELIVERING record with no valid reservation evidence is refused', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
  const pf = preflight(e); assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
  const ok = recheck(e); assert.equal(ok.exit, 0, JSON.stringify(ok.body)); assert.equal(ok.body.code, 'DIAGNOSTIC_OK'); assert.equal(status(e).version, 2);
  const f = join(e.taskDir, 'task.transitions', '000002.json'); const entry = JSON.parse(await readFile(f, 'utf8'));
  for (const strip of ['preflight_sha256', 'router_authorization_sha256', 'child_authorization_sha256']) { // reservation evidence is incomplete -> never DIAGNOSTIC_OK
    const broken = structuredClone(entry); if (broken.evidence) delete broken.evidence[strip]; await put(f, broken);
    const rc = recheck(e); assert.notEqual(rc.body.code, 'DIAGNOSTIC_OK', `without ${strip}: ` + JSON.stringify(rc.body)); await put(f, entry);
  }
});
test('I2 refused, expired or uncertain reservations never regain eligibility through recheck (STOPPED_UNCERTAIN, READY, CANCELLED, REJECTED)', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
  assert.notEqual(recheck(e).body.code, 'DIAGNOSTIC_OK', 'READY');
  const pf = preflight(e); assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
  assert.equal(ledger(e, 'uncertain', 1, '--expected-version', '2', '--reason', 'unknown').exit, 0);
  assert.notEqual(recheck(e).body.code, 'DIAGNOSTIC_OK', 'STOPPED_UNCERTAIN'); assert.equal(status(e).status, 'STOPPED_UNCERTAIN');
  const e2 = await env(t, { routerUntil: iso(+3600) }); await attempt(e2); assert.equal(ledger(e2, 'withdraw', 1, '--expected-version', '1', '--reason', 'never sent').exit, 0);
  assert.notEqual(recheck(e2).body.code, 'DIAGNOSTIC_OK', 'CANCELLED');
  const e3 = await env(t, { routerUntil: iso(+3600) }); await attempt(e3); await reject(e3, 1);
  assert.notEqual(recheck(e3).body.code, 'DIAGNOSTIC_OK', 'REJECTED');
});

// ---------------------------------------------------------------- D10: the order header is ONE canonical line
async function replacementOrder(e, mutate) { // attempt 1 rejected; attempt 2 is a legitimate replacement whose order text is then mutated (the order hash is bound to the ledger record, so the mutation must be re-bound exactly as the Reviewer did)
  await attempt(e, 1); await reject(e, 1);
  const two = await attempt(e, 2); assert.equal(two.created.exit, 0, JSON.stringify(two.created.body));
  return two;
}
async function twoWithOrder(e, makeOrder) {
  await attempt(e, 1); await reject(e, 1);
  const order = makeOrder(`Task id: ${TASK} (attempt 2). Own authorization id: AUTH-CHILD-2, issued under the parent authorization AUTH-PARENT.\nIssued by the Claude Lead thread T1 for the project /proj.\nWorker: Codex gpt-6-sol, reasoning high, runtimeMode auto-accept-edits (chosen by the router). Soft time limit: 40 minutes.\n\n## 1. Allowed writes (nothing else, ever)\n- src/a.mjs\nYou may read, read-only: AGENTS.md, src/\n`);
  const orderFile = join(e.dir, 'order.attempt-2.md'); await put(orderFile, order);
  const input = { task_id: TASK, attempt: 2, authorization_id: 'AUTH-CHILD-2', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'codex', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], retry_limit: 0, soft_timeout_minutes: 40, acceptance: ['x'], stop_conditions: ['y'], payload: order, created_utc: iso(-600) };
  const inputFile = join(e.dir, 'input.attempt-2.json'); await put(inputFile, input);
  const created = run(ledgerCli, 'create', '--base', e.base, '--input', inputFile); assert.equal(created.exit, 0, JSON.stringify(created.body));
  const rec = JSON.parse(await readFile(join(e.taskDir, 'task.attempt-2.json'), 'utf8'));
  await put(join(e.taskDir, 'authorization.attempt-2.json'), { task_id: TASK, authorization_id: 'AUTH-CHILD-2', attempt: 2, parent_authorization_id: 'AUTH-PARENT', creates_new_owner_authority: false, task_spec_sha256: rec.task_spec_sha256, payload_sha256: rec.payload_sha256, scope: { model: 'gpt-6-sol', reasoning_effort: 'high', runtime_mode: 'auto-accept-edits', write_paths: ['src/a.mjs'], soft_timeout_minutes: 40, project_dir: '/proj', work_read_scope: ['AGENTS.md, src/'], read_allowlist: ['AGENTS.md'] } });
  await put(join(e.taskDir, 'acceptance-basis.attempt-2.json'), createBasis({ task_id: TASK, kind: 'CODE_HIDDEN_TESTS', created_utc: '2026-11-01T00:00:00Z', spec_path: 'order.md', spec_sha256: rec.payload_sha256, items: [{ path: 'hidden/check.mjs', sha256: sha(e.hiddenText) }], uses_worker_helpers: false }));
  await put(join(e.dir, 'parent.attempt-2.json'), { authorization_id: 'AUTH-PARENT', task_id: 'AWOS-PARENT', children: { [TASK]: 'AUTH-CHILD-2' }, dispatch_accounting: { authorized_objectives: 1, authorized_dispatch_attempts: 3, actual_dispatch_attempts: 1 } });
  return orderFile;
}
test('D10 an order that carries BOTH "(attempt 1)" (header) and "(attempt 2)" (quoted later) is refused for attempt 2 by preflight, and deliver cannot persist it', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) });
  const wrongHeader = (good) => good.replace('(attempt 2)', '(attempt 1)') + `\nHistorical label quoted for comparison: Task id: ${TASK} (attempt 2)\n`;
  await twoWithOrder(e, wrongHeader);
  const pf = preflight(e, 2);
  assert.notEqual(pf.exit, 0, 'the header says attempt 1: preflight --attempt 2 must refuse: ' + JSON.stringify(pf.body));
  assert.ok(pf.body.findings?.some((f) => f.code === 'ORDER_HEADER_MISMATCH' || f.code === 'ORDER_HASH_MISMATCH'), JSON.stringify(pf.body));
  const d = deliver(e, 2, join(e.dir, 'does-not-exist.json')); assert.notEqual(d.exit, 0); assert.equal(status(e, 2).status, 'READY'); assert.equal(status(e, 2).dispatch_count, 0);
});
test('D10 the header is parsed strictly: a correct header text that is not the single canonical first header line is refused; the canonical order passes', async (t) => {
  const variants = {
    'target string only in a later quoted line, header names another attempt': (g) => g.replace('(attempt 2)', '(attempt 3)') + `\nquoted: Task id: ${TASK} (attempt 2)\n`,
    'canonical text buried after a preface line': (g) => `Preface line.\n${g}`,
    'two full header lines (the second quoted at line start)': (g) => `${g}\nTask id: ${TASK} (attempt 1). quoted\n`,
    'no header line at all (only mid-line mention)': (g) => `Note: ${g}`,
    'header for a different task id with the right attempt label quoted later': (g) => g.replace(`Task id: ${TASK}`, 'Task id: AWOS-OTHER') + `\nquoted: Task id: ${TASK} (attempt 2)\n`,
    'attempt label with extra digits (attempt 2x)': (g) => g.replace('(attempt 2)', '(attempt 2x)'),
  };
  for (const [name, mutate] of Object.entries(variants)) {
    const e = await env(t, { routerUntil: iso(+3600) }); await twoWithOrder(e, mutate);
    const pf = preflight(e, 2); assert.notEqual(pf.exit, 0, `${name}: ` + JSON.stringify(pf.body));
  }
  const titled = await env(t, { routerUntil: iso(+3600) }); await twoWithOrder(titled, (g) => `# Title line\n\n${g}`); assert.equal(preflight(titled, 2).exit, 0, 'one Markdown title line before the header is allowed');
  const ok = await env(t, { routerUntil: iso(+3600) }); await twoWithOrder(ok, (g) => g);
  const pf = preflight(ok, 2); assert.equal(pf.exit, 0, 'the canonical replacement order passes: ' + JSON.stringify(pf.body));
  assert.equal(deliver(ok, 2, await recordFile(ok, pf, 'pf2.json')).exit, 0);
});
test('D10 attempt 1 with the same defect (header says attempt 2, attempt 1 quoted later) is refused too', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); const one = await attempt(e, 1);
  const f = join(e.dir, 'order-bad.md'); await put(f, one.rec ? (await readFile(one.orderFile, 'utf8')).replace('(attempt 1)', '(attempt 2)') + `\nquoted: Task id: ${TASK} (attempt 1)\n` : '');
  const r = run(flowCli, ...preflightArgs(e, 1, iso(-2), f)); assert.notEqual(r.exit, 0, JSON.stringify(r.body));
});

// ---------------------------------------------------------------- D12 / I3 / I4: surviving history evidence forbids a fresh start
async function stoppedUncertain(e) { // READY -> DELIVERING -> STOPPED_UNCERTAIN (dispatch_count 1, redispatch not allowed), the Reviewer's starting state
  const pf = preflight(e); assert.equal(deliver(e, 1, await recordFile(e, pf)).exit, 0);
  assert.equal(ledger(e, 'recover', 1).exit, 0); const s = status(e); assert.equal(s.status, 'STOPPED_UNCERTAIN'); assert.equal(s.dispatch_count, 1); return pf;
}
const freshCreate = (e, n = 1) => run(ledgerCli, 'create', '--base', e.base, '--input', join(e.dir, sfx(n, 'input', 'json')));
const assertNotFresh = (e, r, label) => {
  assert.equal(r.exit === 0 && ['CREATED'].includes(r.body.result), false, `${label}: create must not report CREATED: ` + JSON.stringify(r.body));
  const cd = ledger(e, 'check-dispatch', 1); assert.equal(cd.body.ok, false, `${label}: check-dispatch must refuse: ` + JSON.stringify(cd.body)); assert.equal(cd.body.redispatch_allowed === true, false);
};
test('D12 STOPPED_UNCERTAIN v3 with the history directory AND the record file gone but the marker surviving: create is never CREATED/READY and a second reservation never persists', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); const pf = await stoppedUncertain(e);
  const file = await recordFile(e, pf, 'pf-orig.json');
  await rename(join(e.taskDir, 'task.transitions'), join(e.dir, 'scratch-transitions')); await rename(join(e.taskDir, 'task.json'), join(e.dir, 'scratch-record.json'));
  assert.ok((await readdir(e.taskDir)).includes('task.history-init.json'), 'the marker survives');
  const r = freshCreate(e); assertNotFresh(e, r, 'marker-only');
  const d = deliver(e, 1, file); assert.notEqual(d.exit, 0, 'a second reservation must not persist: ' + JSON.stringify(d.body)); assert.notEqual(d.body.result, 'PERSISTED');
  const names = await readdir(e.taskDir); assert.equal(names.includes('task.json') && status(e).status === 'READY', false, 'no brand-new READY record may appear');
});
test('D12 marker survives together with the record but without the history directory: create/check/deliver/recover/migrate all stay conservative (I3: the consumed count is never reset)', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); const pf = await stoppedUncertain(e); const file = await recordFile(e, pf, 'pf-orig.json');
  await rename(join(e.taskDir, 'task.transitions'), join(e.dir, 'scratch-transitions'));
  for (const [label, r] of [['create', freshCreate(e)], ['migrate-history', ledger(e, 'migrate-history', 1, '--confirm-no-prior-dispatch')], ['recover', ledger(e, 'recover', 1)], ['deliver', deliver(e, 1, file)]]) assert.notEqual(r.exit, 0, `${label}: ` + JSON.stringify(r.body));
  assert.equal(ledger(e, 'check-dispatch', 1).body.ok, false);
  await rename(join(e.dir, 'scratch-transitions'), join(e.taskDir, 'task.transitions')); const s = status(e); assert.equal(s.status, 'STOPPED_UNCERTAIN'); assert.equal(s.dispatch_count, 1, 'nothing reset the consumed count');
});
test('D12 any surviving evidence for the same task id and attempt forbids a fresh start: transitions with entries only; marker only; a replacement attempt marker only', async (t) => {
  // (a) only transition entries survive
  const a = await env(t, { routerUntil: iso(+3600) }); await attempt(a); await stoppedUncertain(a);
  await rm(join(a.taskDir, 'task.json')); await rm(join(a.taskDir, 'task.history-init.json'));
  assertNotFresh(a, freshCreate(a), 'entries only');
  // (b) only the marker survives (record + directory deleted), the Reviewer's exact starting point without a recorded stop
  const b = await env(t, { routerUntil: iso(+3600) }); await attempt(b);
  await rm(join(b.taskDir, 'task.transitions'), { recursive: true }); await rm(join(b.taskDir, 'task.json'));
  assertNotFresh(b, freshCreate(b), 'marker only (READY)');
  // (c) the replacement attempt's marker survives alone while attempt 1 is REJECTED
  const c = await env(t, { routerUntil: iso(+3600) }); await attempt(c, 1); await reject(c, 1); await attempt(c, 2);
  await rm(join(c.taskDir, 'task.attempt-2.transitions'), { recursive: true }); await rm(join(c.taskDir, 'task.attempt-2.json'));
  const r = freshCreate(c, 2); assert.equal(r.exit === 0 && r.body.result === 'CREATED', false, JSON.stringify(r.body));
});
test('D12 a record with a lost marker and lost history is NOT silently rebuilt (existing D4/D8 guarantee), and the legitimate paths still work: normal create, DUPLICATE_SAME, replacement after REJECTED, withdraw then replace', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); const one = await attempt(e); assert.equal(one.created.body.result, 'CREATED');
  assert.equal(freshCreate(e).body.result, 'DUPLICATE_SAME');
  await reject(e, 1); const two = await attempt(e, 2); assert.equal(two.created.exit, 0, JSON.stringify(two.created.body));
  const e2 = await env(t, { routerUntil: iso(+3600) }); await attempt(e2); assert.equal(ledger(e2, 'withdraw', 1, '--expected-version', '1', '--reason', 'never sent').exit, 0);
  assert.equal((await attempt(e2, 2)).created.exit, 0);
  const e3 = await env(t); await attempt(e3); await rm(join(e3.taskDir, 'task.transitions'), { recursive: true }); await rm(join(e3.taskDir, 'task.history-init.json'));
  const rebuilt = freshCreate(e3); assert.notEqual(rebuilt.exit, 0); assert.equal(ledger(e3, 'check-dispatch', 1).body.ok, false);
});

// ---------------------------------------------------------------- implementation tests (Round 3): the delivery confirmation and the strict header parser
const confirmFile = (e, n = 1) => join(e.taskDir, n === 1 ? 'task.delivery-confirmed.json' : `task.attempt-${n}.delivery-confirmed.json`);
test('D9 a clean deliver writes a confirmation bound to the reservation; recheck needs it, and refuses when it is missing, altered, or belongs to another reservation', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e);
  assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0);
  const text = await readFile(confirmFile(e), 'utf8'); const c = JSON.parse(text);
  assert.equal(c.schema, 'awos-delivery-confirmed-v1'); assert.equal(c.version, 2); assert.equal(c.tip_sha256, status(e).tip_sha256);
  assert.equal(recheck(e).body.code, 'DIAGNOSTIC_OK');
  await rm(confirmFile(e)); const gone = recheck(e); assert.equal(gone.body.code, 'DELIVERY_NOT_CONFIRMED'); assert.equal(gone.exit, 3, 'a refusal is a non-zero exit');
  for (const [name, mutate] of Object.entries({ tip: (x) => ({ ...x, tip_sha256: 'a'.repeat(64) }), version: (x) => ({ ...x, version: 7 }), router: (x) => ({ ...x, router_authorization_sha256: 'b'.repeat(64) }), task: (x) => ({ ...x, task_id: 'AWOS-OTHER' }), attempt: (x) => ({ ...x, attempt: 2 }), schema: (x) => ({ ...x, schema: 'x' }), preflight: (x) => ({ ...x, preflight_sha256: 'nope' }) })) {
    await put(confirmFile(e), mutate(c)); assert.equal(recheck(e).body.code, 'DELIVERY_NOT_CONFIRMED', name);
  }
  await put(confirmFile(e), 'not json'); assert.equal(recheck(e).body.code, 'DELIVERY_NOT_CONFIRMED');
  await put(confirmFile(e), text); assert.equal(recheck(e).body.code, 'DIAGNOSTIC_OK', 'restoring the exact bytes restores it');
  assert.equal(status(e).dispatch_count, 1); assert.equal(status(e).version, 2, 'recheck never changes the ledger');
});
test('D9 a reservation persisted before confirmations existed (no confirmation file) is refused by recheck, conservatively; the ledger is untouched', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0);
  await rm(confirmFile(e)); const rc = recheck(e); assert.equal(rc.body.code, 'DELIVERY_NOT_CONFIRMED'); assert.equal(status(e).status, 'DELIVERING'); assert.equal(status(e).dispatch_count, 1);
  assert.equal(ledger(e, 'recover', 1).body.status, 'STOPPED_UNCERTAIN', 'the documented way out still works');
});
test('D9 if the confirmation itself cannot be written, deliver reports UNCERTAIN (not dispatchable) and recheck refuses', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); const file = await recordFile(e, preflight(e));
  const d = runEnv(ledgerCli, hookEnv({ AWOS_R3_FAIL_SUFFIX: '/task.delivery-confirmed.json' }), ...deliverArgs(e, 1, file));
  assert.notEqual(d.exit, 0, JSON.stringify(d.body)); assert.equal(d.body.code, 'UNCERTAIN'); assert.equal(d.body.status, 'STOPPED_UNCERTAIN', 'Round 4 (R3-1): a confirmation error leaves DELIVERING');
  assert.notEqual(recheck(e).body.code, 'DIAGNOSTIC_OK'); assert.equal(status(e).dispatch_count, 1);
  assert.equal(check(e).ok, false, 'a second deliver is blocked as before');
});
const check = (e, n = 1) => ledger(e, 'check-dispatch', n).body;
test('D12 a surviving delivery confirmation is history evidence too: with the record, marker and directory gone, create is refused and nothing is deleted', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e); assert.equal(deliver(e, 1, await recordFile(e, preflight(e))).exit, 0);
  await rm(join(e.taskDir, 'task.transitions'), { recursive: true }); await rm(join(e.taskDir, 'task.history-init.json')); await rm(join(e.taskDir, 'task.json'));
  const r = freshCreate(e); assert.equal(r.exit === 0 && r.body.result === 'CREATED', false, JSON.stringify(r.body)); assert.equal(r.body.code, 'HISTORY_BLOCKED');
  assert.ok((await readdir(e.taskDir)).includes('task.delivery-confirmed.json')); assert.equal((await readdir(e.taskDir)).includes('task.json'), false, 'no record was published');
});
test('D12 create of a matching record over a surviving marker is refused for every attempt number, and an empty fresh directory still creates normally', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); await attempt(e, 1); await reject(e, 1); await attempt(e, 2);
  await rm(join(e.taskDir, 'task.attempt-2.json')); const r = freshCreate(e, 2); assert.equal(r.body.code, 'HISTORY_BLOCKED', JSON.stringify(r.body));
  const e2 = await env(t); await mkdir(join(e2.taskDir, 'task.transitions')); const ok = await attempt(e2, 1); assert.equal(ok.created.exit, 0, 'an empty transitions directory alone is not evidence'); assert.equal(ok.created.body.result, 'CREATED');
});
test('D10 parseOrderHeader: one canonical line, optional single title line; everything else is null', () => {
  const h = (a, auth = 'AUTH-1') => `Task id: T-1 (attempt ${a}). Own authorization id: ${auth}, issued under the parent authorization AUTH-P.`;
  assert.deepEqual(parseOrderHeader(`${h(2)}\nrest`), { task_id: 'T-1', attempt: 2, authorization_id: 'AUTH-1', line: h(2) });
  assert.equal(parseOrderHeader(`# Title\n\n${h(1)}\n`)?.attempt, 1);
  for (const bad of [`${h(1)}\nTask id: T-1 (attempt 2). Own authorization id: AUTH-1, x`, `x\n${h(1)}`, `# a\n# b\n${h(1)}`, `Note: ${h(1)}`, h('0'), h('01'), h('2x'), h('-1'), h('1234567890'), `Task id: T-1 (attempt 1) Own authorization id: A, x`, `Task id: T-1 (attempt 1). Own authorization id: AUTH 1, x`, '', 'no header', null, undefined, 42])
    assert.equal(parseOrderHeader(bad), null, JSON.stringify(bad));
});
test('I5 the model/effort/mode line must be the order\'s own Worker line, not a quoted one', async (t) => {
  const e = await env(t, { routerUntil: iso(+3600) }); const a = await attempt(e);
  const f = join(e.dir, 'order-quoted.md'); const text = await readFile(a.orderFile, 'utf8');
  await put(f, text.replace('Worker: Codex gpt-6-sol, reasoning high', 'Worker: Codex gpt-6-sol, reasoning low') + '\nquoted: gpt-6-sol, reasoning high, runtimeMode auto-accept-edits\n');
  const r = run(flowCli, ...preflightArgs(e, 1, iso(-2), f)); assert.notEqual(r.exit, 0); assert.ok(r.body.findings.some((x) => x.code === 'ORDER_HEADER_MISMATCH'), JSON.stringify(r.body.findings));
});
