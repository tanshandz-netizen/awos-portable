// M3 tests, Lead-authored from the M3 instruction (spec-driven, written before the fix).
// T01 verifyPreflightRecord must validate max_age_seconds itself: default 1800, only a finite number 0..1800 (stricter allowed, longer never).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { ALL_CHECK_CODES, buildPreflightRecord, verifyPreflightRecord } from "../../core/v22-flow.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const ledgerCli = path.join(project, "cli/commands/v22-ledger-cli.mjs");
const H = "a".repeat(64);
const AS_OF = "2027-03-01T10:00:00.000Z", AS_OF_MS = Date.parse(AS_OF);
const at = (sec) => new Date(AS_OF_MS + sec * 1000).toISOString();
const good = () => ({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] });
const rec = () => buildPreflightRecord(good(), { task_id: "AWOS-X-1", attempt: 1, as_of_utc: AS_OF, ledger_version: 1, task_spec_sha256: H, payload_sha256: H });
const exp = (now, extra = {}) => ({ task_id: "AWOS-X-1", attempt: 1, ledger_version: 1, task_spec_sha256: H, payload_sha256: H, now, ...extra });
const MIN31 = 31 * 60;

test("T01 reproduction (M2-REVIEW P2): a 31-minute-old record is NOT accepted with max_age_seconds=3600", () => {
  const v = verifyPreflightRecord(rec(), exp(at(MIN31), { max_age_seconds: 3600 })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_MAX_AGE"), JSON.stringify(v.reasons));
});
test("T01 reproduction (M2-REVIEW P2): a 31-minute-old record is NOT accepted with max_age_seconds='invalid' (NaN comparison)", () => {
  const v = verifyPreflightRecord(rec(), exp(at(MIN31), { max_age_seconds: "invalid" })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_MAX_AGE"), JSON.stringify(v.reasons));
});
test("T01 default 1800: 30 minutes accepted, 31 minutes rejected", () => {
  assert.equal(verifyPreflightRecord(rec(), exp(at(1800))).ok, true);
  const v = verifyPreflightRecord(rec(), exp(at(MIN31))); assert.equal(v.ok, false); assert.ok(v.reasons.includes("STALE"));
});
test("T01 an omitted or undefined max_age_seconds uses the 1800 default", () => {
  assert.equal(verifyPreflightRecord(rec(), exp(at(1800), { max_age_seconds: undefined })).ok, true);
  assert.equal(verifyPreflightRecord(rec(), exp(at(1801), { max_age_seconds: undefined })).ok, false);
});
const invalid = [["1801", 1801], ["3600", 3600], ["negative", -1], ["negative zero-ish -0.5", -0.5], ["'invalid'", "invalid"], ["'1800' string", "1800"], ["NaN", NaN], ["Infinity", Infinity], ["-Infinity", -Infinity], ["null", null], ["true", true], ["false", false], ["object", {}], ["array", [1800]], ["Number.MAX_VALUE", Number.MAX_VALUE]];
for (const [label, value] of invalid) {
  test(`T01 invalid max_age_seconds ${label} is rejected outright (BAD_MAX_AGE), even for a fresh record`, () => {
    const v = verifyPreflightRecord(rec(), exp(at(0), { max_age_seconds: value })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_MAX_AGE"), JSON.stringify(v.reasons));
  });
  test(`T01 invalid max_age_seconds ${label} never lets a 31-minute-old record pass`, () => {
    assert.equal(verifyPreflightRecord(rec(), exp(at(MIN31), { max_age_seconds: value })).ok, false);
  });
}
test("T01 max_age_seconds=1800 explicit is accepted and behaves like the default", () => {
  assert.equal(verifyPreflightRecord(rec(), exp(at(1800), { max_age_seconds: 1800 })).ok, true);
  assert.equal(verifyPreflightRecord(rec(), exp(at(1801), { max_age_seconds: 1800 })).ok, false);
});
test("T01 stricter 900: age 900 accepted, 900.001 and 901 rejected as STALE", () => {
  assert.equal(verifyPreflightRecord(rec(), exp(at(900), { max_age_seconds: 900 })).ok, true);
  for (const s of [900.001, 901]) { const v = verifyPreflightRecord(rec(), exp(at(s), { max_age_seconds: 900 })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("STALE"), String(s)); }
});
test("T01 stricter 0: only an age-0 record is accepted", () => {
  assert.equal(verifyPreflightRecord(rec(), exp(at(0), { max_age_seconds: 0 })).ok, true);
  const v = verifyPreflightRecord(rec(), exp(at(0.001), { max_age_seconds: 0 })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("STALE"));
});
test("T01 a valid max_age_seconds does not hide other defects, and an invalid one does not hide them either", () => {
  const bad = { ...rec(), task_id: "OTHER" };
  assert.ok(verifyPreflightRecord(bad, exp(at(0), { max_age_seconds: 900 })).reasons.includes("TASK_ID_MISMATCH"));
  assert.ok(verifyPreflightRecord(bad, exp(at(0), { max_age_seconds: "x" })).reasons.includes("TASK_ID_MISMATCH"));
});

// Real producer -> verifier -> deliver path.
async function ledgerWith(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "awos-m3-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "input.json");
  await writeFile(input, JSON.stringify({ task_id: "AWOS-M3-001", attempt: 1, authorization_id: "AUTH-M3-001", authorization_valid_until_utc: "2030-01-01T00:00:00Z", target: { provider_instance: "codex", model: "gpt-6-sol", reasoning_effort: "high" }, runtime_mode: "auto-accept-edits", allowed_paths: ["src/a.mjs"], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ["works"], stop_conditions: ["stop"], payload: "body", created_utc: "2026-12-05T22:00:00Z" }));
  assert.equal(cli(dir, "create", ["--input", input]).exit, 0);
  return dir;
}
function cli(dir, command, args = []) {
  const p = spawnSync(process.execPath, [ledgerCli, command, "--base", dir, ...args], { encoding: "utf8" });
  assert.equal(p.stderr, ""); return { exit: p.status, body: JSON.parse(p.stdout) };
}
const taskRec = async (dir) => JSON.parse(await readFile(path.join(dir, "AWOS-M3-001", "task.json"), "utf8"));
async function producedRecord(dir, asOf) {
  const r = await taskRec(dir);
  const record = buildPreflightRecord(good(), { task_id: "AWOS-M3-001", attempt: 1, as_of_utc: asOf, ledger_version: 1, task_spec_sha256: r.task_spec_sha256, payload_sha256: r.payload_sha256 });
  const file = path.join(dir, "preflight.json"); await writeFile(file, JSON.stringify(record)); return { record, file };
}
// PKG-5 Phase C (D1/D2): delivery uses the system clock and re-judges the router and child authorization files; CLI-level deliver steps therefore use a record bound to
// real files and a real-clock as_of with a safe margin. Exact age boundaries are asserted at verifyPreflightRecord level (injected now), which is unchanged.
const realIso = (secondsAgo) => new Date(Date.now() - secondsAgo * 1000).toISOString();
async function producedBound(dir, secondsAgo) {
  const r = await taskRec(dir), child = path.join(dir, "AWOS-M3-001", "authorization.json"), router = path.join(dir, "router-authorization.json");
  await writeFile(child, "{\"authorization_id\":\"AUTH-M3-001\"}\n"); await writeFile(router, `${JSON.stringify({ providers: ["codex"], valid_until_utc: "2030-12-31T00:00:00Z" })}\n`);
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  const record = buildPreflightRecord(good(), { task_id: "AWOS-M3-001", attempt: 1, as_of_utc: realIso(secondsAgo), ledger_version: 1, task_spec_sha256: r.task_spec_sha256, payload_sha256: r.payload_sha256, router_authorization_sha256: sha(await readFile(router)), child_authorization_sha256: sha(await readFile(child)), effective_valid_until_utc: r.authorization_valid_until_utc });
  const file = path.join(dir, "preflight.json"); await writeFile(file, JSON.stringify(record)); return { record, file };
}
const deliver = (dir, file) => cli(dir, "deliver", ["--task", "AWOS-M3-001", "--expected-version", "1", "--observed-runtime-mode", "auto-accept-edits", "--preflight", file, "--router-authorization-file", path.join(dir, "router-authorization.json")]);
const status = (dir) => cli(dir, "status", ["--task", "AWOS-M3-001"]).body.status;

test("T01 combination: producer -> verifier -> deliver. A 31-minute-old record never reaches DELIVERING, whatever max_age_seconds a caller tries", async (t) => {
  const dir = await ledgerWith(t); const r = await taskRec(dir);
  const { record, file } = await producedRecord(dir, "2026-12-05T21:29:00Z"); // 31 min before now below
  const now = "2026-12-05T22:00:00Z";
  const base = { task_id: "AWOS-M3-001", attempt: 1, ledger_version: 1, task_spec_sha256: r.task_spec_sha256, payload_sha256: r.payload_sha256, now };
  for (const m of [3600, 1801, "invalid", "3600", NaN, Infinity, null, true, {}, -1]) assert.equal(verifyPreflightRecord(record, { ...base, max_age_seconds: m }).ok, false, String(m));
  const live = await producedBound(dir, 1860); // 31 minutes old on the real clock
  const d = deliver(dir, live.file); assert.equal(d.exit, 3, JSON.stringify(d.body)); assert.equal(d.body.code, "PREFLIGHT_INVALID"); assert.ok(d.body.reasons.includes("STALE"));
  assert.equal(status(dir), "READY");
});
test("T01 combination: ordinary deliver path is unchanged (30-minute-old record reaches DELIVERING with the ledger clock and default limit)", async (t) => {
  const dir = await ledgerWith(t);
  const { file } = await producedBound(dir, 1790); // just inside 30 minutes on the real clock
  const d = deliver(dir, file); assert.equal(d.exit, 0, JSON.stringify(d.body)); assert.equal(status(dir), "DELIVERING");
});
test("T01 the ledger CLI deliver does not pass a caller-supplied max age: an unknown option is refused", async (t) => {
  const dir = await ledgerWith(t); const { file } = await producedBound(dir, 1860);
  const p = spawnSync(process.execPath, [ledgerCli, "deliver", "--base", dir, "--task", "AWOS-M3-001", "--expected-version", "1", "--observed-runtime-mode", "auto-accept-edits", "--router-authorization-file", path.join(dir, "router-authorization.json"), "--preflight", file, "--max-age-seconds", "3600"], { encoding: "utf8" });
  assert.notEqual(p.status, 0); assert.equal(status(dir), "READY");
});
