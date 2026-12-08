// PKG-5 Phase C Round 2 (D7): the shipped uninstall procedure must never act outside the project it was pointed at.
// The shell blocks are taken from docs/UNINSTALL.md and executed verbatim on disposable synthetic projects only. Package layout: test/portable/ -> ../../
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const awos = path.join(pkg, "cli", "awos.mjs");
const temps = [];
const tmp = (p = "awos-un-") => { const d = mkdtempSync(path.join(tmpdir(), p)); temps.push(d); return d; };
test.after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const home = tmp("awos-home-");
const node = (args, cwd) => { const r = spawnSync(process.execPath, [awos, ...args], { encoding: "utf8", cwd: cwd ?? tmp("awos-cwd-"), env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR ?? tmpdir() } }); let json; try { json = JSON.parse(r.stdout); } catch { /* not JSON */ } return { code: r.status, json, stdout: r.stdout, stderr: r.stderr }; };
const init = (p) => node(["init", p, "--host", "manual"]);
const doctor = (p) => node(["doctor", "--project-root", p]);
const md = readFileSync(path.join(pkg, "docs", "UNINSTALL.md"), "utf8");
const blocks = [...md.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1]);
// Runs every documented block, in order, in one shell, stopping at the first failing block. env.PROJECT is the only input unless a test adds more.
const uninstall = (env, cwd) => { let last; for (const b of blocks) { last = spawnSync("sh", ["-c", b], { cwd, env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: "utf8" }); if (last.status !== 0) break; } return last; };
const seeded = (p, extra = {}) => { mkdirSync(path.join(p, ".awos", "kit", "core"), { recursive: true }); writeFileSync(path.join(p, ".awos", "kit", "core", "marker.mjs"), "program file\n"); writeFileSync(path.join(p, ".awos", "KIT_VERSION"), "2.3.0\n"); for (const [k, v] of Object.entries(extra)) writeFileSync(path.join(p, ".awos", k), v); };

const exists = (...p) => existsSync(path.join(...p));
const realProject = () => { const p = tmp("awos-proj-"); assert.equal(init(p).code, 0); writeFileSync(path.join(p, "business.txt"), "keep me\n"); return p; };
const userData = (p) => { mkdirSync(path.join(p, ".awos", "state", "communication", "AWOS-USER-TASK"), { recursive: true }); writeFileSync(path.join(p, ".awos", "state", "communication", "AWOS-USER-TASK", "task.json"), "{\"user\":\"data\"}\n"); };
const doctorChecks = (p) => Object.fromEntries((doctor(p).json?.checks ?? []).map((c) => [c.id, c.status]));
const intact = (p) => { assert.ok(exists(p, ".awos", "kit", "core"), "kit"); assert.ok(exists(p, ".awos", "KIT_VERSION")); assert.ok(exists(p, ".awos", "manifest.json")); };

test("D7 the block run without PROJECT deletes nothing in the current directory", () => {
  const cwd = tmp("awos-cwd-"); seeded(cwd);
  const r = uninstall({ CONFIRM: "yes" }, cwd);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /set PROJECT/);
  assert.ok(existsSync(path.join(cwd, ".awos", "kit", "core", "marker.mjs")) && existsSync(path.join(cwd, ".awos", "KIT_VERSION")));
});
test("D7 a nonexistent, relative or symlinked project path stops and never falls back to the current directory", () => {
  const cwd = tmp("awos-cwd-"); seeded(cwd);
  const real = realProject(), holder = tmp("awos-holder-"); symlinkSync(real, path.join(holder, "link"));
  for (const PROJECT of [path.join(tmp("awos-gone-"), "does-not-exist"), ".", "relative/dir", path.join(holder, "link")]) {
    const r = uninstall({ PROJECT, CONFIRM: "yes" }, cwd);
    assert.notEqual(r.status, 0, PROJECT);
    assert.ok(existsSync(path.join(cwd, ".awos", "kit", "core", "marker.mjs")), `cwd kit survives (${PROJECT})`);
  }
  intact(real);
});
test("D7 an .awos symlink to another project's kit is refused and the target is untouched", () => {
  const project = tmp("awos-proj-"), victim = realProject(); userData(victim);
  symlinkSync(path.join(victim, ".awos"), path.join(project, ".awos"));
  const r = uninstall({ PROJECT: project, CONFIRM: "yes" }, tmp("awos-cwd-"));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /symbolic link/);
  intact(victim); assert.ok(exists(victim, ".awos", "state", "communication", "AWOS-USER-TASK", "task.json"));
});
test("D7 a directory that is not an AWOS project, and a symlinked kit, are refused with nothing deleted", () => {
  const notAwos = tmp("awos-proj-"); mkdirSync(path.join(notAwos, ".awos")); writeFileSync(path.join(notAwos, ".awos", "KIT_VERSION"), "x\n");
  assert.notEqual(uninstall({ PROJECT: notAwos, CONFIRM: "yes" }, tmp("awos-cwd-")).status, 0); assert.ok(exists(notAwos, ".awos", "KIT_VERSION"));
  const p = realProject(), outside = tmp("awos-outside-"); mkdirSync(path.join(outside, "core")); writeFileSync(path.join(outside, "core", "x.mjs"), "x\n");
  rmSync(path.join(p, ".awos", "kit"), { recursive: true }); symlinkSync(outside, path.join(p, ".awos", "kit"));
  const r = uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.notEqual(r.status, 0); assert.match(r.stderr, /symbolic link/);
  assert.ok(exists(outside, "core", "x.mjs"), "the link target is untouched");
});
test("D7 changed, added or linked files inside the kit stop the uninstall and are listed", () => {
  for (const make of [(p) => writeFileSync(path.join(p, ".awos", "kit", "core", "v22-ledger.mjs"), "edited by me\n"), (p) => writeFileSync(path.join(p, ".awos", "kit", "my-notes.txt"), "mine\n"), (p) => symlinkSync(tmp("awos-outside-"), path.join(p, ".awos", "kit", "core", "link"))]) {
    const p = realProject(); make(p);
    const r = uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-"));
    assert.notEqual(r.status, 0); assert.match(r.stderr, /Move or back up/);
    assert.ok(exists(p, ".awos", "kit", "core", "v22-ledger.mjs") && exists(p, ".awos", "KIT_VERSION") && exists(p, ".awos", "manifest.json"), "nothing was deleted");
  }
});
test("D7 a kit without a manifest cannot be verified and is not deleted", () => {
  const p = realProject(); rmSync(path.join(p, ".awos", "manifest.json"));
  const r = uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.notEqual(r.status, 0); assert.match(r.stderr, /cannot be verified/); assert.ok(exists(p, ".awos", "kit", "core"));
});
test("D7 without CONFIRM the block is a dry run: it shows the normalized path and scope and removes nothing", () => {
  const holder = tmp("awos-holder-"), real = realProject(); symlinkSync(real, path.join(holder, "alias")); // an alias ABOVE the project is allowed only through its real path
  const r = uninstall({ PROJECT: real }, tmp("awos-cwd-"));
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Project \(normalized\):/); assert.match(r.stdout, /Will remove ONLY:/); assert.match(r.stdout, /Dry run: nothing was removed/);
  intact(real);
});
test("D7 normal uninstall removes only the program files and keeps configuration, task data and the business project; repeating it is safe", () => {
  const p = realProject(); userData(p); writeFileSync(path.join(p, ".awos", "providers.json"), "{\"mine\":true}\n");
  const r = uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.equal(r.status, 0, r.stderr);
  const left = readdirSync(path.join(p, ".awos")).sort();
  for (const gone of ["kit", "KIT_VERSION", "manifest.json"]) assert.equal(left.includes(gone), false, gone);
  for (const kept of ["config.json", "providers.json", "catalog.json", "templates", "skills", "state", "PROJECT_INSTRUCTIONS.md", "AGENTS.md.template"]) assert.ok(left.includes(kept), kept);
  assert.equal(readFileSync(path.join(p, "business.txt"), "utf8"), "keep me\n"); assert.equal(readFileSync(path.join(p, ".awos", "providers.json"), "utf8"), "{\"mine\":true}\n");
  assert.equal(readFileSync(path.join(p, ".awos", "state", "communication", "AWOS-USER-TASK", "task.json"), "utf8"), "{\"user\":\"data\"}\n");
  const again = uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.equal(again.status, 0); assert.match(again.stdout, /Nothing to uninstall/);
  assert.deepEqual(readdirSync(path.join(p, ".awos")).sort(), left, "the repeat changed nothing");
});
test("D7 doctor after a normal uninstall: project_initialized stays PASS (it only means .awos exists), kit_version and kit_manifest FAIL, overall not ok", () => {
  const p = realProject(); assert.equal(uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")).status, 0);
  const c = doctorChecks(p); assert.equal(c.project_initialized, "PASS"); assert.equal(c.kit_version, "FAIL"); assert.equal(c.kit_manifest, "FAIL"); assert.notEqual(doctor(p).code, 0);
});
test("D7 partial-install recovery: after an uninstall, init restores the program files, keeps everything else, and doctor passes again", () => {
  const p = realProject(); userData(p); assert.equal(uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")).status, 0);
  const r = init(p); assert.equal(r.code, 0, r.stdout); assert.deepEqual(r.json.conflicts, []);
  intact(p); assert.equal(doctor(p).code, 0, doctor(p).stdout);
  assert.equal(readFileSync(path.join(p, ".awos", "state", "communication", "AWOS-USER-TASK", "task.json"), "utf8"), "{\"user\":\"data\"}\n");
});
test("D7 doctor after a config conflict: init exits 3 and names it, but an existing manifest keeps doctor ok - the init output is the authoritative record", () => {
  const p = realProject(); writeFileSync(path.join(p, ".awos", "providers.json"), "{\"mine\":true}\n");
  const r = init(p); assert.equal(r.code, 3); assert.deepEqual(r.json.conflicts, ["providers.json"]);
  assert.ok(exists(p, ".awos", "manifest.json"), "the existing manifest is not removed");
  assert.equal(doctor(p).code, 0, "doctor does not see config-file conflicts");
});
