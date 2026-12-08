#!/usr/bin/env node
import { readFile, readdir, lstat, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve, relative, sep } from 'node:path';
import { checkPreflight, checkConsistency, checkProviderInstance, combineResults, buildPreflightRecord, checkProviderConsistency, FlowError, PREFLIGHT_MAX_AGE_SECONDS, preflightValidUntilUtc, effectiveAuthorizationExpiry, authorizationExpired } from '../../core/v22-flow.mjs';
import { validateBasis, verifyAgainst, BasisError } from '../../core/v22-basis.mjs';
import { replacementEligibility } from '../../core/v22-ledger.mjs'; // PKG-5 Round 2 (D6): the ONE shared replacement-eligibility check (no clock use)

const MAX_BYTES = 1_000_000;
const ZERO_HASH = '0'.repeat(64);
const REQUIRED = {
  preflight: ['base', 'root', 'task', 'plan-file', 'judgement-file', 'router-file', 'router-run-utc', 'parent-authorization-file', 'order-file', 'slots-file', 'as-of', 'router-authorization-file'],
  'basis-check': ['root', 'basis-file'],
  'provider-check': ['task-file', 'router-file', 'router-authorization-file'],
};
// PKG-5 Phase C (D6): optional --attempt (default 1) selects the same task attempt as the ledger CLI. Attempt N>1 uses the ledger's own suffix scheme.
const OPTIONAL = { preflight: ['attempt'] };
const TIMES = new Set(['router-run-utc', 'as-of']);
const TASK_ID = /^AWOS-[A-Za-z0-9._-]+$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
class CliError extends Error { constructor(code, message) { super(message); this.code = code; } }
const usage = message => { throw new CliError('USAGE', message); };
const invalid = message => { throw new CliError('INVALID_INPUT', message); };
const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const print = value => process.stdout.write(`${JSON.stringify(value)}\n`);

function parse(args) {
  if (args.length === 1 && args[0] === '--help') return { command: 'help', options: {} };
  const command = args[0], required = REQUIRED[command];
  if (!required) usage('Unknown command');
  const options = {};
  for (let i = 1; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!key?.startsWith('--') || !(required.includes(key.slice(2)) || (OPTIONAL[command] ?? []).includes(key.slice(2)))) usage('Unknown option');
    if (Object.hasOwn(options, key.slice(2))) usage('Duplicate option');
    if (value === undefined || value.startsWith('--')) usage('Missing option value');
    options[key.slice(2)] = value;
  }
  if (required.some(key => !Object.hasOwn(options, key))) usage('Missing required option');
  for (const [key, value] of Object.entries(options)) {
    if (key === 'task') { if (!TASK_ID.test(value)) usage('Invalid task id'); }
    else if (key === 'attempt') { if (!/^[1-9]$/.test(value)) usage('Invalid attempt (1 to 9)'); }
    else if (TIMES.has(key)) { if (!UTC.test(value)) usage('Invalid UTC timestamp'); }
    else if (!isAbsolute(value)) usage('Paths must be absolute');
  }
  options.attempt = options.attempt === undefined ? 1 : Number(options.attempt);
  return { command, options };
}
// Same naming as the ledger: attempt 1 keeps the historical names, attempt N>1 uses a .attempt-N suffix, so attempts never share a task spec, authorization or basis file.
const suffix = (attempt, name, ext) => attempt === 1 ? `${name}.${ext}` : `${name}.attempt-${attempt}.${ext}`;

async function bytes(file) {
  let data;
  try {
    const info = await stat(file);
    if (!info.isFile()) invalid('Input must be a file');
    if (info.size > MAX_BYTES) invalid('Input file is too large');
    data = await readFile(file);
  } catch (error) { if (error instanceof CliError) throw error; invalid('Cannot read input file'); }
  if (data.length > MAX_BYTES) invalid('Input file is too large');
  return data;
}
async function json(file) {
  try { return JSON.parse((await bytes(file)).toString('utf8')); }
  catch (error) { if (error instanceof CliError) throw error; invalid('Cannot read valid JSON input'); }
}
// PKG-5 Phase C Round 2 (D1-a): a file that is validated AND bound by hash is read ONCE, as raw bytes. It is parsed and hashed from that one in-memory snapshot,
// so a hash that grants qualification always belongs to the exact bytes that passed validation (never validate version A and bind version B).
async function snapshot(file) {
  const raw = await bytes(file);
  let value;
  try { value = JSON.parse(raw.toString('utf8')); } catch { invalid('Cannot read valid JSON input'); }
  return { raw, value, sha256: hash(raw) };
}
function object(value) { if (!plain(value)) invalid('Expected JSON object'); return value; }
function fields(source, keys) { object(source); return Object.fromEntries(keys.map(k => [k, source[k]])); }
function safePath(value) {
  return typeof value === 'string' && value.length > 0 && !isAbsolute(value) && !value.includes('\\') && !value.includes('\0') &&
    value.split('/').every(part => part && part !== '.' && part !== '..');
}
async function itemHash(root, itemPath) {
  if (!safePath(itemPath)) invalid('Unsafe item path');
  let rootInfo;
  try { rootInfo = await lstat(root); } catch { invalid('Cannot inspect root directory'); }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) invalid('Invalid root directory');
  const target = resolve(root, itemPath), rel = relative(root, target);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) invalid('Unsafe item path');
  let current = root;
  for (const part of itemPath.split('/')) {
    current = join(current, part);
    let stat;
    try { stat = await lstat(current); }
    catch (error) { if (error?.code === 'ENOENT') return null; invalid('Cannot inspect item path'); }
    if (stat.isSymbolicLink()) invalid('Symlink item path');
    if (current === target) {
      if (!stat.isFile() || stat.size > MAX_BYTES) invalid('Invalid item file');
    } else if (!stat.isDirectory()) invalid('Invalid item directory');
  }
  return hash(await bytes(target));
}
async function hashItems(root, items, missingValue) {
  if (!Array.isArray(items)) invalid('Invalid basis items');
  const result = [];
  for (const item of items) {
    const path = object(item).path, digest = await itemHash(root, path);
    result.push({ path, digest: digest ?? missingValue });
  }
  return result;
}
async function transitions(dir) {
  let names;
  try { names = await readdir(dir); }
  catch (error) { if (error?.code === 'ENOENT') return []; invalid('Cannot read transitions'); }
  const entries = [];
  for (const name of names.filter(x => x.endsWith('.json'))) entries.push(object(await json(join(dir, name))));
  if (entries.some(x => !Number.isSafeInteger(x.version) || x.version < 1 || typeof x.to !== 'string' || !UTC.test(x.at))) invalid('Invalid transition');
  return entries.sort((a, b) => a.version - b.version);
}
async function preflight(o) {
  const dir = join(o.base, o.task), attempt = o.attempt;
  const record = object(await json(join(dir, suffix(attempt, 'task', 'json'))));
  if (record.attempt !== attempt) invalid('Task record attempt does not match --attempt');
  const childFile = join(dir, suffix(attempt, 'authorization', 'json'));
  const childSnap = await snapshot(childFile), child = object(childSnap.value);
  // PKG-5 Round 2 (D6): authorization binds to a specific attempt. A replacement attempt must pass the shared eligibility check (earlier attempts closed, own authorization id, quota), its child
  // authorization must carry its own attempt number, and its order must be labelled with that exact attempt. Nothing of attempt 1's execution authority can be reused.
  const attemptRefusal = (code, message) => ({ ok: false, command: 'preflight', task_id: o.task, attempt, code, message });
  if (attempt > 1) { const el = await replacementEligibility(o.base, record, {}); if (!el.ok) return attemptRefusal('REPLACEMENT_BLOCKED', el.reason); }
  if ((attempt > 1 && child.attempt !== attempt) || (attempt === 1 && child.attempt !== undefined && child.attempt !== 1)) return attemptRefusal('AUTH_ATTEMPT_MISMATCH', `the child authorization must carry its own attempt (${attempt}); an authorization written for another attempt cannot be reused`);
  const parent = object(await json(o['parent-authorization-file']));
  const planFile = object(await json(o['plan-file']));
  const judgement = object(await json(o['judgement-file']));
  const routerFile = object(await json(o['router-file']));
  const slotsFile = object(await json(o['slots-file']));
  const orderSnap = { raw: await bytes(o['order-file']) }, order_sha256 = hash(orderSnap.raw); // one read: the text checked below is the text that was hashed
  const tx = await transitions(join(dir, attempt === 1 ? 'task.transitions' : `task.attempt-${attempt}.transitions`));
  const latest = tx.at(-1), delivered = tx.find(x => x.to === 'DELIVERING');
  const packageRecord = Array.isArray(planFile.plan?.packages) ? planFile.plan.packages.find(x => x?.task_id === o.task) : null;
  const basisFile = join(dir, suffix(attempt, 'acceptance-basis', 'json'));
  let basisRecord;
  try { basisRecord = await json(basisFile); }
  catch (error) { if (error.code === 'INVALID_INPUT') {
    try { await lstat(basisFile); } catch (e) { if (e?.code === 'ENOENT') basisRecord = null; else throw error; }
    if (basisRecord !== null) throw error;
  } else throw error; }
  let basis = null;
  if (basisRecord !== null) {
    const b = object(basisRecord);
    const hashes = await hashItems(o.root, b.items, ZERO_HASH);
    basis = {
      ...fields(b, ['task_id', 'kind', 'created_utc', 'expectations_derived_from', 'uses_worker_helpers']),
      items: b.items.map((item, i) => ({ ...fields(item, ['path', 'sha256']), current_sha256: hashes[i].digest })),
      corrections: b.corrections,
    };
  }
  if (!Array.isArray(slotsFile.entries)) invalid('Invalid slots input');
  const dossier = {
    as_of_utc: o['as-of'], task_id: o.task,
    plan: packageRecord ? { ok: planFile.ok === true, package_id: packageRecord.id, mode: packageRecord.mode, task_id: packageRecord.task_id } : { ok: false, package_id: 'NOT_FOUND', mode: 'direct', task_id: null },
    judgement: fields(judgement, ['task_id', 'recorded_utc', 'recorded_before_router_run']),
    router: { ok: routerFile.ok === true, task_id: routerFile.decision?.task_id, run_utc: o['router-run-utc'], primary: fields(routerFile.decision?.primary, ['model', 'effort', 'runtime_mode']) },
    task_record: { ...fields(record, ['task_id', 'authorization_id', 'runtime_mode', 'allowed_paths', 'task_spec_sha256', 'payload_sha256', 'created_utc']), target: fields(record.target, ['provider_instance', 'model', 'reasoning_effort']), status: latest?.to ?? record.status, version: latest?.version ?? record.version },
    order_sha256,
    authorization: { parent: fields(parent, ['authorization_id', 'task_id']), child: { ...fields(child, ['task_id', 'authorization_id', 'parent_authorization_id', 'creates_new_owner_authority', 'task_spec_sha256', 'payload_sha256']), scope: fields(child.scope, ['model', 'reasoning_effort', 'runtime_mode', 'write_paths']) } },
    basis,
    slots: { capacity: slotsFile.capacity, occupied_by_others: slotsFile.entries.filter(x => typeof x?.state === 'string' && x.state.startsWith('OCCUPIED') && x.task_id !== o.task).length },
    ledger: { deliver_utc: delivered?.at ?? null },
  };
  const basePart = checkPreflight(dossier);
  // P5-A-R1: deterministic cross-record consistency checks (check set version 3). Old-format records (no dispatch_accounting, no
  // project_dir or work_read_scope) are incompatible input and make the CLI exit 2.
  const scope = object(child.scope);
  const consistency = checkConsistency({
    task_id: o.task, attempt, order_text: orderSnap.raw.toString('utf8'),
    parent: { authorization_id: parent.authorization_id, children: Object.fromEntries(Object.entries(object(parent.children)).map(([k, v]) => [k, typeof v === 'string' ? v : object(v).authorization_id])), dispatch_accounting: fields(parent.dispatch_accounting, ['authorized_objectives', 'authorized_dispatch_attempts', 'actual_dispatch_attempts']) },
    child: { ...fields(child, ['task_id', 'authorization_id', 'parent_authorization_id']), scope: fields(scope, ['model', 'reasoning_effort', 'runtime_mode', 'soft_timeout_minutes', 'project_dir', 'work_read_scope', 'write_paths', 'read_allowlist']) },
    task_record: { ...fields(record, ['task_id', 'runtime_mode', 'allowed_paths', 'soft_timeout_minutes', 'payload_sha256']), target: fields(record.target, ['model', 'reasoning_effort']) },
    basis: basisRecord === null || basisRecord === undefined ? null : { spec_sha256: object(object(basisRecord).spec).sha256 },
  });
  // M2-T02 (check set version 3): the mandatory Provider instance consistency check. It compares the task record, the router's actual primary route and
  // the valid authorization's allowed list. A router file without a provider id, or a malformed authorization list, blocks (or exits 2); it never passes.
  const routerSnap = await snapshot(o['router-authorization-file']), routerAuthorization = object(routerSnap.value);
  // PKG-5 Phase C (D1): the router authorization's own validity is judged here, together with the ledger task authorization's. The effective limit is the
  // EARLIEST of the two (a later ledger expiry never extends a shorter router authorization). This tool is clock-free by design (a source invariant): it judges at
  // the supplied --as-of and the record is evidence as of that instant only. It never qualifies a dispatch: `ledger deliver` re-judges every authorization at the
  // system clock and refuses a record whose --as-of is historical (STALE) or future. Refusal here produces no preflight record.
  const effective = effectiveAuthorizationExpiry({ router_valid_until_utc: routerAuthorization.valid_until_utc, ledger_valid_until_utc: record.authorization_valid_until_utc });
  if (!effective.ok) return { ok: false, command: 'preflight', task_id: o.task, code: effective.code, source: effective.source, message: effective.message };
  if (authorizationExpired(effective.effective_valid_until_utc, o['as-of'])) return { ok: false, command: 'preflight', task_id: o.task, code: 'AUTH_EXPIRED', limited_by: effective.limited_by, effective_valid_until_utc: effective.effective_valid_until_utc, message: 'the effective authorization expiry (earliest of router and ledger) has passed' };
  const routerAuthorizationSha256 = routerSnap.sha256, childAuthorizationSha256 = childSnap.sha256; // hashes of the exact bytes that were parsed and validated above
  const providerPart = checkProviderInstance({ task_provider_instance: object(record.target).provider_instance, router_provider: routerFile.decision?.primary?.provider, authorized_providers: routerAuthorization.providers });
  const result = combineResults(combineResults(basePart, consistency), providerPart);
  // P4-B (R1-F01): the record the ledger deliver step verifies; bound to this task, ledger version and order hashes.
  const preflightRecord = buildPreflightRecord(result, { task_id: o.task, attempt, as_of_utc: o['as-of'], ledger_version: latest ? latest.version : 1, task_spec_sha256: record.task_spec_sha256, payload_sha256: record.payload_sha256, router_authorization_sha256: routerAuthorizationSha256, child_authorization_sha256: childAuthorizationSha256, effective_valid_until_utc: effective.effective_valid_until_utc });
  return { ok: result.ok, command: 'preflight', task_id: o.task, findings: result.findings, passed: result.passed, record: preflightRecord, validity: { max_age_seconds: PREFLIGHT_MAX_AGE_SECONDS, valid_until_utc: earlier(preflightValidUntilUtc(o['as-of']), effective.effective_valid_until_utc), authorization_valid_until_utc: effective.effective_valid_until_utc, limited_by: effective.limited_by, refresh: 'After an Owner-confirmation pause, re-run this preflight with a fresh --as-of before deliver; the 1800 s limit is not relaxed.' } };
}
// Shown deadline: the age limit and the effective authorization expiry, whichever comes first (the display is informational; deliver re-judges both).
const earlier = (a, b) => (Date.parse(a) <= Date.parse(b) ? a : b);
async function basisCheck(o) {
  const record = object(await json(o['basis-file']));
  const annotations = ['bootstrap_note', 'spec_history'].filter(k => Object.hasOwn(record, k));
  const clean = { ...record };
  for (const key of annotations) delete clean[key];
  const validation = validateBasis(clean);
  let verify = { ok: false, drift: [], matches: [] };
  if (validation.ok) {
    const actual = {};
    for (const item of await hashItems(o.root, clean.items, null)) if (item.digest !== null) actual[item.path] = item.digest;
    verify = verifyAgainst(clean, actual);
  }
  return { ok: validation.ok && verify.ok, command: 'basis-check', annotations, validation, verify };
}
async function providerCheck(o) {
  const record = object(await json(o['task-file']));
  const routerFile = object(await json(o['router-file']));
  const auth = object(await json(o['router-authorization-file']));
  const result = checkProviderConsistency({ task_provider_instance: object(record.target).provider_instance, router_provider: object(object(routerFile.decision).primary).provider, authorized_providers: auth.providers });
  return { ok: result.ok, command: 'provider-check', findings: result.findings };
}
try {
  const { command, options } = parse(process.argv.slice(2));
  const output = command === 'help' ? { ok: true, commands: ['preflight', 'basis-check', 'provider-check'] } :
    command === 'preflight' ? await preflight(options) : command === 'provider-check' ? await providerCheck(options) : await basisCheck(options);
  print(output);
  process.exitCode = output.ok ? 0 : 3;
} catch (error) {
  const known = error instanceof CliError || error instanceof FlowError || error instanceof BasisError;
  print({ ok: false, code: known ? error.code : 'UNEXPECTED', message: known ? error.message : 'Unexpected failure' });
  process.exitCode = known ? 2 : 1;
}
