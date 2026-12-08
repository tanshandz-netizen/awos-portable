// PKG-2 package tests: provider authorization / stop-gate behaviour survives the packaging cut, host-neutral fail-closed checks,
// space/CJK install paths, upgrade-pending warning. Synthetic data only. Package layout: test/portable/ -> ../../
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const awos = path.join(pkg, "cli", "awos.mjs");
const ex = (f) => JSON.parse(readFileSync(path.join(pkg, "examples", "synthetic-project", f), "utf8"));
const temps = [];
const tmp = (p = "awos-pkg2-") => { const d = mkdtempSync(path.join(tmpdir(), p)); temps.push(d); return d; };
test.after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const cli = (args, cwd = tmp()) => { const r = spawnSync(process.execPath, [awos, ...args], { encoding: "utf8", cwd, env: { PATH: process.env.PATH, HOME: tmp("awos-home-") } }); let json; try { json = JSON.parse(r.stdout); } catch { try { json = JSON.parse(r.stdout.trim().split("\n").pop()); } catch { /* not JSON */ } } return { code: r.status, json, stderr: r.stderr }; };
function route(mut = () => {}) {
  const x = { request: ex("request.json"), catalog: ex("catalog.json"), providers: ex("providers.json"), authorization: ex("authorization.json") };
  mut(x); const d = tmp(); const a = ["route", "route"];
  for (const k of Object.keys(x)) { const f = path.join(d, `${k}.json`); writeFileSync(f, typeof x[k] === "string" ? x[k] : JSON.stringify(x[k])); a.push(`--${k}`, f); }
  a.push("--now", "2030-01-02T00:00:00Z"); return cli(a, d);
}
const P = "example-worker";

test("route baseline succeeds only with explicit authorization", () => {
  const r = route(); assert.equal(r.code, 0); assert.equal(r.json.decision.primary.model, "gpt-6.2-luna");
});
test("no provider authorization / model catalog alone / missing field: refused", () => {
  assert.equal(route((x) => { x.authorization.providers = []; }).json.code, "NO_ELIGIBLE_MODEL");
  assert.equal(route((x) => { x.authorization.models = []; }).json.code, "NO_ELIGIBLE_MODEL");
  assert.equal(route((x) => { delete x.authorization.providers; }).json.code, "INVALID_INPUT");
  const tpl = JSON.parse(readFileSync(path.join(pkg, "templates", "authorization.json"), "utf8"));
  assert.equal(route((x) => { x.authorization = tpl; }).json.ok, false);
});
test("gated, unrecorded, unknown and garbage provider availability never route", () => {
  for (const a of ["STOPPED_GATE", "DISABLED", "UNAVAILABLE", "UNKNOWN", "STOPED_GATE", ""]) {
    const r = route((x) => { x.providers.providers[P].availability = a; });
    assert.equal(r.json.ok, false, a); assert.equal(r.json.rejected[0].code, "PROVIDER_GATED", a);
  }
  assert.equal(route((x) => { delete x.providers.providers[P].availability; }).json.ok, false);
  assert.equal(route((x) => { x.providers.providers = {}; }).json.rejected[0].code, "PROVIDER_UNRECORDED");
});
test("limited release, expiry, garbage dates, unknown models and bad efforts are refused", () => {
  assert.equal(route((x) => { x.authorization.models = ["gpt-6.2-luna"]; x.request.difficulty = "hard"; x.request.risk = "high"; }).json.ok, false);
  assert.equal(route((x) => { x.authorization.valid_until_utc = "2030-01-01T00:00:00Z"; }).json.code, "AUTH_EXPIRED");
  assert.equal(route((x) => { x.authorization.valid_until_utc = "not-a-date"; }).json.ok, false);
  const unk = route((x) => { x.catalog.providers[0].models = [{ id: "totally-unknown-9", options: [{ id: "reasoningEffort", values: ["low"], default: "low" }] }]; x.authorization.models = ["totally-unknown-9"]; });
  assert.equal(unk.json.ok, false); assert.equal(unk.json.rejected[0].code, "NOT_ROUTABLE");
  assert.equal(route((x) => { for (const m of x.catalog.providers[0].models) m.options[0].values = ["ultra-turbo"]; }).json.ok, false);
  assert.equal(route((x) => { x.catalog = { providers: [] }; }).json.ok, false);
  assert.equal(route((x) => { x.catalog = "{{{"; }).code, 2);
  assert.equal(route((x) => { x.authorization.runtime_modes = ["full-access"]; }).json.ok, false);
});
test("canDispatch: allowlisted availability, explicit runtimeMode, no full-access for workers, both profiles", async () => {
  const { canDispatch } = await import(pathToFileURL(path.join(pkg, "core", "v22-receipt.mjs")).href);
  const { MANUAL_PROFILE, T3_PROFILE } = await import(pathToFileURL(path.join(pkg, "core", "v22-host-profile.mjs")).href);
  const tpl = JSON.parse(readFileSync(path.join(pkg, "templates", "providers.json"), "utf8"));
  const prov = (a) => { const x = { providers: { [P]: structuredClone(tpl.providers.example_worker) } }; x.providers[P].availability = a; return x; };
  const req = (o = {}) => ({ provider: P, model: "gpt-6.2-luna", reasoningEffort: "low", runtimeMode: "approval-required", ...o });
  for (const profile of [T3_PROFILE, MANUAL_PROFILE]) {
    assert.equal(canDispatch(req(), prov("AVAILABLE_LIMITED"), profile).ok, true);
    for (const a of ["STOPPED_GATE", "DISABLED", "UNAVAILABLE", "UNKNOWN", "PWNED", undefined]) assert.equal(canDispatch(req(), prov(a), profile).ok, false, String(a));
    for (const m of [undefined, "inherit", "full-access", "root"]) assert.equal(canDispatch(req({ runtimeMode: m }), prov("AVAILABLE"), profile).ok, false, String(m));
    assert.equal(canDispatch(req({ model: "gpt-9-zzz" }), prov("AVAILABLE"), profile).ok, false);
    assert.equal(canDispatch(req({ reasoningEffort: "ultra" }), prov("AVAILABLE"), profile).ok, false);
  }
  const noReasoning = prov("AVAILABLE"); delete noReasoning.providers[P].models["gpt-6.2-luna"].reasoning;
  assert.deepEqual(canDispatch(req(), noReasoning, T3_PROFILE).ok, false);
});
test("manual mode never reports host provenance as PASS", async () => {
  const { verifyProvenance } = await import(pathToFileURL(path.join(pkg, "core", "v22-provenance.mjs")).href);
  const { MANUAL_PROFILE } = await import(pathToFileURL(path.join(pkg, "core", "v22-host-profile.mjs")).href);
  assert.equal(verifyProvenance({ expected: {}, attempts: [] }, MANUAL_PROFILE).code, "UNAVAILABLE");
  const root = path.join(tmp(), "proj"); mkdirSync(root);
  assert.equal(cli(["init", root, "--host", "manual"]).code, 0);
  const d = cli(["doctor", "--project-root", root]).json;
  assert.equal(d.checks.find((c) => c.id === "host_provenance").status, "UNAVAILABLE");
});
test("install into a path with spaces and CJK; reinstall keeps user data; upgrade-pending is a WARN", () => {
  const root = path.join(tmp(), "\u65b0\u9879\u76ee with space"); mkdirSync(root);
  const first = cli(["init", root, "--host", "t3"]); assert.equal(first.code, 0);
  const mine = path.join(root, ".awos", "state", "communication", "mine.json"); writeFileSync(mine, '{"mine":1}');
  writeFileSync(path.join(root, ".awos", "providers.json"), '{"user":"edited"}');
  const again = cli(["init", root, "--host", "t3"]); assert.equal(again.code, 3); assert.deepEqual(again.json.conflicts, ["providers.json"]);
  assert.equal(readFileSync(path.join(root, ".awos", "providers.json"), "utf8"), '{"user":"edited"}');
  assert.equal(readFileSync(mine, "utf8"), '{"mine":1}');
  const copy = path.join(tmp(), "pkg copy \u5305"); cpSync(pkg, copy, { recursive: true });
  const ok = spawnSync(process.execPath, [path.join(copy, "cli", "awos.mjs"), "doctor", "--project-root", root], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp() } });
  assert.equal(JSON.parse(ok.stdout).checks.find((c) => c.id === "package_vs_project_version").status, "PASS");
  writeFileSync(path.join(copy, "VERSION"), "9.9.9\n");
  const warn = spawnSync(process.execPath, [path.join(copy, "cli", "awos.mjs"), "doctor", "--project-root", root], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp() } });
  assert.equal(JSON.parse(warn.stdout).checks.find((c) => c.id === "package_vs_project_version").status, "WARN");
});
