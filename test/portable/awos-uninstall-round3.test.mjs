// PKG-5 Phase C Round 3 (D11, invariant I6): the documented uninstall procedure must not cross the authorized file boundary under ANY representation of the project path
// (trailing slash, dot segments, aliases, symlinks, CJK/spaces). Blocks are taken from docs/UNINSTALL.md and run verbatim on disposable synthetic projects only.
// Package layout: test/portable/ -> ../../
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync, readdirSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const awos = path.join(pkg, "cli", "awos.mjs");
const temps = [];
const tmp = (p = "awos-u3-") => { const d = mkdtempSync(path.join(tmpdir(), p)); temps.push(d); return d; };
test.after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const home = tmp("awos-home-");
const cli = (args, cwd) => spawnSync(process.execPath, [awos, ...args], { encoding: "utf8", cwd: cwd ?? tmp("awos-cwd-"), env: { PATH: process.env.PATH, HOME: home } });
const md = readFileSync(path.join(pkg, "docs", "UNINSTALL.md"), "utf8");
const blocks = [...md.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1]);
const uninstall = (env, cwd) => { let last; for (const b of blocks) { last = spawnSync("sh", ["-c", b], { cwd, env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: "utf8" }); if (last.status !== 0) break; } return last; };
const snapshot = (dir) => { const out = {}; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.isFile()) out[path.relative(dir, f)] = createHash("sha256").update(readFileSync(f)).digest("hex"); else out[path.relative(dir, f)] = "link"; } }; walk(dir); return out; };
const installed = (name = "proj-") => { const p = tmp(name); assert.equal(cli(["init", p, "--host", "manual"]).status, 0); writeFileSync(path.join(p, "business.txt"), "keep\n"); writeFileSync(path.join(p, ".awos", "state", "task.txt"), "task data\n"); return p; };
const kitIntact = (p) => existsSync(path.join(p, ".awos", "kit")) && existsSync(path.join(p, ".awos", "KIT_VERSION")) && existsSync(path.join(p, ".awos", "manifest.json"));

test("D11 a symlinked project path is refused WITH and WITHOUT a trailing slash and the sibling project's kit is untouched", () => {
  const victim = installed(), holder = tmp("awos-holder-"), cwd = installed("awos-cwd-");
  const link = path.join(holder, "alias"); symlinkSync(victim, link);
  const before = snapshot(victim), cwdBefore = snapshot(cwd);
  for (const PROJECT of [link, `${link}/`, `${link}//`, `${link}/.`, `${link}/../alias`, `${link}/../alias/`]) {
    for (const CONFIRM of ["yes", ""]) {
      const r = uninstall({ PROJECT, CONFIRM }, cwd);
      assert.notEqual(r.status, 0, `${JSON.stringify(PROJECT)} confirm=${CONFIRM || "no"}: ${r.stdout}${r.stderr}`);
      assert.deepEqual(snapshot(victim), before, `the sibling project is byte-identical (${PROJECT})`);
      assert.deepEqual(snapshot(cwd), cwdBefore, "the current directory project is untouched");
    }
  }
  assert.ok(kitIntact(victim));
});
test("D11 dot and dot-dot segments that name a real directory are either refused or act ONLY on that exact directory; never on a sibling", () => {
  const a = installed(), b = installed(); const beforeB = snapshot(b);
  const weird = [`${a}/.`, `${a}/./`, `${a}/../${path.basename(a)}`, `${path.dirname(a)}/./${path.basename(a)}`];
  for (const PROJECT of weird) { const r = uninstall({ PROJECT, CONFIRM: "" }, tmp("awos-cwd-")); assert.ok(r.status === 0 || r.status === 2 || r.status === 3, PROJECT); assert.deepEqual(snapshot(b), beforeB, PROJECT); }
  assert.ok(kitIntact(a), "a dry run removes nothing");
  assert.deepEqual(snapshot(b), beforeB);
});
test("D11 .awos symlink and kit-ancestor symlink are refused; nothing is removed anywhere", () => {
  const victim = installed(), project = tmp("awos-proj-"); symlinkSync(path.join(victim, ".awos"), path.join(project, ".awos")); const before = snapshot(victim);
  for (const PROJECT of [project, `${project}/`]) { const r = uninstall({ PROJECT, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.notEqual(r.status, 0, PROJECT); assert.deepEqual(snapshot(victim), before); }
  const p2 = installed(), outside = tmp("awos-outside-"); mkdirSync(path.join(outside, "core"), { recursive: true }); writeFileSync(path.join(outside, "core", "x.mjs"), "outside\n");
  rmSync(path.join(p2, ".awos", "kit"), { recursive: true }); symlinkSync(outside, path.join(p2, ".awos", "kit"));
  for (const PROJECT of [p2, `${p2}/`]) { const r = uninstall({ PROJECT, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.notEqual(r.status, 0, PROJECT); assert.ok(existsSync(path.join(outside, "core", "x.mjs")), "link target untouched"); }
});
test("D11 legitimate paths still work: normal form (no trailing slash) in plain, space and CJK directories, repeat uninstall, reinstall; user state and configuration survive. A trailing slash is refused (fail closed) and removes nothing", () => {
  for (const name of ["plain-", "with space ", "\u9879\u76ee \u4e2d\u6587 "]) {
    const p = installed(name);
    const slashed = uninstall({ PROJECT: `${p}/`, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.notEqual(slashed.status, 0, `${name}: trailing slash is refused`); assert.ok(kitIntact(p), "nothing removed by the refused spelling");
    const dry = uninstall({ PROJECT: p, CONFIRM: "" }, tmp("awos-cwd-")); assert.equal(dry.status, 0, `${name}: ${dry.stderr}`); assert.ok(kitIntact(p), "dry run removes nothing");
    const real = uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")); assert.equal(real.status, 0, `${name}: ${real.stderr}`);
    assert.equal(existsSync(path.join(p, ".awos", "kit")), false); assert.equal(readFileSync(path.join(p, ".awos", "state", "task.txt"), "utf8"), "task data\n"); assert.equal(readFileSync(path.join(p, "business.txt"), "utf8"), "keep\n"); assert.ok(existsSync(path.join(p, ".awos", "config.json")));
    assert.equal(uninstall({ PROJECT: p, CONFIRM: "yes" }, tmp("awos-cwd-")).status, 0, "repeat is safe");
    assert.equal(cli(["init", p, "--host", "manual"]).status, 0, "reinstall"); assert.ok(kitIntact(p));
  }
});
test("D11 install (init) obeys the same boundary: a symlinked project path is refused with and without a trailing slash and writes nothing into the target", () => {
  const victim = tmp("awos-victim-"), holder = tmp("awos-holder-"); symlinkSync(victim, path.join(holder, "alias")); const link = path.join(holder, "alias");
  for (const target of [link, `${link}/`, `${link}/.`]) { const r = cli(["init", target, "--host", "manual"]); assert.notEqual(r.status, 0, `${target}: ${r.stdout}`); assert.deepEqual(readdirSync(victim), [], `nothing was written through ${target}`); }
});
