#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { route, normalizeCatalog, RouterError } from '../../core/v22-router.mjs';

const output = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const usage = message => new RouterError('USAGE', message);
const readJson = async path => {
  if (!isAbsolute(path)) throw usage('Input paths must be absolute');
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { throw usage(`Cannot read JSON input: ${path}`); }
};

async function main(args) {
  if (args.length === 1 && args[0] === '--help') return { ok: true, commands: ['route', 'candidates'] };
  const command = args[0];
  if (!['route', 'candidates'].includes(command)) throw usage('Unknown command');
  const options = {};
  for (let i = 1; i < args.length; i += 2) {
    const key = args[i];
    if (!key?.startsWith('--') || i + 1 >= args.length || args[i + 1].startsWith('--')) throw usage('Invalid options');
    if (key in options) throw usage(`Duplicate option ${key}`);
    options[key] = args[i + 1];
  }
  const allowed = command === 'route' ? ['--request', '--catalog', '--providers', '--authorization', '--now', '--active-dispatches', '--ledger-state'] : ['--catalog'];
  for (const key of Object.keys(options)) if (!allowed.includes(key)) throw usage(`Unknown option ${key}`);
  for (const key of command === 'route' ? ['--request', '--catalog', '--providers', '--authorization', '--now'] : ['--catalog']) if (!(key in options)) throw usage(`Missing ${key}`);
  if (command === 'candidates') return { ok: true, ...normalizeCatalog(await readJson(options['--catalog'])) };
  const active = options['--active-dispatches'] ?? '0';
  if (!/^(0|[1-9]\d*)$/.test(active) || !Number.isSafeInteger(Number(active))) throw usage('Invalid --active-dispatches');
  return route(await readJson(options['--request']), {
    catalog: await readJson(options['--catalog']),
    providers: await readJson(options['--providers']),
    authorization: await readJson(options['--authorization']),
    now: options['--now'], active_dispatches: Number(active),
    ledger_state: options['--ledger-state'] ? await readJson(options['--ledger-state']) : null
  });
}

try {
  const result = await main(process.argv.slice(2));
  output(result);
  process.exitCode = result.ok ? 0 : 3;
} catch (error) {
  const known = error instanceof RouterError;
  output({ ok: false, code: known ? error.code : 'UNEXPECTED', message: error.message });
  process.exitCode = known ? 2 : 1;
}
