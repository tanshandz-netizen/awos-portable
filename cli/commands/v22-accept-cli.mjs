#!/usr/bin/env node
import { readFile, lstat } from 'node:fs/promises';
import { isAbsolute, resolve, relative, sep } from 'node:path';
import { buildDispatchEvidence, EvidenceError } from '../../core/v22-evidence.mjs';
import { checkAll, AcceptCheckError } from '../../core/v22-accept-check.mjs';
import { classifyOutcome, FailureError } from '../../core/v22-failure.mjs';

const LIMITS = [
  'TEXT_LEVEL_LINT: comments and string literals are not parsed; a match can be a fixture or a quotation',
  'NOT_PROOF_OF_SAFETY: a clean result does not prove that code is pure or safe',
  'STATUS_INPUT: expects git status --porcelain -uall output',
  "DECISION_REMAINS_WITH_LEAD: this output is advisory input to the Lead's acceptance",
];
class CliError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const invalid = message => { throw new CliError('INVALID_INPUT', message); };
const usage = message => { throw new CliError('USAGE', message); };
const print = value => process.stdout.write(`${JSON.stringify(value)}\n`);

function parseArgs(args) {
  if (args.length === 1 && args[0] === '--help') return { command: '--help', options: {} };
  const command = args[0];
  if (!['check', 'evidence', 'classify'].includes(command)) usage('Unknown command');
  const required = command === 'check'
    ? ['--root', '--status-file', '--allowed-file', '--files-file'] : ['--input'];
  const optional = command === 'check'
    ? ['--pure-file', '--allow-relative-file', '--fail-on-text-matches'] : [];
  const options = {};
  for (let i = 1; i < args.length;) {
    const key = args[i++];
    if (![...required, ...optional].includes(key)) usage('Unknown option');
    if (Object.hasOwn(options, key)) usage('Duplicate option');
    if (key === '--fail-on-text-matches') { options[key] = true; continue; }
    const value = args[i++];
    if (value === undefined || value.startsWith('--')) usage('Missing option value');
    if (!isAbsolute(value)) usage('File and root paths must be absolute');
    options[key] = value;
  }
  if (required.some(key => !Object.hasOwn(options, key))) usage('Missing required option');
  return { command, options };
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { invalid('Cannot read valid JSON input'); }
}
async function readText(path) {
  try { return await readFile(path, 'utf8'); }
  catch { invalid('Cannot read input file'); }
}
function pathList(value, name, min = 0, max = 50) {
  if (!Array.isArray(value) || value.length < min || value.length > max ||
      value.some(p => typeof p !== 'string') || new Set(value).size !== value.length)
    invalid(`${name} must be a JSON array of unique strings`);
  return value;
}
function safeRelative(path) {
  return typeof path === 'string' && path.length > 0 && !isAbsolute(path) &&
    !path.includes('\\') && !path.includes('\0') &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}
async function readRootFile(root, path) {
  if (!safeRelative(path)) invalid('Invalid relative file path');
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) invalid('File outside root');
  let current = root;
  for (const part of path.split('/')) {
    current = resolve(current, part);
    let stat;
    try { stat = await lstat(current); }
    catch { invalid('Input file is missing or unreadable'); }
    if (stat.isSymbolicLink()) invalid('Symlink is not allowed');
    if (current === target) {
      if (!stat.isFile()) invalid('Input must be a regular file');
      if (stat.size > 1_000_000) invalid('Input file is too large');
    } else if (!stat.isDirectory()) invalid('Input parent must be a directory');
  }
  return readText(target);
}
async function check(options) {
  const root = options['--root'];
  let rootStat;
  try { rootStat = await lstat(root); }
  catch { invalid('Root directory is missing or unreadable'); }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) invalid('Root must be a directory');
  const status_text = await readText(options['--status-file']);
  const allowed_paths = pathList(await readJson(options['--allowed-file']), 'allowed-file', 1);
  const filePaths = pathList(await readJson(options['--files-file']), 'files-file', 1);
  const pure_paths = options['--pure-file'] ? pathList(await readJson(options['--pure-file']), 'pure-file') : [];
  const allow_relative = options['--allow-relative-file'] ? pathList(await readJson(options['--allow-relative-file']), 'allow-relative-file') : [];
  if (pure_paths.some(path => !filePaths.includes(path))) invalid('pure-file must be a subset of files-file');
  const files = [];
  for (const path of filePaths) files.push({ path, text: await readRootFile(root, path) });
  let result;
  try { result = checkAll({ status_text, allowed_paths, files, pure_paths, allow_relative }); }
  catch (error) {
    if (error instanceof AcceptCheckError && error.code === 'BAD_PATH' && /\/$/.test(error.message))
      invalid('Directory status entry is invalid; use git status --porcelain -uall');
    throw error;
  }
  const hard = {
    out_of_scope: result.out_of_scope,
    tracked_changes: result.tracked_changes,
    case_collisions: result.case_collisions,
  };
  const decorate = entry => ({ ...entry, kind: 'TEXT_MATCH', severity: 'ADVISORY' });
  const text_matches = {
    imports: result.import_violations.map(decorate),
    apis: result.api_violations.map(decorate),
  };
  const hardCount = hard.out_of_scope.length + hard.tracked_changes.length + hard.case_collisions.length;
  const textCount = text_matches.imports.length + text_matches.apis.length;
  return {
    ok: hardCount === 0 && (!options['--fail-on-text-matches'] || textCount === 0),
    command: 'check', hard, text_matches,
    counts: { hard: hardCount, text_matches: textCount },
    needs_lead_review: textCount > 0, limits: LIMITS,
  };
}
async function main(args) {
  const { command, options } = parseArgs(args);
  if (command === '--help') return { ok: true, commands: ['check', 'evidence', 'classify'] };
  if (command === 'check') return check(options);
  const input = await readJson(options['--input']);
  if (command === 'evidence') return { ok: true, command, evidence: buildDispatchEvidence(input) };
  return { ok: true, command, classification: classifyOutcome(input) };
}

try {
  const result = await main(process.argv.slice(2));
  print(result);
  process.exitCode = result.ok ? 0 : 3;
} catch (error) {
  const known = error instanceof CliError || error instanceof EvidenceError ||
    error instanceof AcceptCheckError || error instanceof FailureError;
  print({ ok: false, code: known ? (error instanceof CliError ? error.code : 'INVALID_INPUT') : 'UNEXPECTED',
    message: known ? (error instanceof CliError ? error.message : 'Invalid input') : 'Unexpected failure' });
  process.exitCode = known ? 2 : 1;
}
