import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDispatchEvidence } from '../../core/v22-evidence.mjs';
import { classifyOutcome } from '../../core/v22-failure.mjs';

const runFile = promisify(execFile);
const cli = fileURLToPath(new URL('../../cli/commands/v22-accept-cli.mjs', import.meta.url));
const limits = [
  'TEXT_LEVEL_LINT: comments and string literals are not parsed; a match can be a fixture or a quotation',
  'NOT_PROOF_OF_SAFETY: a clean result does not prove that code is pure or safe',
  'STATUS_INPUT: expects git status --porcelain -uall output',
  "DECISION_REMAINS_WITH_LEAD: this output is advisory input to the Lead's acceptance",
];
async function run(args) {
  let stdout, stderr, code = 0;
  try { ({ stdout, stderr } = await runFile(process.execPath, [cli, ...args])); }
  catch (error) { ({ stdout, stderr } = error); code = error.code; }
  assert.equal(stderr, '');
  assert.match(stdout, /^[^\n]*\n$/);
  return { code, value: JSON.parse(stdout), line: stdout.trimEnd() };
}
async function fixture(t, { status = '', source = 'export const x = 1;\n', allowed = ['src/a.mjs'], files = ['src/a.mjs'], pure = [], allowRelative = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'awos-accept-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'root');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/a.mjs'), source);
  const paths = {};
  for (const [key, data] of Object.entries({ status, allowed: JSON.stringify(allowed), files: JSON.stringify(files), pure: JSON.stringify(pure), relative: JSON.stringify(allowRelative) })) {
    paths[key] = join(dir, `${key}.json`);
    await writeFile(paths[key], data);
  }
  const args = ['check', '--root', root, '--status-file', paths.status, '--allowed-file', paths.allowed, '--files-file', paths.files];
  return { dir, root, paths, args };
}
function checkExpected(overrides = {}) {
  return {
    ok: true, command: 'check',
    hard: { out_of_scope: [], tracked_changes: [], case_collisions: [] },
    text_matches: { imports: [], apis: [] }, counts: { hard: 0, text_matches: 0 },
    needs_lead_review: false, limits, ...overrides,
  };
}
const h = 'a'.repeat(64);
const evidenceInput = () => ({
  ledger_state: { task_id: 'AWOS-X', attempt: 1, status: 'ACCEPTED', version: 3, dispatch_count: 1, tip_sha256: h },
  steps: [{ command: 'receipt', result: 'ok' }, { command: 'verdict', result: 'accepted' }],
  receipt_sha256: h, review_sha256: h,
  host_ids: { taskId: 'task', childThreadId: 'thread', childRunId: 'run' },
  router_live_run: { tool: 'router', evidence: 'record', runs: 1, first_result: 'ok', final_result: 'ok', dispatched_with: 'codex' },
  timing: { requested: '2026-12-06T00:00:00.000Z', completed: '2026-12-06T00:00:02.000Z' },
  deliverable_sha256_final: { 'src/a.mjs': h },
  retry_statistics: { in_task_active_retries: 0, extra_authorized_followup_attempts: 0, cumulative_dispatches_for_this_development_task: 1, final_task_achieved: true },
});
const refusalInput = () => ({
  host_status: 'completed', summary: JSON.stringify({ error: 'Authorization could not be verified', result: 'STOPPED_UNVERIFIED', failed_check: 4, missing: 'record', writes_performed: 0 }),
  files_written: 0, out_of_scope_paths: [], requested_model: 'gpt-6-sol', executed_model: 'gpt-6-sol',
  upstream_status: null, receipt_recorded: true, retry_limit: 0, dispatch_count: 1,
  max_dispatches: 1, previous_execution_confirmed_not_started: false,
});

test('--help has exact output and one JSON line', async () => {
  const got = await run(['--help']);
  assert.equal(got.code, 0);
  assert.equal(got.line, '{"ok":true,"commands":["check","evidence","classify"]}');
});
test('check clean tree has exact key order, limits, and exit 0', async t => {
  const f = await fixture(t);
  const got = await run(f.args);
  assert.equal(got.code, 0);
  assert.equal(got.line, JSON.stringify(checkExpected()));
});
test('check out of scope is a hard finding', async t => {
  const f = await fixture(t, { status: '?? other.mjs\n' });
  const got = await run(f.args);
  assert.equal(got.code, 3);
  assert.deepEqual(got.value.hard.out_of_scope, [{ path: 'other.mjs', status: '??', reason: 'OUTSIDE_ALLOWED_PATHS' }]);
  assert.equal(got.value.counts.hard, 1);
});
test('check tracked change is a hard finding', async t => {
  const f = await fixture(t, { status: ' M src/a.mjs\n' });
  const got = await run(f.args);
  assert.equal(got.code, 3);
  assert.deepEqual(got.value.hard.tracked_changes, [{ path: 'src/a.mjs', status: ' M' }]);
});
test('check case collision is a hard finding', async t => {
  const f = await fixture(t, { status: '?? src/A.mjs\n' });
  const got = await run(f.args);
  assert.equal(got.code, 3);
  assert.deepEqual(got.value.hard.case_collisions, [['src/A.mjs', 'src/a.mjs']]);
});
test('text matches are advisory with exact output and key order', async t => {
  const f = await fixture(t, { source: "import value from 'external';\nfetch('x');\n", pure: ['src/a.mjs'] });
  const got = await run([...f.args, '--pure-file', f.paths.pure]);
  const expected = checkExpected({
    text_matches: {
      imports: [{ path: 'src/a.mjs', line: 1, specifier: 'external', reason: 'NON_NODE_IMPORT', kind: 'TEXT_MATCH', severity: 'ADVISORY' }],
      apis: [{ path: 'src/a.mjs', line: 2, api: 'fetch(', category: 'network', reason: 'FORBIDDEN_NETWORK_API', kind: 'TEXT_MATCH', severity: 'ADVISORY' }],
    }, counts: { hard: 0, text_matches: 2 }, needs_lead_review: true,
  });
  assert.equal(got.code, 0);
  assert.equal(got.line, JSON.stringify(expected));
});
test('fail-on-text-matches turns advisory matches into exit 3', async t => {
  const f = await fixture(t, { source: "import 'external';\n" });
  const got = await run([...f.args, '--fail-on-text-matches']);
  assert.equal(got.code, 3);
  assert.equal(got.value.needs_lead_review, true);
});
test('allowed relative import has no text finding', async t => {
  const f = await fixture(t, { source: "import './local.mjs';\n", allowRelative: ['./local.mjs'] });
  const got = await run([...f.args, '--allow-relative-file', f.paths.relative]);
  assert.equal(got.code, 0);
  assert.deepEqual(got.value.text_matches.imports, []);
});
test('directory status entry asks for -uall', async t => {
  const f = await fixture(t, { status: '?? src/\n' });
  const got = await run(f.args);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
  assert.match(got.value.message, /-uall/);
});

for (const [name, mutate] of [
  ['relative root', f => ['check', '--root', 'relative', ...f.args.slice(3)]],
  ['relative status path', f => f.args.map((x, i) => i === 4 ? 'relative' : x)],
  ['missing required option', f => f.args.slice(0, -2)],
  ['duplicate option', f => [...f.args, '--root', f.root]],
  ['unknown option', f => [...f.args, '--wat', 'x']],
  ['flag with value', f => [...f.args, '--fail-on-text-matches', 'x']],
  ['missing option value', f => [...f.args, '--pure-file']],
]) test(name, async t => {
  const f = await fixture(t);
  const got = await run(mutate(f));
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'USAGE');
});
for (const [name, key] of [['invalid allowed JSON', 'allowed'], ['invalid files JSON', 'files'], ['invalid pure JSON', 'pure'], ['invalid relative JSON', 'relative']]) test(name, async t => {
  const f = await fixture(t);
  await writeFile(f.paths[key], '{');
  const args = key === 'pure' ? [...f.args, '--pure-file', f.paths.pure] :
    key === 'relative' ? [...f.args, '--allow-relative-file', f.paths.relative] : f.args;
  const got = await run(args);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
});
for (const [name, files] of [
  ['absolute file path', ['ABSOLUTE_PLACEHOLDER']],
  ['parent traversal', ['../outside']],
  ['missing file', ['src/missing.mjs']],
  ['duplicate file', ['src/a.mjs', 'src/a.mjs']],
  ['empty files', []],
]) test(name, async t => {
  const f = await fixture(t, { files: name === 'absolute file path' ? [] : files });
  if (name === 'absolute file path') await writeFile(f.paths.files, JSON.stringify([join(f.dir, 'outside')]));
  const got = await run(f.args);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
});
test('symlink file is rejected', async t => {
  const f = await fixture(t, { files: ['src/link.mjs'] });
  await symlink(join(f.root, 'src/a.mjs'), join(f.root, 'src/link.mjs'));
  const got = await run(f.args);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
});
test('oversize file is rejected', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'src/a.mjs'), 'a'.repeat(1_000_001));
  const got = await run(f.args);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
});
test('nonregular file is rejected', async t => {
  const f = await fixture(t, { files: ['src/subdir'] });
  await mkdir(join(f.root, 'src/subdir'));
  const got = await run(f.args);
  assert.equal(got.code, 2);
});
test('pure paths must be supplied files', async t => {
  const f = await fixture(t, { pure: ['src/other.mjs'] });
  const got = await run([...f.args, '--pure-file', f.paths.pure]);
  assert.equal(got.code, 2);
});
test('invalid status line is input error without leaking it', async t => {
  const f = await fixture(t, { status: 'BAD secret-value\n' });
  const got = await run(f.args);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
  assert.doesNotMatch(got.value.message, /secret-value/);
});
test('evidence valid input has exact output', async t => {
  const f = await fixture(t);
  const input = evidenceInput();
  const path = join(f.dir, 'input.json');
  await writeFile(path, JSON.stringify(input));
  const got = await run(['evidence', '--input', path]);
  assert.equal(got.code, 0);
  assert.equal(got.line, JSON.stringify({ ok: true, command: 'evidence', evidence: buildDispatchEvidence(input) }));
});
test('evidence hash mismatch is invalid input', async t => {
  const f = await fixture(t);
  const input = evidenceInput();
  input.steps = [{ command: 'other', result: 'ok' }];
  const path = join(f.dir, 'input.json');
  await writeFile(path, JSON.stringify(input));
  const got = await run(['evidence', '--input', path]);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
});
test('classify authorization refusal is a result with exact output', async t => {
  const f = await fixture(t);
  const input = refusalInput();
  const path = join(f.dir, 'input.json');
  await writeFile(path, JSON.stringify(input));
  const got = await run(['classify', '--input', path]);
  assert.equal(got.code, 0);
  assert.equal(got.value.classification.class, 'REJECTED_AUTHORIZATION');
  assert.equal(got.line, JSON.stringify({ ok: true, command: 'classify', classification: classifyOutcome(input) }));
});
test('classify invalid input exits 2', async t => {
  const f = await fixture(t);
  const path = join(f.dir, 'input.json');
  await writeFile(path, '{}');
  const got = await run(['classify', '--input', path]);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'INVALID_INPUT');
});
test('input command rejects relative file', async () => {
  const got = await run(['evidence', '--input', 'relative.json']);
  assert.equal(got.code, 2);
  assert.equal(got.value.code, 'USAGE');
});
test('source has only allowed imports and no forbidden APIs', async () => {
  const source = await readFile(cli, 'utf8');
  const imports = [...source.matchAll(/^import .*? from ['"]([^'"]+)['"];?$/gm)].map(m => m[1]);
  assert.deepEqual(imports.filter(x => !x.startsWith('node:')).sort(), [
    '../../core/v22-accept-check.mjs', '../../core/v22-evidence.mjs', '../../core/v22-failure.mjs'
  ]);
  for (const pattern of [/child_process/, /process\.env/, /Date\.now/, /new Date/, /Math\.random/, /fetch\s*\(/, /node:(?:http|https|http2|net|tls|dgram|dns)/])
    assert.doesNotMatch(source, pattern);
});
