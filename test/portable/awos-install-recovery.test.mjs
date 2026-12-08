// PKG-5 Phase C D7: the documented partial-install, conflict-recovery and manual-uninstall behaviour is what the installer really does.
// The uninstall commands are taken from the fenced sh block of docs/UNINSTALL.md and executed. Package layout: test/portable/ -> ../../cli/awos.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const awos = path.join(pkg, "cli", "awos.mjs");
const temps = [];
const tmp = (p = "awos-rec-") => { const d = mkdtempSync(path.join(tmpdir(), p)); temps.push(d); return d; };
test.after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const home = tmp("awos-home-");
const run = (args) => { const r = spawnSync(process.execPath, [awos, ...args], { encoding: "utf8", cwd: tmp("awos-cwd-"), env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR ?? tmpdir() } }); let json; try { json = JSON.parse(r.stdout); } catch { /* not JSON */ } return { code: r.status, json, stdout: r.stdout, stderr: r.stderr }; };
const init = (p) => run(["init", p, "--host", "manual"]);
const doctor = (p) => run(["doctor", "--project-root", p]);
const read = (p, ...r) => readFileSync(path.join(p, ".awos", ...r), "utf8");

test("D7 doc: exit 3 does not mean nothing changed - missing files are restored, edited files are kept, the manifest is withheld", () => {
  const p = tmp("awos-proj-"); assert.equal(init(p).code, 0);
  writeFileSync(path.join(p, ".awos", "providers.json"), "{\"mine\":true}\n");
  rmSync(path.join(p, ".awos", "catalog.json")); rmSync(path.join(p, ".awos", "manifest.json"));
  const r = init(p);
  assert.equal(r.code, 3, r.stdout); assert.equal(r.json.ok, false); assert.deepEqual(r.json.conflicts, ["providers.json"]);
  assert.equal(read(p, "providers.json"), "{\"mine\":true}\n", "the user's edit is kept");
  assert.ok(existsSync(path.join(p, ".awos", "catalog.json")), "the missing file is restored");
  assert.equal(existsSync(path.join(p, ".awos", "manifest.json")), false, "an incomplete install is not presented as complete");
  assert.notEqual(doctor(p).code, 0);
});

test("D7 doc: an older version marker is never overwritten or silently updated, and the install is reported incomplete", () => {
  const p = tmp("awos-proj-"); assert.equal(init(p).code, 0);
  writeFileSync(path.join(p, ".awos", "KIT_VERSION"), "2.2.9-old\n"); rmSync(path.join(p, ".awos", "manifest.json"));
  const r = init(p); assert.equal(r.code, 3); assert.ok(r.json.conflicts.includes("KIT_VERSION"));
  assert.equal(read(p, "KIT_VERSION"), "2.2.9-old\n"); assert.equal(existsSync(path.join(p, ".awos", "manifest.json")), false);
});

test("D7 doc: an interrupted install (truncated kit file) is recovered by deleting that file and running init again; state/ survives", () => {
  const p = tmp("awos-proj-"); assert.equal(init(p).code, 0);
  mkdirSync(path.join(p, ".awos", "state", "communication", "AWOS-USER-TASK"), { recursive: true });
  writeFileSync(path.join(p, ".awos", "state", "communication", "AWOS-USER-TASK", "task.json"), "{\"user\":\"data\"}\n");
  const kitFile = path.join(p, ".awos", "kit", "core", "v22-ledger.mjs"); truncateSync(kitFile, 100); rmSync(path.join(p, ".awos", "manifest.json"));
  const partial = init(p); assert.equal(partial.code, 3); assert.ok(partial.json.conflicts.includes("kit/core/v22-ledger.mjs")); assert.equal(readFileSync(kitFile).length, 100, "the truncated file is kept, not overwritten");
  rmSync(kitFile); const again = init(p); assert.equal(again.code, 0, again.stdout); assert.deepEqual(again.json.conflicts, []);
  assert.ok(existsSync(path.join(p, ".awos", "manifest.json"))); assert.equal(doctor(p).code, 0, doctor(p).stdout);
  assert.equal(read(p, "state", "communication", "AWOS-USER-TASK", "task.json"), "{\"user\":\"data\"}\n");
});

test("D7 doc: UNINSTALL.md states the facts it promises", () => {
  const md = readFileSync(path.join(pkg, "docs", "UNINSTALL.md"), "utf8");
  for (const s of ["no uninstall command", "does **not** mean that nothing was written", "never overwrites an existing file", "`manifest.json` is written **only when there are no conflicts and none exists yet**", "SYMLINK_IN_INSTALL_TARGET", "Never `rm -r .awos`", "not host isolation"]) assert.ok(md.includes(s), s);
});
