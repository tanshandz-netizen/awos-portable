import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { buildPreflightRecord, ALL_CHECK_CODES } from "../../core/v22-flow.mjs";

const cliPath = fileURLToPath(new URL("../../cli/commands/v22-ledger-cli.mjs", import.meta.url));
const modulePath = fileURLToPath(new URL("../../core/v22-ledger.mjs", import.meta.url));
const H = "a".repeat(64);
const fixture = () => ({
  task_id: "AWOS-CLI-001", attempt: 1, authorization_id: "AUTH-CLI-001",
  authorization_valid_until_utc: "2030-01-01T00:00:00Z", target: { provider_instance: "codex", model: "gpt-6-sol", reasoning_effort: "high" },
  runtime_mode: "auto-accept-edits", allowed_paths: ["src/a.mjs"], retry_limit: 0,
  soft_timeout_minutes: 30, acceptance: ["works"], stop_conditions: ["stop"], payload: "task body",
  created_utc: "2026-12-05T22:00:00Z",
});
async function temp(t) { const dir = await mkdtemp(path.join(os.tmpdir(), "v22-cli-")); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
function call(dir, command, args = []) {
  const p = spawnSync(process.execPath, [cliPath, command, "--base", dir, ...args], { encoding: "utf8" });
  assert.equal(p.stderr, "");
  assert.equal(p.stdout.trim().split("\n").length, 1, p.stdout);
  let body; assert.doesNotThrow(() => body = JSON.parse(p.stdout));
  return { exit: p.status, body };
}
const task = ["--task", "AWOS-CLI-001"];
const v = (n) => ["--expected-version", String(n)];
async function created(t, overrides = {}) {
  const dir = await temp(t), input = path.join(dir, "input.json");
  await writeFile(input, JSON.stringify({ ...fixture(), ...overrides }));
  const r = call(dir, "create", ["--input", input]); assert.equal(r.exit, 0, JSON.stringify(r.body));
  return dir;
}
// P4-B: deliver now requires a valid preflight record (R1-F01); the helper builds one from the task record on disk.
// PKG-5 Phase C (D1/D2): deliver uses the system clock and re-judges the router and child authorizations from the files, so the helper writes both files and binds
// their hashes, and as_of is relative to the real clock (the CLI no longer accepts --now on deliver). Exact age boundaries stay covered at verifyPreflightRecord level.
const realIso = (secondsAgo = 60) => new Date(Date.now() - secondsAgo * 1000).toISOString();
const sha = (b) => createHash("sha256").update(b).digest("hex");
function bindings(dir, { routerUntil = "2030-12-31T00:00:00Z", childText = "{\"authorization_id\":\"AUTH-CLI-001\"}\n" } = {}) {
  const child = path.join(dir, "AWOS-CLI-001", "authorization.json"), router = path.join(dir, "router-authorization.json");
  writeFileSync(child, childText); writeFileSync(router, `${JSON.stringify({ providers: ["codex"], valid_until_utc: routerUntil })}\n`);
  const rec = JSON.parse(readFileSync(path.join(dir, "AWOS-CLI-001", "task.json"), "utf8"));
  const earlier = Date.parse(routerUntil) <= Date.parse(rec.authorization_valid_until_utc) ? routerUntil : rec.authorization_valid_until_utc;
  return { router, child, hashes: { router_authorization_sha256: sha(readFileSync(router)), child_authorization_sha256: sha(readFileSync(child)), effective_valid_until_utc: earlier } };
}
const routerFile = (dir) => path.join(dir, "router-authorization.json");
const preflightFile = (dir, patch = {}, bind = {}) => {
  const rec = JSON.parse(readFileSync(path.join(dir, "AWOS-CLI-001", "task.json"), "utf8"));
  const file = path.join(dir, "preflight.json");
  const b = bindings(dir, bind);
  writeFileSync(file, JSON.stringify({ ...buildPreflightRecord({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] }, { task_id: "AWOS-CLI-001", attempt: 1, as_of_utc: realIso(60), ledger_version: 1, task_spec_sha256: rec.task_spec_sha256, payload_sha256: rec.payload_sha256, ...b.hashes }), ...patch }));
  return file;
};
const deliver = (dir) => call(dir, "deliver", [...task, ...v(1), "--observed-runtime-mode", "auto-accept-edits", "--preflight", preflightFile(dir), "--router-authorization-file", routerFile(dir)]);
const dispatched = (dir, n = 2) => call(dir, "dispatched", [...task, ...v(n), "--run-id", "r", "--host-task-id", "h", "--child-thread-id", "c"]);
const receipt = (dir, n = 3) => call(dir, "receipt", [...task, ...v(n), "--receipt-sha256", H]);

test("CLI --help is one JSON line", async (t) => { const dir = await temp(t); const r = call(dir, "--help"); assert.equal(r.exit, 0); assert.equal(r.body.ok, true); assert.ok(r.body.commands.includes("reconcile")); });
test("CLI create reports path and hashes", async (t) => { const dir = await created(t); const r = call(dir, "status", task); assert.equal(r.body.version, 1); assert.equal(r.body.status, "READY"); });
test("CLI create identical is duplicate", async (t) => { const dir = await temp(t), input = path.join(dir, "input.json"); await writeFile(input, JSON.stringify(fixture())); assert.equal(call(dir, "create", ["--input", input]).body.result, "CREATED"); assert.equal(call(dir, "create", ["--input", input]).body.result, "DUPLICATE_SAME"); });
test("CLI check-dispatch READY is allowed", async (t) => { const dir = await created(t); const r = call(dir, "check-dispatch", task); assert.equal(r.exit, 0); assert.equal(r.body.ok, true); });
test("CLI deliver succeeds", async (t) => { const dir = await created(t); const r = deliver(dir); assert.equal(r.exit, 0); assert.equal(r.body.status, "DELIVERING"); assert.equal(r.body.version, 2); });
test("CLI second deliver is refused", async (t) => { const dir = await created(t); deliver(dir); const r = deliver(dir); assert.equal(r.exit, 3); assert.equal(r.body.ok, false); });
test("CLI dispatched succeeds", async (t) => { const dir = await created(t); deliver(dir); const r = dispatched(dir); assert.equal(r.exit, 0); assert.equal(r.body.status, "DISPATCHED"); });
test("CLI receipt succeeds", async (t) => { const dir = await created(t); deliver(dir); dispatched(dir); const r = receipt(dir); assert.equal(r.exit, 0); assert.equal(r.body.status, "RECEIPT_RECORDED"); });
test("CLI accepted verdict succeeds", async (t) => { const dir = await created(t); deliver(dir); dispatched(dir); receipt(dir); const r = call(dir, "verdict", [...task, ...v(4), "--accepted", "--review-sha256", H]); assert.equal(r.exit, 0); assert.equal(r.body.status, "ACCEPTED"); });
test("CLI rejected verdict succeeds", async (t) => { const dir = await created(t); deliver(dir); dispatched(dir); receipt(dir); const r = call(dir, "verdict", [...task, ...v(4), "--rejected", "--review-sha256", H]); assert.equal(r.exit, 0); assert.equal(r.body.status, "REJECTED"); });
test("CLI uncertain succeeds", async (t) => { const dir = await created(t); deliver(dir); const r = call(dir, "uncertain", [...task, ...v(2), "--reason", "host unknown"]); assert.equal(r.exit, 0); assert.equal(r.body.status, "STOPPED_UNCERTAIN"); });
test("CLI cancel-requested succeeds", async (t) => { const dir = await created(t); deliver(dir); dispatched(dir); const r = call(dir, "cancel-requested", [...task, ...v(3)]); assert.equal(r.exit, 0); assert.equal(r.body.status, "CANCEL_REQUESTED"); });
test("CLI cancelled requires confirmation and succeeds", async (t) => { const dir = await created(t); deliver(dir); dispatched(dir); call(dir, "cancel-requested", [...task, ...v(3)]); assert.equal(call(dir, "cancelled", [...task, ...v(4)]).exit, 2); const r = call(dir, "cancelled", [...task, ...v(4), "--confirmed"]); assert.equal(r.exit, 0); assert.equal(r.body.status, "CANCELLED"); });
test("CLI recover marks interrupted delivery uncertain", async (t) => { const dir = await created(t); deliver(dir); const r = call(dir, "recover", task); assert.equal(r.exit, 0); assert.equal(r.body.status, "STOPPED_UNCERTAIN"); assert.equal(r.body.action, "RECONCILE_MANUALLY"); });
test("CLI reconcile after recovery records receipt", async (t) => { const dir = await created(t); deliver(dir); call(dir, "recover", task); const r = call(dir, "reconcile", [...task, ...v(3), "--receipt-sha256", H]); assert.equal(r.exit, 0); assert.equal(r.body.status, "RECEIPT_RECORDED"); });
test("CLI full lifecycle status is ACCEPTED", async (t) => { const dir = await created(t); deliver(dir); dispatched(dir); receipt(dir); call(dir, "verdict", [...task, ...v(4), "--accepted", "--review-sha256", H]); const r = call(dir, "status", task); assert.equal(r.exit, 0); assert.equal(r.body.status, "ACCEPTED"); assert.equal(r.body.version, 5); assert.equal(r.body.dispatch_count, 1); });
test("CLI unknown command exits 2", async (t) => { const dir = await temp(t); const r = call(dir, "bogus"); assert.equal(r.exit, 2); assert.equal(r.body.code, "USAGE"); });
test("CLI unknown option exits 2", async (t) => { const dir = await temp(t); assert.equal(call(dir, "status", [...task, "--bogus", "x"]).exit, 2); });
test("CLI relative base exits 2", async (t) => { await temp(t); const r = call("relative", "status", task); assert.equal(r.exit, 2); assert.equal(r.body.code, "USAGE"); });
test("CLI path traversal task exits 2", async (t) => { const dir = await temp(t); assert.equal(call(dir, "status", ["--task", "AWOS-../X"]).exit, 2); });
test("CLI missing task exits 2", async (t) => { const dir = await temp(t); assert.equal(call(dir, "status").exit, 2); });
test("CLI missing expected version exits 2", async (t) => { const dir = await created(t); assert.equal(call(dir, "deliver", task).exit, 2); });
test("CLI invalid now exits 2", async (t) => { const dir = await created(t); assert.equal(call(dir, "check-dispatch", [...task, "--now", "2026-02-29T00:00:00Z"]).exit, 2); });
test("CLI stale expected version exits 3", async (t) => { const dir = await created(t); deliver(dir); const r = call(dir, "dispatched", [...task, ...v(1), "--run-id", "r", "--host-task-id", "h", "--child-thread-id", "c"]); assert.equal(r.exit, 3); assert.equal(r.body.code, "VERSION_CONFLICT"); });
test("CLI missing task exits 4 when identifier is valid", async (t) => { const dir = await temp(t); const r = call(dir, "status", task); assert.equal(r.exit, 4); assert.equal(r.body.code, "NOT_FOUND"); });
test("CLI missing receipt hash exits 2", async (t) => { const dir = await created(t); assert.equal(call(dir, "receipt", [...task, ...v(1)]).exit, 2); });
test("CLI verdict requires one flag", async (t) => { const dir = await created(t); assert.equal(call(dir, "verdict", [...task, ...v(1), "--review-sha256", H]).exit, 2); assert.equal(call(dir, "verdict", [...task, ...v(1), "--accepted", "--rejected", "--review-sha256", H]).exit, 2); });
test("CLI source has only authorized imports and APIs", async () => {
  const [cli, source] = await Promise.all([readFile(cliPath, "utf8"), readFile(modulePath, "utf8")]);
  const imports = [...cli.matchAll(/^import\s+.*?\s+from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.deepEqual(imports.filter((x) => !x.startsWith("node:")), ["../../core/v22-flow.mjs", "../../core/v22-ledger.mjs"]); // P4-B: the flow module supplies the pure preflight verifier
  for (const content of [cli, source]) assert.doesNotMatch(content, /\b(?:child_process|fetch\s*\(|eval\s*\(|new\s+Function\s*\(|process\.env)\b/);
});

test("CLI help without a base is one successful JSON line", () => {
  const p = spawnSync(process.execPath, [cliPath, "--help"], { encoding: "utf8" });
  assert.equal(p.status, 0);
  assert.equal(p.stderr, "");
  assert.equal(p.stdout.trim().split("\n").length, 1);
  assert.equal(JSON.parse(p.stdout).ok, true);
});

test("CLI help rejects unrelated options", async (t) => {
  const dir = await temp(t);
  assert.equal(call(dir, "--help", ["--bogus", "x"]).exit, 2);
});

test("CLI status exposes the required top-level fields", async (t) => {
  const dir = await created(t);
  const { exit, body } = call(dir, "status", task);
  assert.equal(exit, 0);
  assert.deepEqual(Object.keys(body).sort(), ["ok", "task_id", "attempt", "status", "version", "dispatch_count", "tip_sha256"].sort());
  assert.match(body.tip_sha256, /^[0-9a-f]{64}$/);
});

test("CLI check-dispatch reports policy at the top level", async (t) => {
  const dir = await created(t);
  deliver(dir);
  const { exit, body } = call(dir, "check-dispatch", task);
  assert.equal(exit, 3);
  assert.equal(body.ok, false);
  assert.equal(body.code, "UNCERTAIN");
  assert.equal(body.status, "DELIVERING");
  assert.equal(body.version, 2);
  assert.equal(body.redispatch_allowed, false);
  assert.equal(typeof body.reason, "string");
});

test("CLI recover reports identity and action at the top level", async (t) => {
  const dir = await created(t);
  deliver(dir);
  const { exit, body } = call(dir, "recover", task);
  assert.equal(exit, 0);
  assert.equal(body.task_id, "AWOS-CLI-001");
  assert.equal(body.attempt, 1);
  assert.equal(body.status, "STOPPED_UNCERTAIN");
  assert.equal(body.version, 3);
  assert.equal(body.action, "RECONCILE_MANUALLY");
  assert.equal(body.redispatch_allowed, false);
});

test("CLI all state changes expose identity, version, status and result", async (t) => {
  const dir = await temp(t), input = path.join(dir, "input.json");
  await writeFile(input, JSON.stringify(fixture()));
  const results = [
    call(dir, "create", ["--input", input]),
    deliver(dir),
    dispatched(dir), receipt(dir),
    call(dir, "verdict", [...task, ...v(4), "--accepted", "--review-sha256", H]),
  ];
  for (const { exit, body } of results) {
    assert.equal(exit, 0);
    assert.equal(body.task_id, "AWOS-CLI-001");
    assert.equal(body.attempt, 1);
    assert.equal(typeof body.result, "string");
    assert.equal(typeof body.status, "string");
    assert.ok(Number.isInteger(body.version));
  }
  assert.match(results[0].body.task_spec_sha256, /^[0-9a-f]{64}$/);
  assert.match(results[0].body.payload_sha256, /^[0-9a-f]{64}$/);
  assert.equal(results[0].body.path, path.join(dir, "AWOS-CLI-001/task.json"));
});

test("CLI interrupted lifecycle reconciles and records a verdict", async (t) => {
  const dir = await created(t);
  assert.equal(deliver(dir).body.status, "DELIVERING");
  assert.equal(call(dir, "recover", task).body.status, "STOPPED_UNCERTAIN");
  const recoveredAgain = call(dir, "recover", task);
  assert.equal(recoveredAgain.body.version, 3);
  const reconciled = call(dir, "reconcile", [...task, ...v(3), "--receipt-sha256", H]);
  assert.equal(reconciled.body.status, "RECEIPT_RECORDED");
  const verdict = call(dir, "verdict", [...task, ...v(4), "--accepted", "--review-sha256", H]);
  assert.equal(verdict.body.status, "ACCEPTED");
});

test("CLI explicit uncertain lifecycle reconciles", async (t) => {
  const dir = await created(t);
  deliver(dir);
  const uncertain = call(dir, "uncertain", [...task, ...v(2), "--reason", "host unknown"]);
  assert.equal(uncertain.body.status, "STOPPED_UNCERTAIN");
  const reconciled = call(dir, "reconcile", [...task, ...v(3), "--receipt-sha256", H]);
  assert.equal(reconciled.exit, 0);
  assert.equal(reconciled.body.version, 4);
});

test("CLI same receipt with stale version is idempotent", async (t) => {
  const dir = await created(t);
  deliver(dir); dispatched(dir);
  assert.equal(receipt(dir).body.result, "PERSISTED");
  const duplicate = receipt(dir);
  assert.equal(duplicate.exit, 0);
  assert.equal(duplicate.body.result, "DUPLICATE_SAME");
  assert.equal(duplicate.body.version, 4);
});

test("CLI version conflict is refused with exit 3", async (t) => {
  const dir = await created(t);
  deliver(dir);
  const { exit, body } = call(dir, "uncertain", [...task, ...v(1), "--reason", "late"]);
  assert.equal(exit, 3);
  assert.equal(body.code, "VERSION_CONFLICT");
});

test("CLI illegal transition is refused with exit 3", async (t) => {
  const dir = await created(t);
  const { exit, body } = receipt(dir, 1);
  assert.equal(exit, 3);
  assert.equal(body.code, "ILLEGAL_TRANSITION");
});

test("CLI corrupt transition state exits 4", async (t) => {
  const dir = await created(t);
  deliver(dir);
  const folder = path.join(dir, "AWOS-CLI-001/task.transitions");
  await writeFile(path.join(folder, "stray.txt"), "bad");
  const { exit, body } = call(dir, "status", task);
  assert.equal(exit, 4);
  assert.equal(body.code, "CORRUPT");
});

test("CLI missing input is usage error", async (t) => {
  const dir = await temp(t);
  assert.equal(call(dir, "create").exit, 2);
});

test("CLI slash traversal task id is usage error", async (t) => {
  const dir = await temp(t);
  assert.equal(call(dir, "status", ["--task", "AWOS-../escape"]).exit, 2);
  assert.equal(call(dir, "status", ["--task", "AWOS-X/Y"]).exit, 2);
});

test("CLI duplicate option is usage error", async (t) => {
  const dir = await temp(t);
  assert.equal(call(dir, "status", [...task, ...task]).exit, 2);
});

test("CLI missing dispatched identifiers are usage errors", async (t) => {
  const dir = await created(t);
  deliver(dir);
  for (const args of [[], ["--run-id", "r"], ["--run-id", "r", "--host-task-id", "h"]])
    assert.equal(call(dir, "dispatched", [...task, ...v(2), ...args]).exit, 2);
});

test("CLI invalid receipt hash is INVALID_INPUT exit 2", async (t) => {
  const dir = await created(t);
  deliver(dir); dispatched(dir);
  const { exit, body } = call(dir, "receipt", [...task, ...v(3), "--receipt-sha256", "bad"]);
  assert.equal(exit, 2);
  assert.equal(body.code, "INVALID_INPUT");
});

test("CLI CREATED includes durability and duplicate omits it", async (t) => {
  const dir = await temp(t), input = path.join(dir, "input.json"); await writeFile(input, JSON.stringify(fixture()));
  const created = call(dir, "create", ["--input", input]);
  assert.deepEqual(created.body.durability, { file_sync: "OK", dir_sync: "OK" });
  const duplicate = call(dir, "create", ["--input", input]);
  assert.equal(duplicate.body.result, "DUPLICATE_SAME"); assert.equal(Object.hasOwn(duplicate.body, "durability"), false);
});
test("CLI PERSISTED includes durability and duplicate omits it", async (t) => {
  const dir = await created(t); const first = deliver(dir);
  assert.deepEqual(first.body.durability, { file_sync: "OK", dir_sync: "OK" });
  dispatched(dir); const firstReceipt = receipt(dir); const secondReceipt = receipt(dir);
  assert.deepEqual(firstReceipt.body.durability, { file_sync: "OK", dir_sync: "OK" });
  assert.equal(Object.hasOwn(secondReceipt.body, "durability"), false);
});
test("CLI status read failure exits 5 with safe IO detail", async (t) => {
  const dir = await temp(t), base = path.join(dir, "base-file"); await writeFile(base, "x");
  const r = call(base, "status", task);
  assert.equal(r.exit, 5); assert.equal(r.body.code, "IO_ERROR"); assert.equal(r.body.detail.fs_code, "ENOTDIR");
  assert.doesNotMatch(JSON.stringify(r.body), /base-file|private|secret/);
});
test("CLI check-dispatch IO failure exits 5", async (t) => {
  const dir = await temp(t), base = path.join(dir, "base-file"); await writeFile(base, "x");
  const r = call(base, "check-dispatch", task);
  assert.equal(r.exit, 5); assert.equal(r.body.code, "IO_ERROR"); assert.equal(r.body.ok, false); assert.equal(r.body.status, null);
});
test("CLI invalid receipt prints transition detail", async (t) => {
  const dir = await created(t); deliver(dir); dispatched(dir);
  const r = call(dir, "receipt", [...task, ...v(3), "--receipt-sha256", "secret-value"]);
  assert.equal(r.exit, 2); assert.equal(r.body.code, "INVALID_INPUT");
  assert.equal(r.body.message, "RECEIPT_RECORDED: evidence.receipt_sha256 BAD_FORMAT");
  assert.equal(r.body.detail.reason, "BAD_FORMAT"); assert.doesNotMatch(JSON.stringify(r.body), /secret-value/);
});

// ---- V2.3 PKG-4 item 1: the Lead must report the runtimeMode it just read from the host; a disallowed value stops delivery ----
test("PKG-4 deliver without --observed-runtime-mode is a usage error and writes nothing", async (t) => {
  const dir = await created(t);
  const r = call(dir, "deliver", [...task, ...v(1), "--preflight", preflightFile(dir), "--router-authorization-file", routerFile(dir)]);
  assert.equal(r.exit, 2); assert.equal(r.body.code, "USAGE");
  assert.equal(call(dir, "status", task).body.status, "READY");
});
for (const bad of ["full-access", "", "AUTO-ACCEPT-EDITS", "unknown"]) test(`PKG-4 deliver with observed runtimeMode ${JSON.stringify(bad)} stops with RUNTIME_MODE_DRIFT and leaves the ledger READY`, async (t) => {
  const dir = await created(t);
  const r = call(dir, "deliver", [...task, ...v(1), "--observed-runtime-mode", bad, "--preflight", preflightFile(dir), "--router-authorization-file", routerFile(dir)]);
  if (bad === "") { assert.equal(r.exit, 2); return; }
  assert.equal(r.exit, 3); assert.equal(r.body.code, "RUNTIME_MODE_DRIFT"); assert.equal(r.body.ok, false);
  const s = call(dir, "status", task).body; assert.equal(s.status, "READY"); assert.equal(s.dispatch_count, 0); assert.equal(s.version, 1);
});
test("PKG-4 an allowed observed runtimeMode is recorded in the DELIVERING evidence", async (t) => {
  const dir = await created(t);
  const r = deliver(dir); assert.equal(r.exit, 0, JSON.stringify(r.body));
  const entry = JSON.parse(readFileSync(path.join(dir, "AWOS-CLI-001", "task.transitions", readdirSync(path.join(dir, "AWOS-CLI-001", "task.transitions")).sort().at(-1)), "utf8"));
  assert.equal(entry.to, "DELIVERING"); assert.equal(entry.evidence.observed_runtime_mode, "auto-accept-edits");
});

// ---- V2.3 PKG-4 items 3 and 9: deliver reserves the dispatch before the host call; a stale preflight is refused with a refresh hint ----
test("PKG-4 deliver reserves the dispatch (count 1, DELIVERING) and an interrupted delivery recovers as uncertain, never redispatchable", async (t) => {
  const dir = await created(t);
  assert.equal(deliver(dir).exit, 0);
  const s = call(dir, "status", task).body; assert.equal(s.status, "DELIVERING"); assert.equal(s.dispatch_count, 1);
  const rec = call(dir, "recover", task).body; assert.equal(rec.status, "STOPPED_UNCERTAIN"); assert.equal(rec.redispatch_allowed, false);
  assert.equal(call(dir, "status", task).body.dispatch_count, 1);
  assert.equal(call(dir, "check-dispatch", task).body.ok, false);
});
test("PKG-4 a stale preflight is refused with STALE and a refresh hint; the ledger stays READY and the limit is unchanged", async (t) => {
  const dir = await created(t);
  const r = call(dir, "deliver", [...task, ...v(1), "--observed-runtime-mode", "auto-accept-edits", "--preflight", preflightFile(dir, { as_of_utc: realIso(1810) }), "--router-authorization-file", routerFile(dir)]);
  assert.equal(r.exit, 3); assert.equal(r.body.code, "PREFLIGHT_INVALID"); assert.ok(r.body.reasons.includes("STALE")); assert.match(r.body.hint, /fresh --as-of/);
  const s = call(dir, "status", task).body; assert.equal(s.status, "READY"); assert.equal(s.dispatch_count, 0);
  const ok = call(dir, "deliver", [...task, ...v(1), "--observed-runtime-mode", "auto-accept-edits", "--preflight", preflightFile(dir, { as_of_utc: realIso(1790) }), "--router-authorization-file", routerFile(dir)]);
  assert.equal(ok.exit, 0, JSON.stringify(ok.body));
});
