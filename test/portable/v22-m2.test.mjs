// M2 tests, Lead-authored from the M2 instruction (spec-driven, written before the fixes).
// T01 strict time validation, T02 Provider consistency in the mandatory preflight (check set version 3), T03 reliable historical Provider tests.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  ALL_CHECK_CODES, CHECK_SET_VERSION, CHECK_SEVERITY, PROVIDER_PREFLIGHT_CODE, isStrictUtcTimestamp,
  buildPreflightRecord, verifyPreflightRecord, checkProviderInstance, checkProviderConsistency, FlowError,
} from "../../core/v22-flow.mjs";
import { isValidUtcTimestamp } from "../../core/v22-ledger.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const ledgerCli = path.join(project, "cli/commands/v22-ledger-cli.mjs");
const H = "a".repeat(64);

// ---------------------------------------------------------------- M2-T01
const AS_OF = "2027-03-01T00:00:00.000Z", AS_OF_MS = Date.parse(AS_OF);
const good = () => ({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] });
const ctx = (as_of_utc) => ({ task_id: "AWOS-X-1", attempt: 1, as_of_utc, ledger_version: 1, task_spec_sha256: H, payload_sha256: H });
const expected = (now) => ({ task_id: "AWOS-X-1", attempt: 1, ledger_version: 1, task_spec_sha256: H, payload_sha256: H, now });
// A record whose time field is set directly (the producer would refuse an illegal time, a hostile or hand-made record may carry one).
const recAt = (stamp) => ({ ...buildPreflightRecord(good(), ctx("2027-03-01T00:00:00Z")), as_of_utc: stamp });

test("T01 reproduction 1: nonexistent 2027-02-29 is rejected by the verifier (was accepted as 2027-03-01)", () => {
  const v = verifyPreflightRecord(recAt("2027-02-29T00:00:00.000Z"), expected(AS_OF));
  assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_TIMESTAMP"), JSON.stringify(v.reasons));
});
for (const bad of ["not-a-time", "", "2026-12-06", null, undefined, 20261206]) {
  test(`T01 reproduction 2: unparseable reference clock ${JSON.stringify(bad)} is rejected (was accepted: NaN comparisons)`, () => {
    const v = verifyPreflightRecord(recAt("2027-03-01T00:00:00Z"), expected(bad));
    assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_REFERENCE_CLOCK"), JSON.stringify(v.reasons));
    assert.ok(!v.reasons.includes("STALE") && !v.reasons.includes("FROM_THE_FUTURE"), "no age comparison against a bad clock");
  });
}
test("T01 a reference clock that is a calendar-impossible time is rejected", () => {
  const v = verifyPreflightRecord(recAt("2027-03-01T00:00:00Z"), expected("2027-02-29T00:00:00Z"));
  assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_REFERENCE_CLOCK"));
});
const accept = (label, stamp, now) => test(`T01 accept: ${label}`, () => { const v = verifyPreflightRecord(recAt(stamp), expected(now)); assert.equal(v.ok, true, JSON.stringify(v.reasons)); });
const reject = (label, stamp, now, reason) => test(`T01 reject: ${label}`, () => { const v = verifyPreflightRecord(recAt(stamp), expected(now)); assert.equal(v.ok, false); assert.ok(v.reasons.includes(reason), JSON.stringify(v.reasons)); });
accept("legal leap-year Feb 29 (2028)", "2028-02-29T10:00:00Z", "2028-02-29T10:05:00Z");
accept("legal century-leap Feb 29 (2000 rule via 2400)", "2400-02-29T10:00:00Z", "2400-02-29T10:05:00Z");
reject("non-leap-year Feb 29 (2027)", "2027-02-29T10:00:00Z", "2027-03-01T10:05:00Z", "BAD_TIMESTAMP");
reject("century non-leap Feb 29 (2100)", "2100-02-29T10:00:00Z", "2100-03-01T10:05:00Z", "BAD_TIMESTAMP");
reject("Feb 30", "2028-02-30T10:00:00Z", "2028-03-01T10:05:00Z", "BAD_TIMESTAMP");
reject("Apr 31", "2027-04-31T10:00:00Z", "2027-05-01T10:05:00Z", "BAD_TIMESTAMP");
reject("month 13", "2027-13-01T10:00:00Z", "2027-12-01T10:05:00Z", "BAD_TIMESTAMP");
reject("month 00", "2027-00-10T10:00:00Z", "2027-12-01T10:05:00Z", "BAD_TIMESTAMP");
reject("hour 24", "2027-03-01T24:00:00Z", "2027-03-02T00:05:00Z", "BAD_TIMESTAMP");
reject("minute 60", "2027-03-01T10:60:00Z", "2027-03-01T11:05:00Z", "BAD_TIMESTAMP");
reject("second 60", "2027-03-01T10:00:60Z", "2027-03-01T11:05:00Z", "BAD_TIMESTAMP");
reject("wrong format (no Z)", "2027-03-01T10:00:00", "2027-03-01T10:05:00Z", "BAD_TIMESTAMP");
accept("age 0 ms", "2027-03-01T10:00:00.000Z", "2027-03-01T10:00:00.000Z");
accept("age exactly 30 minutes", "2027-03-01T10:00:00.000Z", "2027-03-01T10:30:00.000Z");
reject("age 30 minutes + 1 ms", "2027-03-01T10:00:00.000Z", "2027-03-01T10:30:00.001Z", "STALE");
reject("future by 1 ms", "2027-03-01T10:00:00.001Z", "2027-03-01T10:00:00.000Z", "FROM_THE_FUTURE");

test("T01 the producer refuses a calendar-impossible time and a bad dossier-style time (same rule as the verifier)", () => {
  assert.throws(() => buildPreflightRecord(good(), ctx("2027-02-29T00:00:00Z")), FlowError);
  assert.throws(() => buildPreflightRecord(good(), ctx("2027-04-31T00:00:00Z")), FlowError);
  assert.doesNotThrow(() => buildPreflightRecord(good(), ctx("2028-02-29T00:00:00Z")));
});
test("T01 flow's pure time predicate agrees with the ledger's strict predicate on a wide matrix (drift guard)", () => {
  const stamps = [];
  for (const y of [1969, 1970, 1999, 2000, 2026, 2027, 2028, 2100, 2400, 9999, 10000]) for (let m = 0; m <= 13; m++) for (const d of [0, 1, 28, 29, 30, 31, 32]) for (const tm of ["00:00:00Z", "23:59:59.9Z", "24:00:00Z", "12:60:00Z", "12:00:60Z", "12:00:00.1234Z"])
    stamps.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T${tm}`);
  stamps.push("", "x", "2026-01-01t00:00:00Z", "2026-01-01T00:00:00z", "2026-01-01T00:00Z", "2026-01-01T00:00:00+00:00", null, undefined, 5, {}, []);
  for (const s of stamps) assert.equal(isStrictUtcTimestamp(s), isValidUtcTimestamp(s), String(s));
});

// Real deliver CLI path: producer -> verifier -> deliver. The ledger must not reach DELIVERING for an illegal-time record.
async function ledgerWith(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "awos-m2-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "input.json");
  await writeFile(input, JSON.stringify({ task_id: "AWOS-M2-001", attempt: 1, authorization_id: "AUTH-M2-001", authorization_valid_until_utc: "2030-01-01T00:00:00Z", target: { provider_instance: "codex", model: "gpt-6-sol", reasoning_effort: "high" }, runtime_mode: "auto-accept-edits", allowed_paths: ["src/a.mjs"], retry_limit: 0, soft_timeout_minutes: 30, acceptance: ["works"], stop_conditions: ["stop"], payload: "body", created_utc: "2026-12-05T22:00:00Z" }));
  assert.equal(cli(dir, "create", ["--input", input]).exit, 0);
  return dir;
}
function cli(dir, command, args = []) {
  const p = spawnSync(process.execPath, [ledgerCli, command, "--base", dir, ...args], { encoding: "utf8" });
  assert.equal(p.stderr, ""); return { exit: p.status, body: JSON.parse(p.stdout) };
}
// PKG-5 Phase C (D1/D2): deliver uses the system clock and re-judges the router and child authorization files, so the helper writes both and binds their hashes;
// as_of is relative to the real clock. The CLI no longer accepts --now on deliver (the "now" argument of the helper is kept only so call sites keep their shape).
const realIso = (secondsAgo = 60) => new Date(Date.now() - secondsAgo * 1000).toISOString();
const shaHex = (buf) => createHash("sha256").update(buf).digest("hex");
async function preflightFile(dir, { stamp = realIso(60), patch = {} } = {}) {
  const rec = JSON.parse(await readFile(path.join(dir, "AWOS-M2-001", "task.json"), "utf8"));
  const child = path.join(dir, "AWOS-M2-001", "authorization.json"), router = path.join(dir, "router-authorization.json");
  await writeFile(child, "{\"authorization_id\":\"AUTH-M2-001\"}\n"); await writeFile(router, `${JSON.stringify({ providers: ["codex"], valid_until_utc: "2030-12-31T00:00:00Z" })}\n`);
  const bound = { router_authorization_sha256: shaHex(await readFile(router)), child_authorization_sha256: shaHex(await readFile(child)), effective_valid_until_utc: rec.authorization_valid_until_utc };
  const record = { ...buildPreflightRecord(good(), { task_id: "AWOS-M2-001", attempt: 1, as_of_utc: realIso(60), ledger_version: 1, task_spec_sha256: rec.task_spec_sha256, payload_sha256: rec.payload_sha256, ...bound }), as_of_utc: stamp, ...patch };
  const file = path.join(dir, "preflight.json"); await writeFile(file, JSON.stringify(record)); return file;
}
const deliver = (dir, file) => cli(dir, "deliver", ["--task", "AWOS-M2-001", "--expected-version", "1", "--observed-runtime-mode", "auto-accept-edits", "--preflight", file, "--router-authorization-file", path.join(dir, "router-authorization.json")]);
const status = (dir) => cli(dir, "status", ["--task", "AWOS-M2-001"]).body.status;

test("T01 deliver CLI: a legal record advances the ledger to DELIVERING (control)", async (t) => {
  const dir = await ledgerWith(t); const r = deliver(dir, await preflightFile(dir));
  assert.equal(r.exit, 0, JSON.stringify(r.body)); assert.equal(status(dir), "DELIVERING");
});
for (const [label, stamp, now] of [["Feb 29 in a non-leap year", "2027-02-29T00:00:00.000Z", "2027-03-01T00:00:00.000Z"], ["Apr 31", "2027-04-31T00:00:00Z", "2027-05-01T00:00:00Z"], ["month 13", "2026-13-05T21:59:00Z", "2026-12-05T22:00:00Z"]]) {
  test(`T01 deliver CLI: an illegal-time record (${label}) is refused and the ledger stays READY`, async (t) => {
    const dir = await ledgerWith(t); const r = deliver(dir, await preflightFile(dir, { stamp }));
    assert.equal(r.exit, 3, JSON.stringify(r.body)); assert.equal(r.body.code, "PREFLIGHT_INVALID"); assert.ok(r.body.reasons.includes("BAD_TIMESTAMP"), JSON.stringify(r.body.reasons));
    assert.equal(status(dir), "READY");
  });
}
test("T01 deliver CLI: an unparseable or impossible --now is refused before any state change", async (t) => {
  const dir = await ledgerWith(t); const file = await preflightFile(dir);
  // PKG-5 Phase C (D2): deliver accepts no --now at all (valid, unparseable or impossible); it is a usage error and nothing changes.
  for (const now of ["not-a-time", "2027-02-29T00:00:00Z", "2026-12-05T22:00:00Z"]) { const r = cli(dir, "deliver", ["--task", "AWOS-M2-001", "--expected-version", "1", "--observed-runtime-mode", "auto-accept-edits", "--now", now, "--preflight", file, "--router-authorization-file", path.join(dir, "router-authorization.json")]); assert.equal(r.exit, 2, now); assert.equal(status(dir), "READY"); }
});

// ---------------------------------------------------------------- M2-T02
test("T02 check set version is 3 with 31 checks; the new check is BLOCK and the original 30 are kept in order", () => {
  assert.equal(CHECK_SET_VERSION, 3);
  assert.equal(ALL_CHECK_CODES.length, 31);
  assert.equal(PROVIDER_PREFLIGHT_CODE, "PROVIDER_INSTANCE_MISMATCH");
  assert.ok(ALL_CHECK_CODES.includes(PROVIDER_PREFLIGHT_CODE));
  assert.equal(CHECK_SEVERITY[PROVIDER_PREFLIGHT_CODE], "BLOCK");
  assert.equal(ALL_CHECK_CODES.length, new Set(ALL_CHECK_CODES).size);
  assert.deepEqual(ALL_CHECK_CODES.filter((c) => CHECK_SEVERITY[c] === "WARN"), ["BASIS_USES_WORKER_HELPERS"]);
  assert.equal(ALL_CHECK_CODES.at(-1), PROVIDER_PREFLIGHT_CODE);
});
const pi = (o = {}) => checkProviderInstance({ task_provider_instance: "p-one", router_provider: "p-one", authorized_providers: ["p-one", "p-two"], ...o });
test("T02 checkProviderInstance: consistent input passes the single mandatory check", () => {
  const r = pi(); assert.equal(r.ok, true); assert.deepEqual(r.findings, []); assert.deepEqual(r.passed, [PROVIDER_PREFLIGHT_CODE]);
});
for (const [label, o, sub] of [["router differs from task", { router_provider: "p-two" }, "PROVIDER_ROUTER_MISMATCH"], ["task not in authorization list", { task_provider_instance: "p-x", router_provider: "p-x" }, "PROVIDER_NOT_AUTHORIZED"], ["empty id", { task_provider_instance: "" }, "PROVIDER_ID_INVALID"], ["surrounding whitespace", { router_provider: " p-one" }, "PROVIDER_ID_INVALID"], ["case differs", { router_provider: "P-one" }, "PROVIDER_ROUTER_MISMATCH"]]) {
  test(`T02 checkProviderInstance: ${label} is BLOCK with the sub-reason ${sub}`, () => {
    const r = pi(o); assert.equal(r.ok, false); assert.deepEqual(r.passed, []);
    assert.equal(r.findings.length, 1); assert.equal(r.findings[0].code, PROVIDER_PREFLIGHT_CODE); assert.equal(r.findings[0].severity, "BLOCK"); assert.ok(r.findings[0].detail.includes(sub), r.findings[0].detail);
  });
}
test("T02 checkProviderInstance: malformed input throws, never passes", () => {
  assert.throws(() => checkProviderInstance({}), FlowError);
  assert.throws(() => checkProviderInstance({ task_provider_instance: "a", router_provider: "a", authorized_providers: "a" }), FlowError);
  assert.throws(() => checkProviderInstance({ task_provider_instance: "a", router_provider: "a", authorized_providers: ["a"], extra: 1 }), FlowError);
});
test("T02 the standalone comparator keeps its contract (accepted M1 conclusion)", () => {
  assert.deepEqual(checkProviderConsistency({ task_provider_instance: "p", router_provider: "p", authorized_providers: ["p"] }), { ok: true, findings: [] });
});
const recWith = (result, over = {}) => ({ ...buildPreflightRecord(result, ctx("2027-03-01T00:00:00Z")), ...over });
const verify = (r) => verifyPreflightRecord(r, expected("2027-03-01T00:00:10Z"));
test("T02 a complete 31-check record verifies", () => { const v = verify(recWith(good())); assert.equal(v.ok, true, JSON.stringify(v.reasons)); });
test("T02 a record lacking the Provider check is rejected (CHECKS_NOT_ALL_RUN)", () => {
  const v = verify(recWith({ ok: true, findings: [], passed: ALL_CHECK_CODES.filter((c) => c !== PROVIDER_PREFLIGHT_CODE) })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("CHECKS_NOT_ALL_RUN"));
});
test("T02 a record that failed the Provider check is rejected", () => {
  const v = verify(recWith({ ok: false, findings: [{ code: PROVIDER_PREFLIGHT_CODE, severity: "BLOCK", detail: "x" }], passed: ALL_CHECK_CODES.filter((c) => c !== PROVIDER_PREFLIGHT_CODE) })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("BLOCKING_FINDING"));
});
test("T02 the Provider finding must carry BLOCK severity (WARN is a FINDING_INVALID)", () => {
  const v = verify(recWith({ ok: true, findings: [{ code: PROVIDER_PREFLIGHT_CODE, severity: "WARN", detail: "x" }], passed: ALL_CHECK_CODES.filter((c) => c !== PROVIDER_PREFLIGHT_CODE) })); assert.equal(v.ok, false); assert.ok(v.reasons.includes("FINDING_INVALID"));
});
test("T02 an old version-2 record (30 checks, no Provider check) is rejected by the verifier", () => {
  const old = recWith({ ok: true, findings: [], passed: ALL_CHECK_CODES.filter((c) => c !== PROVIDER_PREFLIGHT_CODE) }, { check_set_version: 2 });
  const v = verify(old); assert.equal(v.ok, false); assert.ok(v.reasons.includes("CHECK_SET_VERSION_MISMATCH")); assert.ok(v.reasons.includes("CHECKS_NOT_ALL_RUN"));
});
test("T02 a version-2 label on an otherwise complete record, and version 3 on a 30-check record, are both rejected", () => {
  assert.ok(verify(recWith(good(), { check_set_version: 2 })).reasons.includes("CHECK_SET_VERSION_MISMATCH"));
  assert.equal(verify(recWith({ ok: true, findings: [], passed: ALL_CHECK_CODES.slice(0, 30) })).ok, false);
});
test("T02 deliver CLI: an old version-2 record cannot deliver; the ledger stays READY", async (t) => {
  const dir = await ledgerWith(t);
  const file = await preflightFile(dir, { patch: { check_set_version: 2, result: { ok: true, findings: [], passed: ALL_CHECK_CODES.filter((c) => c !== PROVIDER_PREFLIGHT_CODE) } } });
  const r = deliver(dir, file); assert.equal(r.exit, 3); assert.equal(r.body.code, "PREFLIGHT_INVALID"); assert.ok(r.body.reasons.includes("CHECK_SET_VERSION_MISMATCH")); assert.equal(status(dir), "READY");
});
test("T02 deliver CLI: a record without / failing the Provider check cannot deliver", async (t) => {
  const dir = await ledgerWith(t);
  const missing = await preflightFile(dir, { patch: { result: { ok: true, findings: [], passed: ALL_CHECK_CODES.filter((c) => c !== PROVIDER_PREFLIGHT_CODE) } } });
  let r = deliver(dir, missing); assert.equal(r.exit, 3); assert.ok(r.body.reasons.includes("CHECKS_NOT_ALL_RUN")); assert.equal(status(dir), "READY");
  const failed = await preflightFile(dir, { patch: { result: { ok: false, findings: [{ code: PROVIDER_PREFLIGHT_CODE, severity: "BLOCK", detail: "x" }], passed: ALL_CHECK_CODES.filter((c) => c !== PROVIDER_PREFLIGHT_CODE) } } });
  r = deliver(dir, failed); assert.equal(r.exit, 3); assert.ok(r.body.reasons.includes("BLOCKING_FINDING")); assert.equal(status(dir), "READY");
});

// ---------------------------------------------------------------- M2-T03 (historical Provider records; strict: a missing or unparseable fixture FAILS)
const fixturePath = path.join(project, "test/portable/fixtures/provider-history.json");
const loadFixture = async () => JSON.parse(await readFile(fixturePath, "utf8")); // no catch: a missing or unparseable fixture fails the test
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const byCase = async (name) => { const f = await loadFixture(); const hit = f.cases.filter((c) => c.case === name); assert.equal(hit.length, 1, `fixture case ${name} must exist exactly once`); return hit[0]; };
const run = (c) => checkProviderConsistency({ task_provider_instance: c.task_provider_instance, router_provider: c.router_provider, authorized_providers: c.authorized_providers });
test("T03 the fixture file exists, parses, and holds exactly the four historical cases", async () => {
  const f = await loadFixture(); assert.deepEqual(f.cases.map((c) => c.case), ["RV4", "RV5", "DS-T1", "DS-T2"]);
});
for (const name of ["RV4", "RV5"]) {
  test(`T03 ${name}: archived task, router decision and matching authorization are Provider-consistent (explicit result)`, async () => {
    const c = await byCase(name); assert.equal(c.expect, "CONSISTENT");
    assert.ok(c.task_provider_instance.length > 0 && c.router_provider.length > 0 && c.authorized_providers.length > 0);
    const r = run(c); assert.equal(r.ok, true); assert.deepEqual(r.findings, []);
    assert.equal(checkProviderInstance({ task_provider_instance: c.task_provider_instance, router_provider: c.router_provider, authorized_providers: c.authorized_providers }).ok, true);
  });
}
for (const name of ["DS-T1", "DS-T2"]) {
  test(`T03 ${name}: HISTORICAL_PROVIDER_RECORD_MISMATCH is reproduced from the fixed fields (record consistency only)`, async () => {
    const c = await byCase(name); assert.equal(c.expect, "HISTORICAL_PROVIDER_RECORD_MISMATCH");
    const r = run(c); assert.equal(r.ok, false); assert.deepEqual(r.findings.map((f) => f.code), ["PROVIDER_ROUTER_MISMATCH"]); assert.equal(r.findings[0].severity, "BLOCK");
    const p = checkProviderInstance({ task_provider_instance: c.task_provider_instance, router_provider: c.router_provider, authorized_providers: c.authorized_providers });
    assert.equal(p.ok, false); assert.equal(p.findings[0].code, PROVIDER_PREFLIGHT_CODE);
  });
}
test("T03 a fixture test cannot pass without assertions: a missing or corrupt fixture is a failure", async () => {
  await assert.rejects(readFile(path.join(project, "test/portable/fixtures/does-not-exist.json"), "utf8"), { code: "ENOENT" });
  assert.throws(() => JSON.parse("{not json"), SyntaxError);
});
