#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { validatePlan, nextActions, suggestMode, PlannerError } from '../../core/v22-planner.mjs';

const usage = message => new PlannerError('USAGE', message);
const print = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const json = async path => {
  if (!isAbsolute(path)) throw usage('Input file path must be absolute');
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { throw usage('Cannot read valid JSON input'); }
};
const parse = args => {
  if (args.length === 1 && args[0] === '--help') return { command: '--help', options: {} };
  const command = args[0];
  const required = { plan: ['--plan'], next: ['--plan', '--statuses'], 'route-requests': ['--plan'], suggest: ['--judgement'] };
  if (!Object.hasOwn(required, command)) throw usage('Unknown command');
  const allowed = command === 'suggest' ? required.suggest : [...required[command], '--max-concurrency'];
  const options = {};
  for (let i = 1; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!allowed.includes(key) || value === undefined || value.startsWith('--')) throw usage('Invalid option');
    if (Object.hasOwn(options, key)) throw usage('Duplicate option');
    options[key] = value;
  }
  if (required[command].some(key => !Object.hasOwn(options, key))) throw usage('Missing option');
  for (const [key, value] of Object.entries(options)) if (key !== '--max-concurrency' && !isAbsolute(value)) throw usage('Input file path must be absolute');
  if (Object.hasOwn(options, '--max-concurrency') && (!/^[1-9]\d*$/.test(options['--max-concurrency']) || !Number.isSafeInteger(Number(options['--max-concurrency'])))) throw usage('Invalid maximum concurrency');
  return { command, options };
};

async function main(args) {
  const { command, options } = parse(args);
  if (command === '--help') return { ok: true, commands: ['plan', 'next', 'route-requests', 'suggest'] };
  if (command === 'suggest') return { ok: true, ...suggestMode(await json(options['--judgement'])) };
  const plan = await json(options['--plan']);
  const result = validatePlan(plan, Object.hasOwn(options, '--max-concurrency') ? { max_concurrency: Number(options['--max-concurrency']) } : {});
  if (!result.ok) return result;
  if (command === 'plan') return result;
  if (command === 'route-requests') return { ok: true, requests: result.plan.packages.filter(p => p.mode === 'worker').map(p => p.route_request) };
  return nextActions(result.plan, await json(options['--statuses']));
}

try {
  const result = await main(process.argv.slice(2));
  print(result);
  process.exitCode = result.ok ? 0 : 3;
} catch (error) {
  const known = error instanceof PlannerError;
  print({ ok: false, code: known ? error.code : 'UNEXPECTED', message: known ? error.message : 'Unexpected failure' });
  process.exitCode = known ? 2 : 1;
}
