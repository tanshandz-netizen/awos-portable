import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createBasis } from '../../core/v22-basis.mjs';
import { decideFollowUp } from '../../core/v22-fallback.mjs';
import { preflightValidUntilUtc } from '../../core/v22-flow.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
const flowCli = join(project, 'cli/commands/v22-flow-cli.mjs');
const ledgerCli = join(project, 'cli/commands/v22-ledger-cli.mjs');
const plannerCli = join(project, 'cli/commands/v22-planner-cli.mjs');
const routerCli = join(project, 'cli/commands/v22-router-cli.mjs');
const acceptCli = join(project, 'cli/commands/v22-accept-cli.mjs');
const catalog = join(project, 'test/portable/fixtures/router/catalog.json');
const providers = join(project, 'test/portable/fixtures/router/providers.json');
const TASK = 'AWOS-FLOW-CLI-TEST';
const H = 'a'.repeat(64);
const T0 = '2026-12-06T12:00:00Z';
const T1 = '2026-12-06T12:01:00Z';
const T2 = '2026-12-06T12:02:00Z';
const T3 = '2026-12-06T12:03:00Z';
const sha = value => createHash('sha256').update(value).digest('hex');
const put = (path, value) => writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
async function temp(t) { const dir = await mkdtemp(join(tmpdir(), 'awos-flow-cli-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
function run(cli, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^[^\n]*\n$/);
  return { exit: result.status, body: JSON.parse(result.stdout) };
}
// P5-A-R1: the order text now has to agree with the task record, the authorization and the parent (check set version 2).
const ORDER = `Task id: ${TASK} (attempt 1). Own authorization id: AUTH-CHILD, issued under the parent authorization AUTH-PARENT.\nIssued by the Claude Lead thread T1 for the project /proj.\nWorker: Codex gpt-6-sol, reasoning high, runtimeMode auto-accept-edits (chosen by the router). Soft time limit: 40 minutes.\n\n## 1. Allowed writes (nothing else, ever)\n- src/a.mjs\nYou may read, read-only: AGENTS.md, src/\n`;
async function fixture(t) {
  const dir = await temp(t), root = join(dir, 'root'), base = join(dir, 'base'), taskDir = join(base, TASK);
  await mkdir(join(root, 'hidden'), { recursive: true });
  await mkdir(taskDir, { recursive: true });
  const hidden = join(root, 'hidden/check.mjs'), source = 'export const pass = true;\n';
  await put(hidden, source);
  const paths = Object.fromEntries(['plan', 'judgement', 'router', 'routerAuth', 'parent', 'order', 'slots'].map(x => [x, join(dir, `${x}.json`)]));
  const record = { task_id: TASK, attempt: 1, authorization_valid_until_utc: '2030-01-01T00:00:00Z' /* PKG-5 D1/D6: the preflight judges the ledger expiry and binds the attempt */, authorization_id: 'AUTH-CHILD', target: { provider_instance: 'example-worker', model: 'gpt-6-sol', reasoning_effort: 'high' }, runtime_mode: 'auto-accept-edits', allowed_paths: ['src/a.mjs'], task_spec_sha256: H, payload_sha256: sha(ORDER), soft_timeout_minutes: 40, status: 'READY', version: 1, created_utc: T0 };
  const child = { task_id: TASK, authorization_id: 'AUTH-CHILD', parent_authorization_id: 'AUTH-PARENT', creates_new_owner_authority: false, task_spec_sha256: H, payload_sha256: record.payload_sha256, scope: { model: 'gpt-6-sol', reasoning_effort: 'high', runtime_mode: 'auto-accept-edits', write_paths: ['src/a.mjs'], soft_timeout_minutes: 40, project_dir: '/proj', work_read_scope: ['AGENTS.md, src/'], read_allowlist: ['AGENTS.md'] } };
  const basis = createBasis({ task_id: TASK, kind: 'CODE_HIDDEN_TESTS', created_utc: T1, spec_path: 'order.md', spec_sha256: record.payload_sha256, items: [{ path: 'hidden/check.mjs', sha256: sha(source) }], uses_worker_helpers: false });
  await put(join(taskDir, 'task.json'), record);
  await put(join(taskDir, 'authorization.json'), child);
  await put(join(taskDir, 'acceptance-basis.json'), basis);
  await put(paths.plan, { ok: true, plan: { packages: [{ id: 'P1', mode: 'worker', task_id: TASK }] } });
  await put(paths.judgement, { task_id: TASK, recorded_utc: T0, recorded_before_router_run: true });
  await put(paths.router, { ok: true, decision: { task_id: TASK, primary: { provider: 'example-worker', model: 'gpt-6-sol', effort: 'high', runtime_mode: 'auto-accept-edits' } } });
  await put(paths.routerAuth, { providers: ['example-worker'], models: ['luna', 'sol', 'astra'], max_effort: 'xhigh', runtime_modes: ['approval-required', 'auto-accept-edits'], max_concurrency: 2, valid_until_utc: '2030-12-31T00:00:00Z' }); // M2-T02; PKG-5 D1: the router authorization expiry is judged by the preflight
  await put(paths.parent, { authorization_id: 'AUTH-PARENT', task_id: 'AWOS-PARENT', children: { [TASK]: 'AUTH-CHILD' }, dispatch_accounting: { authorized_objectives: 1, authorized_dispatch_attempts: 3, actual_dispatch_attempts: 0 } });
  await put(paths.order, ORDER);
  await put(paths.slots, { capacity: 2, entries: [] });
  const args = ['preflight', '--base', base, '--root', root, '--task', TASK, '--plan-file', paths.plan, '--judgement-file', paths.judgement, '--router-file', paths.router, '--router-run-utc', T1, '--parent-authorization-file', paths.parent, '--order-file', paths.order, '--slots-file', paths.slots, '--as-of', T2, '--router-authorization-file', paths.routerAuth];
  return { dir, root, base, taskDir, hidden, paths, record, child, basis, args };
}
const flow = f => run(flowCli, ...f.args);
const basis = f => run(flowCli, 'basis-check', '--root', f.root, '--basis-file', join(f.taskDir, 'acceptance-basis.json'));

test('an old-format parent (no dispatch_accounting) is incompatible input and exits 2 (P5-A-R1)', async t => { const f = await fixture(t); await put(f.paths.parent, { authorization_id: 'AUTH-PARENT', task_id: 'AWOS-PARENT' }); const r = flow(f); assert.equal(r.exit, 2); });
test('the combined result and record carry check set version 3 with 31 accounted checks (P5-A-R1, M2-T02)', async t => { const f = await fixture(t); const r = flow(f); assert.equal(r.exit, 0, JSON.stringify(r.body)); assert.equal(r.body.record.check_set_version, 3); assert.equal(r.body.record.result.passed.length + r.body.record.result.findings.length, 31); });
test('parent children may be strings or objects with authorization_id (P5-A-R1)', async t => { const f = await fixture(t); const p = JSON.parse(await readFile(f.paths.parent, 'utf8')); p.children = { [TASK]: { authorization_id: 'AUTH-CHILD', scope: 'x' } }; await put(f.paths.parent, p); const r = flow(f); assert.equal(r.exit, 0, JSON.stringify(r.body)); p.children = { [TASK]: { authorization_id: 'AUTH-OTHER' } }; await put(f.paths.parent, p); const bad = flow(f); assert.equal(bad.exit, 3); assert(bad.body.findings.some(x => x.code === 'PARENT_CHILD_NOT_LISTED')); });
// M2-T02: Provider instance consistency is part of the ordinary preflight (check set version 3), fed by the router decision and the router authorization file.
test('preflight accepts consistent Provider instances and lists the Provider check as passed (M2-T02)', async t => { const f = await fixture(t), r = flow(f); assert.equal(r.exit, 0, JSON.stringify(r.body)); assert.ok(r.body.passed.includes('PROVIDER_INSTANCE_MISMATCH')); assert.equal(r.body.record.check_set_version, 3); });
test('preflight BLOCKs when the router primary Provider differs from the task record (M2-T02)', async t => { const f = await fixture(t); await put(f.paths.router, { ok: true, decision: { task_id: TASK, primary: { provider: 'other-instance', model: 'gpt-6-sol', effort: 'high', runtime_mode: 'auto-accept-edits' } } }); const r = flow(f); assert.equal(r.exit, 3); const x = r.body.findings.find(y => y.code === 'PROVIDER_INSTANCE_MISMATCH'); assert.ok(x); assert.equal(x.severity, 'BLOCK'); assert.match(x.detail, /PROVIDER_ROUTER_MISMATCH/); assert.equal(r.body.ok, false); });
test('preflight BLOCKs when the task Provider is not in the authorization list (M2-T02)', async t => { const f = await fixture(t); await put(f.paths.routerAuth, { providers: ['someone-else'], valid_until_utc: '2030-12-31T00:00:00Z' }); const r = flow(f); assert.equal(r.exit, 3); const x = r.body.findings.find(y => y.code === 'PROVIDER_INSTANCE_MISMATCH'); assert.ok(x); assert.match(x.detail, /PROVIDER_NOT_AUTHORIZED/); });
test('preflight BLOCKs when the router decision carries no Provider id, and exits 2 on a malformed authorization list (M2-T02)', async t => {
  const f = await fixture(t); await put(f.paths.router, { ok: true, decision: { task_id: TASK, primary: { model: 'gpt-6-sol', effort: 'high', runtime_mode: 'auto-accept-edits' } } });
  const r = flow(f); assert.equal(r.exit, 3); assert.match(r.body.findings.find(y => y.code === 'PROVIDER_INSTANCE_MISMATCH').detail, /PROVIDER_ID_INVALID/);
  const g = await fixture(t); await put(g.paths.routerAuth, { providers: 'example-worker', valid_until_utc: '2030-12-31T00:00:00Z' }); assert.equal(flow(g).exit, 2);
});
test('preflight requires --router-authorization-file (M2-T02)', async t => { const f = await fixture(t); const args = f.args.slice(0, f.args.indexOf('--router-authorization-file')); const r = run(flowCli, ...args); assert.equal(r.exit, 2); });
test('help is exact', () => assert.deepEqual(run(flowCli, '--help'), { exit: 0, body: { ok: true, commands: ['preflight', 'basis-check', 'provider-check'] } }));
test('preflight happy path has exact keys and all checks pass', async t => { const f = await fixture(t), r = flow(f); assert.equal(r.exit, 0); assert.deepEqual(Object.keys(r.body), ['ok', 'command', 'task_id', 'findings', 'passed', 'record', 'validity']); /* PKG-4 item 9: validity added deliberately */ assert.equal(r.body.findings.length, 0); assert.equal(r.body.passed.length, 31); }); // 21 base checks + 9 consistency checks + 1 Provider instance check (check set version 3)
test('a highest-version transition supplies status and version, and DELIVERING supplies deliver time', async t => {
  const f = await fixture(t), tx = join(f.taskDir, 'task.transitions'); await mkdir(tx);
  await put(join(tx, '2.json'), { version: 2, to: 'DELIVERING', at: T2 });
  assert.equal(flow(f).exit, 0);
  await put(join(tx, '10.json'), { version: 10, to: 'RECEIPT_RECORDED', at: T3 });
  const r = flow(f); assert.equal(r.exit, 3); assert(r.body.findings.some(x => x.code === 'LEDGER_STATE_UNEXPECTED'));
});
for (const [name, edit, code] of [
  ['plan', async f => put(f.paths.plan, { ok: false, plan: { packages: [] } }), 'PLAN_NOT_OK'],
  ['judgement time', async f => put(f.paths.judgement, { task_id: TASK, recorded_utc: T2, recorded_before_router_run: true }), 'JUDGEMENT_NOT_BEFORE_ROUTER'],
  ['router target', async f => put(f.paths.router, { ok: true, decision: { task_id: TASK, primary: { model: 'gpt-6-luna', effort: 'high', runtime_mode: 'auto-accept-edits' } } }), 'ROUTER_TARGET_MISMATCH'],
  ['parent link', async f => put(join(f.taskDir, 'authorization.json'), { ...f.child, parent_authorization_id: 'WRONG' }), 'AUTH_PARENT_LINK'],
  ['owner authority', async f => put(join(f.taskDir, 'authorization.json'), { ...f.child, creates_new_owner_authority: true }), 'AUTH_CREATES_OWNER_AUTHORITY'],
  ['order hash', async f => put(f.paths.order, 'different order'), 'ORDER_HASH_MISMATCH'],
  ['slots', async f => put(f.paths.slots, { capacity: 1, entries: [{ task_id: 'AWOS-OTHER', state: 'OCCUPIED_RUNNING' }] }), 'SLOT_CAPACITY'],
  ['basis missing', async f => rm(join(f.taskDir, 'acceptance-basis.json')), 'BASIS_MISSING'],
  ['basis drift', async f => put(f.hidden, 'changed'), 'BASIS_HASH_DRIFT'],
  ['bad correction', async f => put(join(f.taskDir, 'acceptance-basis.json'), { ...f.basis, corrections: [{ utc: T2, path: 'hidden/check.mjs', old_sha256: H, new_sha256: H, reason: 'short', attribution: 'X' }] }), 'BASIS_CORRECTION_INVALID'],
]) test(`preflight blocks ${name}`, async t => { const f = await fixture(t); await edit(f); const r = flow(f); assert.equal(r.exit, 3, JSON.stringify(r.body)); assert(r.body.findings.some(x => x.code === code), JSON.stringify(r.body)); });
test('worker helper warning alone is exit 0', async t => { const f = await fixture(t); await put(join(f.taskDir, 'acceptance-basis.json'), { ...f.basis, uses_worker_helpers: true }); const r = flow(f); assert.equal(r.exit, 0); assert.deepEqual(r.body.findings.map(x => [x.code, x.severity]), [['BASIS_USES_WORKER_HELPERS', 'WARN']]); });
test('missing basis item is drift with zero digest in preflight', async t => { const f = await fixture(t); await rm(f.hidden); const r = flow(f); assert.equal(r.exit, 3); assert(r.body.findings.some(x => x.code === 'BASIS_HASH_DRIFT')); });
test('basis-check happy path and annotations', async t => { const f = await fixture(t); await put(join(f.taskDir, 'acceptance-basis.json'), { ...f.basis, spec_history: [], bootstrap_note: 'seed' }); const r = basis(f); assert.equal(r.exit, 0); assert.deepEqual(r.body.annotations, ['bootstrap_note', 'spec_history']); assert.deepEqual(r.body.verify.matches, ['hidden/check.mjs']); });
test('basis-check silent edit', async t => { const f = await fixture(t); await put(f.hidden, 'changed'); const r = basis(f); assert.equal(r.exit, 3); assert.equal(r.body.verify.drift[0].kind, 'SILENT_EDIT'); });
test('basis-check missing item', async t => { const f = await fixture(t); await rm(f.hidden); const r = basis(f); assert.equal(r.exit, 3); assert.equal(r.body.verify.drift[0].kind, 'MISSING'); });
test('basis-check invalid record does not hash items', async t => { const f = await fixture(t); await put(join(f.taskDir, 'acceptance-basis.json'), { ...f.basis, schema: 'wrong' }); const r = basis(f); assert.equal(r.exit, 3); assert.equal(r.body.validation.ok, false); assert.deepEqual(r.body.verify, { ok: false, drift: [], matches: [] }); });
for (const [name, make] of [
  ['relative path', f => f.args.map((x, i) => i === 2 ? 'relative' : x)],
  ['missing option', f => f.args.slice(0, -2)],
  ['duplicate option', f => [...f.args, '--task', TASK]],
  ['unknown option', f => [...f.args, '--unknown', 'x']],
  ['bad timestamp', f => f.args.map((x, i) => x === '--as-of' ? x : (f.args[i - 1] === '--as-of' ? 'yesterday' : x))],
  ['bad task id', f => f.args.map((x, i) => f.args[i - 1] === '--task' ? 'wrong' : x)],
]) test(`usage error: ${name}`, async t => { const f = await fixture(t), r = run(flowCli, ...make(f)); assert.equal(r.exit, 2); assert.equal(r.body.code, 'USAGE'); });
test('invalid JSON is input error', async t => { const f = await fixture(t); await put(f.paths.plan, '{'); const r = flow(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('oversize JSON is input error', async t => { const f = await fixture(t); await put(f.paths.plan, ' '.repeat(1_000_001)); const r = flow(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('oversize order is input error', async t => { const f = await fixture(t); await put(f.paths.order, 'x'.repeat(1_000_001)); const r = flow(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('missing required JSON file is input error', async t => { const f = await fixture(t); await rm(f.paths.plan); const r = flow(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('symlinked item is input error', async t => { const f = await fixture(t), other = join(f.dir, 'other'); await put(other, 'x'); await rm(f.hidden); await symlink(other, f.hidden); const r = flow(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('symlinked item directory is input error', async t => { const f = await fixture(t), other = join(f.dir, 'other'); await mkdir(other); await rm(join(f.root, 'hidden'), { recursive: true }); await symlink(other, join(f.root, 'hidden')); const r = flow(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('parent-segment item path is input error in preflight', async t => { const f = await fixture(t); await put(join(f.taskDir, 'acceptance-basis.json'), { ...f.basis, items: [{ path: '../outside', sha256: H }] }); const r = flow(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('absolute item path is input error', async t => { const f = await fixture(t); await put(join(f.taskDir, 'acceptance-basis.json'), { ...f.basis, items: [{ path: f.hidden, sha256: H }] }); const r = flow(f); assert.equal(r.exit, 2); });
test('basis file must be an object', async t => { const f = await fixture(t); await put(join(f.taskDir, 'acceptance-basis.json'), '[]'); const r = basis(f); assert.equal(r.exit, 2); assert.equal(r.body.code, 'INVALID_INPUT'); });
test('source only imports allowed modules and avoids prohibited APIs', async () => {
  const source = await readFile(flowCli, 'utf8');
  const imports = [...source.matchAll(/^import\s+.*?\s+from\s+['"]([^'"]+)['"]/gm)].map(x => x[1]);
  // PKG-5 Round 2 (D6): the flow CLI imports the ledger's shared replacement-eligibility check (it uses no clock; the forbidden-API list below is unchanged).
  assert.deepEqual(imports.filter(x => !x.startsWith('node:')).sort(), ['../../core/v22-basis.mjs', '../../core/v22-flow.mjs', '../../core/v22-ledger.mjs']);
  for (const forbidden of ['node:child_process', 'process.env', 'Date.now', 'new Date', 'Math.random', 'fetch(']) assert(!source.includes(forbidden));
});

test('nine-step synthetic flow, refusal branch and pre-delivery guard', async t => {
  const dir = await temp(t), root = join(dir, 'root'), base = join(dir, 'base'), task = 'AWOS-E2E-T6', taskDir = join(base, task);
  await mkdir(join(root, 'hidden'), { recursive: true }); await mkdir(join(root, 'src')); await mkdir(join(root, 'test')); await mkdir(base);
  // 1: a single-package requirement becomes the planner input.
  const judgement = { difficulty: 'routine', risk: 'low', size: 'small', dependencies: 'none', acceptance: 'mechanical', needs_write: true };
  const plan = { plan_id: 'PLAN-T6', goal: 'Synthetic integration', packages: [{ id: 'P1', title: 'Implement', mode: 'worker', task_id: task, deliverable: 'two files', acceptance: ['synthetic'], judgement }] };
  const planFile = join(dir, 'plan.json'); await put(planFile, plan);
  // 2: the planner validates the plan and produces a router request.
  const planned = run(plannerCli, 'plan', '--plan', planFile); assert.equal(planned.exit, 0, JSON.stringify(planned.body));
  const planResultFile = join(dir, 'plan-result.json'); await put(planResultFile, planned.body);
  const requests = run(plannerCli, 'route-requests', '--plan', planFile); assert.equal(requests.exit, 0); assert.equal(requests.body.requests.length, 1);
  const requestFile = join(dir, 'request.json'); await put(requestFile, requests.body.requests[0]);
  // 3: route through the existing router with fixed fixtures and time.
  const routeAuth = join(dir, 'route-auth.json'); await put(routeAuth, { providers: ['example-worker'], models: ['luna', 'sol', 'astra'], max_effort: 'xhigh', runtime_modes: ['approval-required', 'auto-accept-edits'], max_concurrency: 2, valid_until_utc: '2030-01-01T00:00:00Z' });
  const routed = run(routerCli, 'route', '--request', requestFile, '--catalog', catalog, '--providers', providers, '--authorization', routeAuth, '--now', T1); assert.equal(routed.exit, 0, JSON.stringify(routed.body));
  const primary = routed.body.decision.primary;
  const routerFile = join(dir, 'router.json'); await put(routerFile, routed.body);
  const judgementFile = join(dir, 'judgement.json'); await put(judgementFile, { task_id: task, recorded_utc: T0, recorded_before_router_run: true });
  // 4: write hidden acceptance material before creating or delivering the ledger task.
  const order = `Task id: ${task} (attempt 1). Own authorization id: AUTH-E2E-CHILD, issued under the parent authorization AUTH-E2E-PARENT.\nIssued by the Claude Lead thread T1 for the project /proj.\nWorker: Codex ${primary.model}, reasoning ${primary.effort}, runtimeMode ${primary.runtime_mode} (chosen by the router). Soft time limit: 30 minutes.\n\n## 1. Allowed writes (nothing else, ever)\n- src/a.mjs\n- test/a.test.mjs\nYou may read, read-only: AGENTS.md, src/\n`; const orderFile = join(dir, 'order.md'); await put(orderFile, order);
  const hiddenText = 'export const check = true;\n', hiddenPath = join(root, 'hidden/check.mjs'); await put(hiddenPath, hiddenText);
  const input = { task_id: task, attempt: 1, authorization_id: 'AUTH-E2E-CHILD', authorization_valid_until_utc: '2030-01-01T00:00:00Z', target: { provider_instance: 'example-worker', model: primary.model, reasoning_effort: primary.effort }, runtime_mode: primary.runtime_mode, allowed_paths: ['src/a.mjs', 'test/a.test.mjs'], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ['synthetic'], stop_conditions: ['stop'], payload: order, created_utc: T0 };
  const inputFile = join(dir, 'input.json'); await put(inputFile, input);
  // 5: create, check and preflight. A forged authority must block while READY.
  const created = run(ledgerCli, 'create', '--base', base, '--input', inputFile); assert.equal(created.exit, 0, JSON.stringify(created.body));
  const ledgerRecord = JSON.parse(await readFile(join(taskDir, 'task.json'), 'utf8'));
  const parentFile = join(dir, 'parent.json'); await put(parentFile, { authorization_id: 'AUTH-E2E-PARENT', task_id: 'AWOS-E2E-PARENT', children: { [task]: 'AUTH-E2E-CHILD' }, dispatch_accounting: { authorized_objectives: 1, authorized_dispatch_attempts: 3, actual_dispatch_attempts: 0 } });
  const childFile = join(taskDir, 'authorization.json'); const child = { task_id: task, authorization_id: 'AUTH-E2E-CHILD', parent_authorization_id: 'AUTH-E2E-PARENT', creates_new_owner_authority: false, task_spec_sha256: ledgerRecord.task_spec_sha256, payload_sha256: ledgerRecord.payload_sha256, scope: { model: primary.model, reasoning_effort: primary.effort, runtime_mode: primary.runtime_mode, write_paths: input.allowed_paths, soft_timeout_minutes: 30, project_dir: '/proj', work_read_scope: ['AGENTS.md, src/'], read_allowlist: ['AGENTS.md'] } }; await put(childFile, child);
  const basisRecord = createBasis({ task_id: task, kind: 'CODE_HIDDEN_TESTS', created_utc: T1, spec_path: 'order.md', spec_sha256: ledgerRecord.payload_sha256, items: [{ path: 'hidden/check.mjs', sha256: sha(hiddenText) }], uses_worker_helpers: false });
  const basisFile = join(taskDir, 'acceptance-basis.json'); await put(basisFile, basisRecord);
  const slotsFile = join(dir, 'slots.json'); await put(slotsFile, { capacity: 2, entries: [] });
  // PKG-5 Phase C (D2): deliver uses the system clock, so the preflight of this flow is taken at the real clock (a historical --as-of can no longer deliver).
  const asOfReal = new Date(Date.now() - 30000).toISOString();
  const preArgs = ['preflight', '--base', base, '--root', root, '--task', task, '--plan-file', planResultFile, '--judgement-file', judgementFile, '--router-file', routerFile, '--router-run-utc', T1, '--parent-authorization-file', parentFile, '--order-file', orderFile, '--slots-file', slotsFile, '--as-of', asOfReal, '--router-authorization-file', routeAuth];
  await put(childFile, { ...child, creates_new_owner_authority: true });
  const blocked = run(flowCli, ...preArgs); assert.equal(blocked.exit, 3); assert(blocked.body.findings.some(x => x.code === 'AUTH_CREATES_OWNER_AUTHORITY'));
  assert.equal(run(ledgerCli, 'status', '--base', base, '--task', task).body.status, 'READY');
  await put(childFile, child);
  assert.equal(run(ledgerCli, 'check-dispatch', '--base', base, '--task', task, '--now', T2).exit, 0);
  const readyPreflight = run(flowCli, ...preArgs); assert.equal(readyPreflight.exit, 0, JSON.stringify(readyPreflight.body));
  // P4-B (R1-F01): deliver is refused without the preflight record and accepted with the record the flow CLI just produced.
  const noRecord = run(ledgerCli, 'deliver', '--base', base, '--task', task, '--expected-version', '1', '--observed-runtime-mode', 'auto-accept-edits', '--router-authorization-file', routeAuth); assert.equal(noRecord.exit, 3); assert.equal(noRecord.body.code, 'PREFLIGHT_REQUIRED');
  assert.equal(run(ledgerCli, 'status', '--base', base, '--task', task).body.status, 'READY');
  // M2-T02: an inconsistent Provider record (authorization list without the task's Provider) is produced by the ordinary preflight and then refused by deliver.
  const badAuthFile = join(dir, 'route-auth-bad.json'); await put(badAuthFile, { providers: ['someone-else'], models: ['luna', 'sol', 'astra'], max_effort: 'xhigh', runtime_modes: ['approval-required', 'auto-accept-edits'], max_concurrency: 2, valid_until_utc: '2030-01-01T00:00:00Z' });
  const providerBad = run(flowCli, ...preArgs.slice(0, -1), badAuthFile); assert.equal(providerBad.exit, 3); assert(providerBad.body.findings.some(x => x.code === 'PROVIDER_INSTANCE_MISMATCH'));
  const badRecordFile = join(dir, 'preflight-record-provider-bad.json'); await put(badRecordFile, providerBad.body.record);
  const refused = run(ledgerCli, 'deliver', '--base', base, '--task', task, '--expected-version', '1', '--observed-runtime-mode', 'auto-accept-edits', '--router-authorization-file', routeAuth, '--preflight', badRecordFile); assert.equal(refused.exit, 3); assert.equal(refused.body.code, 'PREFLIGHT_INVALID'); assert(refused.body.reasons.includes('BLOCKING_FINDING'));
  assert.equal(run(ledgerCli, 'status', '--base', base, '--task', task).body.status, 'READY');
  const recordFile = join(dir, 'preflight-record.json'); await put(recordFile, readyPreflight.body.record);
  const delivered = run(ledgerCli, 'deliver', '--base', base, '--task', task, '--expected-version', '1', '--observed-runtime-mode', 'auto-accept-edits', '--router-authorization-file', routeAuth, '--preflight', recordFile); assert.equal(delivered.exit, 0, JSON.stringify(delivered.body));
  assert.equal(run(flowCli, ...preArgs).exit, 0);
  // 6: simulate a Worker and persist the dispatch and receipt.
  await put(join(root, 'src/a.mjs'), 'export const a = 1;\n'); await put(join(root, 'test/a.test.mjs'), 'export const test = true;\n');
  const receiptFile = join(dir, 'receipt.json'); await put(receiptFile, { status: 'completed', files: ['src/a.mjs', 'test/a.test.mjs'] });
  assert.equal(run(ledgerCli, 'dispatched', '--base', base, '--task', task, '--expected-version', '2', '--run-id', 'run', '--host-task-id', 'host', '--child-thread-id', 'child', '--now', T3).exit, 0);
  assert.equal(run(ledgerCli, 'receipt', '--base', base, '--task', task, '--expected-version', '3', '--receipt-sha256', sha(await readFile(receiptFile)), '--now', T3).exit, 0);
  // 7: the existing acceptance CLI reads a synthetic porcelain file, and basis-check checks the hidden file.
  const statusFile = join(dir, 'status.txt'), allowedFile = join(dir, 'allowed.json'), filesFile = join(dir, 'files.json');
  await put(statusFile, '?? src/a.mjs\n?? test/a.test.mjs\n'); await put(allowedFile, input.allowed_paths); await put(filesFile, input.allowed_paths);
  const accepted = run(acceptCli, 'check', '--root', root, '--status-file', statusFile, '--allowed-file', allowedFile, '--files-file', filesFile); assert.equal(accepted.exit, 0, JSON.stringify(accepted.body));
  assert.equal(run(flowCli, 'basis-check', '--root', root, '--basis-file', basisFile).exit, 0);
  await put(hiddenPath, 'export const check = false;\n');
  const drift = run(flowCli, 'basis-check', '--root', root, '--basis-file', basisFile); assert.equal(drift.exit, 3); assert.equal(drift.body.verify.drift[0].kind, 'SILENT_EDIT');
  await put(hiddenPath, hiddenText);
  // 8: refusal classification must recommend diagnosis and Owner reporting.
  const refusalFile = join(dir, 'refusal.json'); await put(refusalFile, { host_status: 'completed', summary: JSON.stringify({ error: 'Authorization could not be verified', result: 'STOPPED_UNVERIFIED', failed_check: 4, missing: 'record', writes_performed: 0 }), files_written: 0, out_of_scope_paths: [], requested_model: primary.model, executed_model: primary.model, upstream_status: null, receipt_recorded: true, retry_limit: 0, dispatch_count: 1, max_dispatches: 1, previous_execution_confirmed_not_started: false });
  const classified = run(acceptCli, 'classify', '--input', refusalFile); assert.equal(classified.exit, 0); assert.equal(classified.body.classification.class, 'REJECTED_AUTHORIZATION');
  const follow = decideFollowUp({ classification: classified.body.classification, task: { model: primary.model, reasoning_effort: primary.effort, escalation_chain: [], single_worker_possible: false }, evidence: { acceptance_passed: null, defect_kind: 'UNKNOWN', records_diagnosed: false }, gates: { cost_change_needed: false, permission_change_needed: false, stop_gate_involved: false } });
  assert.equal(follow.decision, 'DIAGNOSE_NO_REDISPATCH'); assert.equal(follow.report_to_owner, true);
  // 9: only the clean branch receives the accepted ledger verdict.
  const verdict = run(ledgerCli, 'verdict', '--base', base, '--task', task, '--expected-version', '4', '--accepted', '--review-sha256', H, '--now', T3); assert.equal(verdict.exit, 0, JSON.stringify(verdict.body));
  const final = run(ledgerCli, 'status', '--base', base, '--task', task); assert.equal(final.exit, 0); assert.equal(final.body.status, 'ACCEPTED');
});

// ---- V2.3 PKG-4 item 9: the preflight output tells the operator when the record stops being deliverable; the 1800 s limit is not relaxed ----
test('PKG-4 preflight output carries validity: max 1800 s and the exact valid_until_utc', async t => { const f = await fixture(t), r = flow(f); assert.equal(r.exit, 0); assert.equal(r.body.validity.max_age_seconds, 1800); assert.equal(r.body.validity.valid_until_utc, preflightValidUntilUtc(r.body.record.as_of_utc)); assert.match(r.body.validity.refresh, /fresh --as-of/); assert.equal(Date.parse(r.body.validity.valid_until_utc) - Date.parse(r.body.record.as_of_utc), 1800000); });
test('PKG-4 preflightValidUntilUtc is pure and rejects a malformed timestamp', () => { assert.equal(preflightValidUntilUtc('2026-12-05T21:00:00Z'), '2026-12-05T21:30:00Z'); assert.equal(preflightValidUntilUtc('2026-12-31T23:45:00Z'), '2027-01-01T00:15:00Z'); assert.equal(preflightValidUntilUtc('2028-02-28T23:50:00Z'), '2028-02-29T00:20:00Z'); assert.equal(preflightValidUntilUtc('2026-12-05T21:00:00.999Z'), '2026-12-05T21:30:00Z'); assert.throws(() => preflightValidUntilUtc('2026-02-30T00:00:00Z')); assert.throws(() => preflightValidUntilUtc('nope')); });
