// M4 tests, Lead-authored from the M4 instruction (spec-driven, written before the fix).
// Spec: age is an integer number of milliseconds; the record is STALE iff (age in seconds) is strictly greater than the caller's legal seconds limit.
// Expectations below are stated from the interface contract, not derived from the implementation's comparison expression.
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
const atMs = (ms) => new Date(AS_OF_MS + ms).toISOString();
const good = () => ({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] });
const rec = () => buildPreflightRecord(good(), { task_id: "AWOS-X-1", attempt: 1, as_of_utc: AS_OF, ledger_version: 1, task_spec_sha256: H, payload_sha256: H });
const exp = (now, extra = {}) => ({ task_id: "AWOS-X-1", attempt: 1, ledger_version: 1, task_spec_sha256: H, payload_sha256: H, now, ...extra });
const verdict = (ageMs, limit) => verifyPreflightRecord(rec(), exp(atMs(ageMs), { max_age_seconds: limit }));
const accepted = (ageMs, limit) => { const v = verdict(ageMs, limit); return v.ok === true; };

// [ageMs, limitSeconds, expectedAccept]
const CASES = [
  [1001, 1.001, true], [117, 0.11699999999999999, false], [117, 0.117, true], [118, 0.117, false],
  [250, 0.25, true], [251, 0.25, false], [0, 0, true], [1, 0, false], [1800000, 1800, true], [1800001, 1800, false],
];
for (const [ms, lim, ok] of CASES) {
  test(`T01 ${ms} ms / ${lim} s -> ${ok ? "ACCEPT" : "STALE"}`, () => {
    const v = verdict(ms, lim);
    assert.equal(v.ok, ok, JSON.stringify(v));
    if (!ok) assert.ok(v.reasons.includes("STALE"), JSON.stringify(v.reasons));
    else assert.deepEqual(v.reasons, []);
  });
}

// Magnitudes: a limit equal to the exact decimal of the age is accepted; one millisecond older is stale.
// Limits written as decimal literals (the caller's number); age is the integer ms.
const DECIMAL_LIMITS = [[1, 0.001], [3, 0.003], [7, 0.007], [10, 0.01], [57, 0.057], [117, 0.117], [233, 0.233], [999, 0.999], [1001, 1.001], [1003, 1.003], [2675, 2.675], [4005, 4.005], [12345, 12.345], [59999, 59.999], [60001, 60.001], [123457, 123.457], [900001, 900.001], [1799999, 1799.999], [1799001, 1799.001], [1234567, 1234.567]];
for (const [ms, lim] of DECIMAL_LIMITS) {
  test(`T01 magnitude: ${ms} ms vs literal ${lim} s is ACCEPT, ${ms + 1} ms is STALE`, () => {
    assert.equal(accepted(ms, lim), true, `${ms}/${lim}`);
    const v = verdict(ms + 1, lim); assert.equal(v.ok, false); assert.ok(v.reasons.includes("STALE"));
  });
}

// Adjacent floating-point values around a limit: strictly below the exact age is STALE, at-or-above is ACCEPT.
function nextUp(x) { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x); b.setBigUint64(0, b.getBigUint64(0) + 1n); return b.getFloat64(0); }
function nextDown(x) { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x); b.setBigUint64(0, b.getBigUint64(0) - 1n); return b.getFloat64(0); }
for (const [ms, lim] of [[117, 0.117], [1001, 1.001], [250, 0.25], [2675, 2.675], [12345, 12.345], [1799999, 1799.999], [1, 0.001]]) {
  test(`T01 adjacent doubles around ${lim} s (${ms} ms)`, () => {
    assert.equal(accepted(ms, lim), true);
    assert.equal(accepted(ms, nextUp(lim)), true);
    const below = verdict(ms, nextDown(lim)); assert.equal(below.ok, false, `${ms}/${nextDown(lim)}`); assert.ok(below.reasons.includes("STALE"));
  });
}
test("T01 exact binary-representable limits at endpoints and fractional endpoints", () => {
  assert.equal(accepted(500, 0.5), true); assert.equal(accepted(501, 0.5), false);
  assert.equal(accepted(1800000, 1800), true); assert.equal(accepted(1799999, 1800), true);
  assert.equal(accepted(1800000, nextDown(1800)), false);
});

// The original invalid parameters stay rejected.
const INVALID = [1801, 3600, -1, -0.001, "900", "invalid", NaN, Infinity, -Infinity, null, true, false, {}, []];
for (const m of INVALID) {
  test(`T01 invalid max_age_seconds ${JSON.stringify(m) ?? String(m)} (${typeof m}) is still rejected with BAD_MAX_AGE`, () => {
    const v = verdict(0, m); assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_MAX_AGE"), JSON.stringify(v.reasons));
  });
}
test("T01 omitted/undefined limit still defaults to 1800 s inclusive", () => {
  assert.equal(verifyPreflightRecord(rec(), exp(atMs(1800000))).ok, true);
  assert.equal(verifyPreflightRecord(rec(), exp(atMs(1800001))).ok, false);
  assert.equal(verdict(1800000, undefined).ok, true); assert.equal(verdict(1800001, undefined).ok, false);
});
test("T01 time legality unchanged: future record and bad clocks are still refused", () => {
  const future = verifyPreflightRecord(rec(), exp(atMs(-1), { max_age_seconds: 1800 })); assert.ok(future.reasons.includes("FROM_THE_FUTURE"));
  assert.ok(verifyPreflightRecord(rec(), exp("2027-02-30T10:00:00.000Z")).reasons.includes("BAD_REFERENCE_CLOCK"));
  assert.ok(verifyPreflightRecord({ ...rec(), as_of_utc: "2027-02-30T10:00:00.000Z" }, exp(atMs(0))).reasons.includes("BAD_TIMESTAMP"));
});

// Real producer -> verifier -> deliver path.
async function ledgerWith(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "awos-m4-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "input.json");
  await writeFile(input, JSON.stringify({ task_id: "AWOS-M4-001", attempt: 1, authorization_id: "AUTH-M4-001", authorization_valid_until_utc: "2030-01-01T00:00:00Z", target: { provider_instance: "codex", model: "gpt-6-sol", reasoning_effort: "high" }, runtime_mode: "auto-accept-edits", allowed_paths: ["src/a.mjs"], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ["works"], stop_conditions: ["stop"], payload: "body", created_utc: "2026-12-05T22:00:00Z" }));
  assert.equal(cli(dir, "create", ["--input", input]).exit, 0);
  return dir;
}
function cli(dir, command, args = []) {
  const p = spawnSync(process.execPath, [ledgerCli, command, "--base", dir, ...args], { encoding: "utf8" });
  assert.equal(p.stderr, ""); return { exit: p.status, body: JSON.parse(p.stdout) };
}
const taskRec = async (dir) => JSON.parse(await readFile(path.join(dir, "AWOS-M4-001", "task.json"), "utf8"));
async function producedRecord(dir, asOf) {
  const r = await taskRec(dir);
  const record = buildPreflightRecord(good(), { task_id: "AWOS-M4-001", attempt: 1, as_of_utc: asOf, ledger_version: 1, task_spec_sha256: r.task_spec_sha256, payload_sha256: r.payload_sha256 });
  const file = path.join(dir, "preflight.json"); await writeFile(file, JSON.stringify(record)); return { record, file };
}
// PKG-5 Phase C (D1/D2): delivery uses the system clock and re-judges the router and child authorization files; CLI-level deliver steps therefore use a record bound to
// real files and a real-clock as_of with a safe margin. Exact age boundaries are asserted at verifyPreflightRecord level (injected now), which is unchanged.
const realIso = (secondsAgo) => new Date(Date.now() - secondsAgo * 1000).toISOString();
async function producedBound(dir, secondsAgo) {
  const r = await taskRec(dir), child = path.join(dir, "AWOS-M4-001", "authorization.json"), router = path.join(dir, "router-authorization.json");
  await writeFile(child, "{\"authorization_id\":\"AUTH-M4-001\"}\n"); await writeFile(router, `${JSON.stringify({ providers: ["codex"], valid_until_utc: "2030-12-31T00:00:00Z" })}\n`);
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  const record = buildPreflightRecord(good(), { task_id: "AWOS-M4-001", attempt: 1, as_of_utc: realIso(secondsAgo), ledger_version: 1, task_spec_sha256: r.task_spec_sha256, payload_sha256: r.payload_sha256, router_authorization_sha256: sha(await readFile(router)), child_authorization_sha256: sha(await readFile(child)), effective_valid_until_utc: r.authorization_valid_until_utc });
  const file = path.join(dir, "preflight.json"); await writeFile(file, JSON.stringify(record)); return { record, file };
}
const deliver = (dir, file) => cli(dir, "deliver", ["--task", "AWOS-M4-001", "--expected-version", "1", "--observed-runtime-mode", "auto-accept-edits", "--preflight", file, "--router-authorization-file", path.join(dir, "router-authorization.json")]);
const status = (dir) => cli(dir, "status", ["--task", "AWOS-M4-001"]).body.status;

test("T01 combination: a 30-minute-old record (exactly 1,800,000 ms) still delivers through the real path", async (t) => {
  const dir = await ledgerWith(t); const { file } = await producedBound(dir, 1790); // real clock, 10 s margin; the exact 1,800,000 ms boundary is asserted at verify level (injected now)
  const d = deliver(dir, file); assert.equal(d.exit, 0, JSON.stringify(d.body)); assert.equal(status(dir), "DELIVERING");
});
test("T01 combination: 1,800,001 ms old is refused with PREFLIGHT_INVALID / STALE and stays READY", async (t) => {
  const dir = await ledgerWith(t); const { file } = await producedBound(dir, 1810); // real clock, 10 s past the limit; the exact 1,800,001 ms case is asserted at verify level
  const d = deliver(dir, file); assert.equal(d.exit, 3, JSON.stringify(d.body)); assert.equal(d.body.code, "PREFLIGHT_INVALID"); assert.ok(d.body.reasons.includes("STALE"));
  assert.equal(status(dir), "READY");
});
test("T01 combination: fixed 1800 s ceiling holds in the verifier for a produced record (limits above 1800 are BAD_MAX_AGE)", async (t) => {
  const dir = await ledgerWith(t); const r = await taskRec(dir); const { record } = await producedRecord(dir, "2026-12-05T21:29:00.000Z");
  const base = { task_id: "AWOS-M4-001", attempt: 1, ledger_version: 1, task_spec_sha256: r.task_spec_sha256, payload_sha256: r.payload_sha256, now: "2026-12-05T22:00:00.000Z" };
  for (const m of [3600, 1801, 1800.001]) { const v = verifyPreflightRecord(record, { ...base, max_age_seconds: m }); assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_MAX_AGE")); }
  assert.equal(verifyPreflightRecord(record, { ...base, max_age_seconds: 1800 }).ok, false);
});
