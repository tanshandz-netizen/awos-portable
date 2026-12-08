// Portable tests of the awos CLI (init / doctor / status / pass-through). Package layout: test/portable/ -> ../../cli/awos.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync, statSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const awos = path.join(pkg, "cli", "awos.mjs");
const temps = [];
const tmp = (p = "awos-cli-") => { const d = mkdtempSync(path.join(tmpdir(), p)); temps.push(d); return d; };
test.after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const run = (args, opts = {}) => {
  const home = opts.home ?? tmp("awos-home-");
  const r = spawnSync(process.execPath, [awos, ...args], { encoding: "utf8", cwd: opts.cwd ?? tmp("awos-cwd-"), env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR ?? tmpdir() } });
  let json; try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
};
const project = () => tmp("awos-proj-");

test("init requires --host and an absolute project root", () => {
  const p = project();
  assert.equal(run(["init", p]).code, 2);
  assert.equal(run(["init", p, "--host", "other"]).code, 1);
  assert.equal(run(["init", "relative/dir", "--host", "manual"]).code, 1);
  assert.equal(run(["init", path.join(p, "missing"), "--host", "manual"]).code, 1);
  assert.equal(existsSync(path.join(p, ".awos")), false);
});

test("init creates the project kit and is idempotent", () => {
  const p = project();
  const a = run(["init", p, "--host", "manual"]);
  assert.equal(a.code, 0, a.stdout + a.stderr);
  assert.equal(a.json.ok, true);
  assert.ok(a.json.created > 20);
  for (const rel of ["config.json", "KIT_VERSION", "manifest.json", "providers.json", "catalog.json", "kit/core/v22-ledger.mjs", "kit/adapters/host-manual/host-profile.json", "kit/cli/awos.mjs", "kit/LICENSE", "state/communication"]) assert.ok(existsSync(path.join(p, ".awos", rel)), rel);
  assert.equal(JSON.parse(readFileSync(path.join(p, ".awos", "config.json"), "utf8")).host, "manual");
  assert.equal(statSync(path.join(p, ".awos")).mode & 0o077, 0, ".awos is private");
  const b = run(["init", p, "--host", "manual"]);
  assert.equal(b.code, 0);
  assert.equal(b.json.created, 0);
  assert.deepEqual(b.json.conflicts, []);
  assert.match(b.json.note, /already initialized/);
});

test("init never overwrites a changed file and reports a conflict", () => {
  const p = project();
  run(["init", p, "--host", "t3"]);
  const f = path.join(p, ".awos", "kit", "core", "v22-router.mjs");
  appendFileSync(f, "\n// local edit\n");
  const edited = readFileSync(f, "utf8");
  const r = run(["init", p, "--host", "t3"]);
  assert.equal(r.code, 3);
  assert.deepEqual(r.json.conflicts, ["kit/core/v22-router.mjs"]);
  assert.equal(readFileSync(f, "utf8"), edited);
});

test("doctor: manual host reports provenance UNAVAILABLE (never PASS); t3 host reports PASS", () => {
  const m = project(); run(["init", m, "--host", "manual"]);
  const dm = run(["doctor", "--project-root", m]);
  assert.equal(dm.code, 0, dm.stdout);
  const get = (d, id) => d.json.checks.find((c) => c.id === id);
  assert.equal(get(dm, "host_provenance").status, "UNAVAILABLE");
  assert.equal(get(dm, "package_manifest").status, "PASS");
  assert.equal(get(dm, "kit_manifest").status, "PASS");
  assert.equal(dm.json.network_used, false);
  assert.equal(dm.json.writes_performed, 0);
  const t = project(); run(["init", t, "--host", "t3"]);
  assert.equal(get(run(["doctor", "--project-root", t]), "host_provenance").status, "PASS");
});

test("doctor detects a tampered kit file, a missing project and does not write", () => {
  const p = project(); run(["init", p, "--host", "manual"]);
  const before = readdirSync(path.join(p, ".awos")).sort();
  appendFileSync(path.join(p, ".awos", "kit", "core", "v22-basis.mjs"), "// x\n");
  const d = run(["doctor", "--project-root", p]);
  assert.equal(d.code, 3);
  const k = d.json.checks.find((c) => c.id === "kit_manifest");
  assert.equal(k.status, "FAIL");
  assert.match(k.detail, /kit\/core\/v22-basis\.mjs/);
  assert.deepEqual(readdirSync(path.join(p, ".awos")).sort(), before);
  const empty = run(["doctor", "--project-root", project()]);
  assert.equal(empty.code, 3);
  assert.equal(empty.json.checks.find((c) => c.id === "project_initialized").status, "FAIL");
});

test("status reports an empty project and not-initialized projects", () => {
  const p = project();
  assert.equal(run(["status", "--project-root", p]).json.code, "NOT_INITIALIZED");
  run(["init", p, "--host", "manual"]);
  const s = run(["status", "--project-root", p]);
  assert.equal(s.code, 0);
  assert.deepEqual(s.json.tasks, []);
});

test("pass-through commands run with the project-relative ledger base", () => {
  const p = project(); run(["init", p, "--host", "manual"]);
  const help = run(["route", "--help"], { cwd: p });
  assert.equal(help.code, 0);
  assert.equal(help.json.ok, true);
  const missing = run(["ledger", "status", "--task", "AWOS-NONE-001"], { cwd: p });
  assert.equal(missing.code, 4);
  assert.equal(missing.json.code, "NOT_FOUND");
  assert.equal(run(["bogus"]).code, 2);
  assert.equal(run([]).code, 0);
});

test("the example project works end to end through the CLI (route, ledger create, status)", { skip: !existsSync(path.join(pkg, "examples", "synthetic-project", "ledger-task.json")) }, () => {
  const p = project(); run(["init", p, "--host", "manual"]);
  const ex = path.join(pkg, "examples", "synthetic-project");
  const created = run(["ledger", "create", "--input", path.join(ex, "ledger-task.json")], { cwd: p });
  assert.equal(created.code, 0, created.stdout);
  assert.equal(created.json.status, "READY");
  const s = run(["status", "--project-root", p]);
  assert.equal(s.json.tasks.length, 1);
  assert.equal(s.json.tasks[0].status, "READY");
  assert.equal(run(["ledger", "create", "--input", path.join(ex, "ledger-task.json")], { cwd: p }).json.result, "DUPLICATE_SAME");
});

test("no network or process modules outside the single pass-through spawn; no global writes", () => {
  const files = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== "test") walk(f); } else if (f.endsWith(".mjs")) files.push(f); } };
  walk(pkg);
  assert.ok(files.length > 15);
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, /["']node:(http|https|http2|net|tls|dns|dgram|worker_threads|cluster|vm)["']/, f);
    if (!f.endsWith(path.join("cli", "awos.mjs"))) assert.doesNotMatch(text, /["']node:child_process["']/, f);
  }
  const home = tmp("awos-home-");
  run(["init", project(), "--host", "manual"], { home });
  run(["doctor"], { home });
  assert.deepEqual(readdirSync(home), [], "HOME untouched");
});
