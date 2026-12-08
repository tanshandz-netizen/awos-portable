#!/usr/bin/env node
// awos: single entry point of the AWOS portable package.
//   awos init <project-root> --host t3|manual
//   awos doctor [--project-root <dir>]
//   awos status [--project-root <dir>]
//   awos route|plan|ledger|accept|flow <args...>   (pass-through to the V2.2 command; see docs/QUICKSTART.md)
// No network access, no global configuration changes, no package installs.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInit } from "./lib/init.mjs";
import { runDoctor } from "./lib/doctor.mjs";
import { runStatus } from "./lib/status.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PASS_THROUGH = { route: "v22-router-cli.mjs", plan: "v22-planner-cli.mjs", ledger: "v22-ledger-cli.mjs", accept: "v22-accept-cli.mjs", flow: "v22-flow-cli.mjs" };
const COMMANDS = ["init", "doctor", "status", ...Object.keys(PASS_THROUGH)];
const out = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

function parseOptions(args, allowed) {
  const positional = [], options = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (!allowed.includes(name)) throw new UsageError(`unknown option --${name}`);
      if (Object.hasOwn(options, name)) throw new UsageError(`duplicate option --${name}`);
      if (i + 1 >= args.length || args[i + 1].startsWith("--")) throw new UsageError(`missing value for --${name}`);
      options[name] = args[++i];
    } else positional.push(a);
  }
  return { positional, options };
}
class UsageError extends Error {}
const usageText = `usage: awos <${COMMANDS.join("|")}> [args]\n  init <project-root> --host t3|manual\n  doctor [--project-root <dir>]\n  status [--project-root <dir>]\n  route|plan|ledger|accept|flow <args>  (run the command with --help for its own usage)`;

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "help") { process.stdout.write(`${usageText}\n`); return 0; }
  if (command === "--version") { const { readFileSync } = await import("node:fs"); process.stdout.write(readFileSync(path.join(here, "..", "VERSION"), "utf8")); return 0; }
  if (!COMMANDS.includes(command)) throw new UsageError(`unknown command ${command}`);
  if (command in PASS_THROUGH) {
    // The command runs in the current directory: the ledger default base is <cwd>/.awos/state/communication/.
    const r = spawnSync(process.execPath, [path.join(here, "commands", PASS_THROUGH[command]), ...rest], { stdio: "inherit" });
    if (r.error) throw r.error;
    return r.status ?? 1;
  }
  if (command === "init") {
    const { positional, options } = parseOptions(rest, ["host"]);
    if (positional.length !== 1 || !options.host) throw new UsageError("init needs <project-root> and --host t3|manual");
    const result = runInit({ packageRoot: path.resolve(here, ".."), projectRoot: positional[0], host: options.host });
    out(result);
    return result.ok ? 0 : 3;
  }
  const { positional, options } = parseOptions(rest, ["project-root"]);
  if (positional.length) throw new UsageError("unexpected argument");
  const projectRoot = path.resolve(options["project-root"] ?? process.cwd());
  if (command === "doctor") { const r = runDoctor({ packageRoot: path.resolve(here, ".."), projectRoot }); out(r); return r.ok ? 0 : 3; }
  const r = await runStatus({ projectRoot });
  out(r);
  return r.ok ? 0 : 3;
}

try { process.exitCode = await main(process.argv.slice(2)); }
catch (error) {
  if (error instanceof UsageError) { process.stderr.write(`awos: ${error.message}\n${usageText}\n`); process.exitCode = 2; }
  else { out({ ok: false, code: error.code ?? "UNEXPECTED", message: error.message }); process.exitCode = 1; }
}
