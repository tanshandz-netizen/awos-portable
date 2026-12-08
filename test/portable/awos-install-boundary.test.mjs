// PKG-5 Phase C D5: the installer must never write outside the project through symlinks.
// Package layout: test/portable/ -> ../../cli/awos.mjs. Local path-boundary protection only (not host isolation, not a race-proof guarantee).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync, symlinkSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const awos = path.join(pkg, "cli", "awos.mjs");
const temps = [];
const tmp = (p = "awos-bnd-") => { const d = mkdtempSync(path.join(tmpdir(), p)); temps.push(d); return d; };
test.after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const init = (projectRoot, host = "manual") => {
  const r = spawnSync(process.execPath, [awos, "init", projectRoot, "--host", host], { encoding: "utf8", cwd: tmp("awos-cwd-"), env: { PATH: process.env.PATH, HOME: tmp("awos-home-"), TMPDIR: process.env.TMPDIR ?? tmpdir() } });
  let json; try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
};
const listAll = (dir) => { const out = []; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); out.push(path.relative(dir, f)); if (e.isDirectory()) walk(f); } }; walk(dir); return out.sort(); };
// A sibling directory outside the project that must stay exactly as created (with a sentinel file).
const outsideDir = () => { const d = tmp("awos-outside-"); writeFileSync(path.join(d, "sentinel.txt"), "keep\n"); return d; };
const untouched = (d) => { assert.deepEqual(listAll(d), ["sentinel.txt"], "nothing was written outside the project"); assert.equal(readFileSync(path.join(d, "sentinel.txt"), "utf8"), "keep\n"); };
const refused = (r) => { assert.notEqual(r.code, 0, r.stdout + r.stderr); assert.equal(r.json?.ok, false, r.stdout + r.stderr); assert.match(r.stdout + r.stderr, /symbolic link|symlink/i); };

test("D5: a normal project installs", () => {
  const p = tmp("awos-proj-");
  const r = init(p);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.json.ok, true);
  assert.ok(existsSync(path.join(p, ".awos", "manifest.json")));
});

test("D5: Chinese and space paths install", () => {
  const base = tmp("awos-proj-");
  const p = path.join(base, "\u9879\u76ee \u4e00 with space"); // Chinese characters spelled as escapes so the package stays free of non-English literals
  mkdirSync(p);
  const r = init(p, "t3");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(existsSync(path.join(p, ".awos", "kit", "core")));
});

test("D5: an alias above the project root (like macOS /tmp) keeps working", () => {
  const real = tmp("awos-real-");
  const aliasParent = tmp("awos-alias-");
  const alias = path.join(aliasParent, "alias");
  symlinkSync(real, alias);
  const p = path.join(alias, "proj");
  mkdirSync(p);
  const r = init(p);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(existsSync(path.join(real, "proj", ".awos", "manifest.json")), "files landed in the real project directory");
});

test("D5: .awos pointing outside the project is refused with zero writes outside", () => {
  const p = tmp("awos-proj-");
  const out = outsideDir();
  symlinkSync(out, path.join(p, ".awos"));
  const r = init(p);
  refused(r);
  untouched(out);
  assert.equal(lstatSync(path.join(p, ".awos")).isSymbolicLink(), true, "the link was not replaced or followed");
});

test("D5: .awos pointing at another place inside the project is refused too (first release refuses symlinks in the install target)", () => {
  const p = tmp("awos-proj-");
  mkdirSync(path.join(p, "elsewhere"));
  symlinkSync(path.join(p, "elsewhere"), path.join(p, ".awos"));
  const r = init(p);
  refused(r);
  assert.deepEqual(readdirSync(path.join(p, "elsewhere")), []);
});

for (const sub of ["state", path.join("state", "communication"), "kit", "templates", "skills"]) {
  test(`D5: .awos/${sub} pointing outside is refused, zero writes outside, nothing partially installed`, () => {
    const p = tmp("awos-proj-");
    const out = outsideDir();
    const target = path.join(p, ".awos", sub);
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(out, target);
    const before = listAll(path.join(p, ".awos"));
    const r = init(p);
    refused(r);
    untouched(out);
    assert.deepEqual(listAll(path.join(p, ".awos")), before, "the check runs before any write: no file or directory was added under .awos");
  });
}

test("D5: a nested kit directory pointing outside is refused before any write", () => {
  const p = tmp("awos-proj-");
  const out = outsideDir();
  mkdirSync(path.join(p, ".awos", "kit"), { recursive: true });
  symlinkSync(out, path.join(p, ".awos", "kit", "core"));
  const r = init(p);
  refused(r);
  untouched(out);
  assert.equal(existsSync(path.join(p, ".awos", "manifest.json")), false);
});

test("D5: a destination file that is a symlink is a conflict; its target is not written", () => {
  const p = tmp("awos-proj-");
  const out = outsideDir();
  const victim = path.join(out, "victim.json");
  writeFileSync(victim, "{\"owner\":\"user\"}\n");
  mkdirSync(path.join(p, ".awos"));
  symlinkSync(victim, path.join(p, ".awos", "providers.json"));
  const r = init(p);
  assert.notEqual(r.code, 0);
  assert.equal(r.json?.ok, false);
  assert.ok(r.json.conflicts.includes("providers.json"));
  assert.equal(readFileSync(victim, "utf8"), "{\"owner\":\"user\"}\n");
  assert.equal(readdirSync(out).sort().join(","), "sentinel.txt,victim.json");
});

test("D5: existing user configuration is not overwritten", () => {
  const p = tmp("awos-proj-");
  mkdirSync(path.join(p, ".awos"));
  const mine = path.join(p, ".awos", "providers.json");
  writeFileSync(mine, "{\"mine\":true}\n");
  const r = init(p);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.ok(r.json.conflicts.includes("providers.json"));
  assert.equal(readFileSync(mine, "utf8"), "{\"mine\":true}\n");
  assert.equal(existsSync(path.join(p, ".awos", "manifest.json")), false, "an incomplete install is not presented as complete");
});

test("D5: repeat install is idempotent", () => {
  const p = tmp("awos-proj-");
  assert.equal(init(p).code, 0);
  const before = listAll(path.join(p, ".awos"));
  const again = init(p);
  assert.equal(again.code, 0);
  assert.equal(again.json.created, 0);
  assert.deepEqual(listAll(path.join(p, ".awos")), before);
});

test("D5: a project root that is itself a symlink is still refused", () => {
  const real = tmp("awos-real-");
  const holder = tmp("awos-holder-");
  const link = path.join(holder, "proj-link");
  symlinkSync(real, link);
  const r = init(link);
  assert.notEqual(r.code, 0);
  assert.deepEqual(readdirSync(real), []);
});

test("D5: the check does not depend on realpath of the whole path (project under a real path equal to its resolved form installs)", () => {
  const p = realpathSync(tmp("awos-proj-"));
  assert.equal(init(p).code, 0);
});
