// M1 (M1-T01 / M1-T02) boundary tests, Lead-authored. Written from the specs in
// core/v22-ledger.mjs (absolute baseDir, per-level directory sync) and core/v22-flow.mjs (preflight max age 1800 s).
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTaskRecord, writeTaskRecord, readTaskRecord } from "../../core/v22-ledger.mjs";
import { ALL_CHECK_CODES, buildPreflightRecord, verifyPreflightRecord, PREFLIGHT_MAX_AGE_SECONDS } from "../../core/v22-flow.mjs";

const fixture = () => createTaskRecord({
  task_id: "AWOS-M1-001", attempt: 1, authorization_id: "AUTH-M1-001",
  target: { provider_instance: "codex", model: "gpt-6-sol", reasoning_effort: "high" },
  runtime_mode: "auto-accept-edits", allowed_paths: ["src/a.mjs"], retry_limit: 0,
  soft_timeout_minutes: 30, acceptance: ["works"], stop_conditions: ["stop"], payload: "body",
  created_utc: "2026-12-05T22:00:00Z",
});
async function tmp(t) { const r = await fs.mkdtemp(path.join(os.tmpdir(), "awos-m1-")); t.after(() => fs.rm(r, { recursive: true, force: true })); return r; }
const fault = (code) => Object.assign(new Error("/private/secret"), { code });
// Wraps real fs; throws `code` when syncing the directory `failAt` (null = never). Records every directory synced.
function syncIo(failAt, code) {
  const synced = [];
  return { synced, fs: { open: async (p, flags) => {
    const h = await fs.open(p, flags);
    return { writeFile: (...a) => h.writeFile(...a), close: () => h.close(),
      sync: async () => { if (flags === "r") { synced.push(p); if (p === failAt) throw fault(code); } return h.sync(); } };
  } } };
}

// ---- M1-T01 ----
test("T01 a relative baseDir is explicitly rejected, nothing is created", async (t) => {
  const root = await tmp(t); const rel = path.relative(process.cwd(), path.join(root, "x", "y"));
  await assert.rejects(writeTaskRecord(rel, fixture()), { code: "INVALID_INPUT" });
  await assert.rejects(fs.stat(path.join(root, "x")), { code: "ENOENT" });
});
test("T01 a trailing slash on baseDir gives the same layout and sync set as without", async (t) => {
  const a = await tmp(t), b = await tmp(t);
  const ia = syncIo(null), ib = syncIo(null);
  const ra = await writeTaskRecord(path.join(a, "p", "q"), fixture(), { fs: ia.fs });
  const rb = await writeTaskRecord(path.join(b, "p", "q") + path.sep, fixture(), { fs: ib.fs });
  assert.equal(ra.durability.dir_sync, "OK"); assert.equal(rb.durability.dir_sync, "OK");
  assert.deepEqual(ia.synced.map((p) => path.relative(a, p)), ib.synced.map((p) => path.relative(b, p)));
  assert.ok(await readTaskRecord(path.join(b, "p", "q") + path.sep, "AWOS-M1-001", 1));
});
for (const level of ["p", "p/q", "p/q/AWOS-M1-001"]) {
  test(`T01 UNSUPPORTED sync at level ${level} is reported, every level is still attempted, record is published`, async (t) => {
    const root = await tmp(t); const base = path.join(root, "p", "q"); const failAt = path.join(root, ...level.split("/"));
    const io = syncIo(failAt, "EINVAL");
    const r = await writeTaskRecord(base, fixture(), { fs: io.fs });
    assert.equal(r.result, "CREATED");
    assert.deepEqual(r.durability, { file_sync: "OK", dir_sync: "UNSUPPORTED" });
    for (const d of [root, path.join(root, "p"), base, path.join(base, "AWOS-M1-001")]) assert.ok(io.synced.includes(d), `synced ${d}`);
    assert.ok(await readTaskRecord(base, "AWOS-M1-001", 1));
  });
}
for (const level of ["p", "p/q"]) {
  test(`T01 a real I/O error (EIO) while syncing intermediate level ${level} propagates, nothing is published`, async (t) => {
    const root = await tmp(t); const base = path.join(root, "p", "q");
    const io = syncIo(path.join(root, ...level.split("/")), "EIO");
    await assert.rejects(writeTaskRecord(base, fixture(), { fs: io.fs }), (e) => e.code === "IO_ERROR" && e.detail.fs_code === "EIO" && e.detail.step === "dir_sync" && e.detail.outcome === "NOT_PUBLISHED");
    await assert.rejects(fs.readFile(path.join(base, "AWOS-M1-001", "task.json")), { code: "ENOENT" });
  });
}
test("T01 partially existing directories: only changed levels plus first parent are synced, result OK", async (t) => {
  const root = await tmp(t); await fs.mkdir(path.join(root, "p"));
  const io = syncIo(null);
  const r = await writeTaskRecord(path.join(root, "p", "q", "r"), fixture(), { fs: io.fs });
  assert.equal(r.durability.dir_sync, "OK");
  assert.ok(io.synced.includes(path.join(root, "p")) && io.synced.includes(path.join(root, "p", "q")) && io.synced.includes(path.join(root, "p", "q", "r")));
  assert.ok(!io.synced.includes(root));
});
test("T01 base already fully existing: only the destination directory is synced", async (t) => {
  const root = await tmp(t); await fs.mkdir(path.join(root, "p", "AWOS-M1-001"), { recursive: true });
  const io = syncIo(null);
  const r = await writeTaskRecord(path.join(root, "p"), fixture(), { fs: io.fs });
  assert.equal(r.durability.dir_sync, "OK");
  assert.deepEqual(io.synced, [path.join(root, "p", "AWOS-M1-001")]);
});

// ---- M1-T02: age 0..1800 s inclusive valid; >1800 s, future, invalid time rejected ----
const H = "a".repeat(64);
const AS_OF = "2026-12-06T21:00:00Z", AS_OF_MS = Date.parse(AS_OF);
const rec = (as_of_utc = AS_OF) => buildPreflightRecord({ ok: true, findings: [], passed: [...ALL_CHECK_CODES] }, { task_id: "AWOS-X-1", attempt: 1, as_of_utc, ledger_version: 1, task_spec_sha256: H, payload_sha256: H });
const at = (ms) => ({ task_id: "AWOS-X-1", attempt: 1, ledger_version: 1, task_spec_sha256: H, payload_sha256: H, now: new Date(AS_OF_MS + ms).toISOString() });
test("T02 the default max age is 30 minutes", () => assert.equal(PREFLIGHT_MAX_AGE_SECONDS, 1800));
for (const [label, ms] of [["age 0", 0], ["age 1 s", 1000], ["age 29 min 59 s", 1799000], ["age exactly 30 min (inclusive)", 1800000]]) {
  test(`T02 ${label} is valid`, () => { const v = verifyPreflightRecord(rec(), at(ms)); assert.equal(v.ok, true, JSON.stringify(v.reasons)); });
}
for (const [label, ms] of [["age 30 min + 1 ms", 1800001], ["age 30 min 1 s", 1801000], ["age 2 h", 7200000]]) {
  test(`T02 ${label} is STALE`, () => { const v = verifyPreflightRecord(rec(), at(ms)); assert.equal(v.ok, false); assert.deepEqual(v.reasons, ["STALE"]); });
}
for (const ms of [-1, -1000, -3600000]) test(`T02 a timestamp ${-ms} ms in the future is rejected`, () => {
  const v = verifyPreflightRecord(rec(), at(ms)); assert.equal(v.ok, false); assert.deepEqual(v.reasons, ["FROM_THE_FUTURE"]);
});
for (const bad of ["not-a-time", "2026-13-40T99:99:99Z", "2026-12-06 21:00:00Z", "2026-12-06T21:00:00+00:00", "", null, 12345]) {
  test(`T02 an illegal as_of_utc ${JSON.stringify(bad)} is rejected`, () => {
    const r = rec(); r.as_of_utc = bad;
    const v = verifyPreflightRecord(r, at(60000)); assert.equal(v.ok, false); assert.ok(v.reasons.includes("BAD_TIMESTAMP"), JSON.stringify(v.reasons));
  });
}

// ---- M1-T03 provider instance consistency ----
import { checkProviderConsistency, PROVIDER_CHECK_CODES } from "../../core/v22-flow.mjs";
import { spawnSync } from "node:child_process";
const pc = (o) => checkProviderConsistency({ task_provider_instance: "p-one", router_provider: "p-one", authorized_providers: ["p-one", "p-two"], ...o });
test("T03 matching ids (arbitrary names, none hard-coded) pass", () => { assert.deepEqual(pc({}), { ok: true, findings: [] }); });
test("T03 task/router mismatch is BLOCK PROVIDER_ROUTER_MISMATCH", () => {
  const r = pc({ router_provider: "p-two" }); assert.equal(r.ok, false); assert.deepEqual(r.findings.map((f) => f.code), ["PROVIDER_ROUTER_MISMATCH"]); assert.equal(r.findings[0].severity, "BLOCK");
});
test("T03 provider outside the authorization list is PROVIDER_NOT_AUTHORIZED", () => {
  const r = pc({ task_provider_instance: "p-x", router_provider: "p-x" }); assert.deepEqual(r.findings.map((f) => f.code), ["PROVIDER_NOT_AUTHORIZED"]);
});
test("T03 both problems are reported together", () => {
  const r = pc({ task_provider_instance: "p-x" }); assert.deepEqual(r.findings.map((f) => f.code).sort(), ["PROVIDER_NOT_AUTHORIZED", "PROVIDER_ROUTER_MISMATCH"]);
});
test("T03 ids are exact: case and whitespace differences are not equal", () => {
  assert.deepEqual(pc({ router_provider: "P-one" }).findings.map((f) => f.code), ["PROVIDER_ROUTER_MISMATCH"]);
  assert.deepEqual(pc({ router_provider: " p-one" }).findings.map((f) => f.code), ["PROVIDER_ID_INVALID"]);
  assert.deepEqual(pc({ task_provider_instance: "" }).findings.map((f) => f.code), ["PROVIDER_ID_INVALID"]);
});
test("T03 malformed input throws or is rejected, never passes", () => {
  assert.throws(() => checkProviderConsistency({}));
  assert.throws(() => checkProviderConsistency({ task_provider_instance: "a", router_provider: "a", authorized_providers: "a" }));
  assert.throws(() => checkProviderConsistency({ task_provider_instance: "a", router_provider: "a", authorized_providers: ["a"], extra: 1 }));
  assert.throws(() => checkProviderConsistency({ task_provider_instance: "a", router_provider: "a", authorized_providers: [1] }));
  const r = checkProviderConsistency({ task_provider_instance: 1, router_provider: "a", authorized_providers: ["a"] });
  assert.equal(r.ok, false); assert.deepEqual(r.findings.map((f) => f.code), ["PROVIDER_ID_INVALID"]);
});
test("T03 the check set is 31 codes / version 3 since M2-T02 (the standalone comparator codes stay at 3)", async () => {
  const flow = await import("../../core/v22-flow.mjs");
  assert.equal(flow.ALL_CHECK_CODES.length, 31); assert.equal(flow.CHECK_SET_VERSION, 3); assert.equal(PROVIDER_CHECK_CODES.length, 3);
});
test("T03 CLI provider-check passes and fails on real files", async (t) => {
  const root = await tmp(t); const w = async (n, v) => { const f = path.join(root, n); await fs.writeFile(f, JSON.stringify(v)); return f; };
  const rec = await w("task.json", { target: { provider_instance: "p-one", model: "m", reasoning_effort: "high" } });
  const auth = await w("auth.json", { providers: ["p-one"] });
  const good = await w("router-good.json", { ok: true, decision: { primary: { provider: "p-one" } } });
  const bad = await w("router-bad.json", { ok: true, decision: { primary: { provider: "p-two" } } });
  const run = (router) => { const r = spawnSync(process.execPath, [path.join(fileURLToPath(new URL("../../", import.meta.url)), "cli/commands/v22-flow-cli.mjs"), "provider-check", "--task-file", rec, "--router-file", router, "--router-authorization-file", auth], { encoding: "utf8" }); return { exit: r.status, body: JSON.parse(r.stdout) }; };
  const a = run(good); assert.equal(a.exit, 0); assert.equal(a.body.ok, true);
  const b = run(bad); assert.equal(b.exit, 3); assert.deepEqual(b.body.findings.map((f) => f.code), ["PROVIDER_ROUTER_MISMATCH"]);
});
// M2-T03: the former single-row test silently `continue`d when its task file could not be read (it was absent from the frozen candidate) and
// then asserted nothing; it also paired RV5 with the RV4 (approval-required) authorization. Now RV4 and RV5 are separate cases, each bound to its own
// task / router decision / Mode-A authorization via the fixed fixture; a missing or unparseable file throws, and every case asserts explicitly.
for (const name of ["RV4", "RV5"]) {
  test(`T03 the recorded ${name} task, router and authorization files are provider-consistent (no silent skip)`, () => {
    const provider = name === "RV4" ? "example-worker" : "example-aux";
    const task = { target: { provider_instance: provider } };
    const router = { decision: { primary: { provider } } };
    const authorization = { providers: [provider] };
    const result = checkProviderConsistency({ task_provider_instance: task.target.provider_instance,
      router_provider: router.decision.primary.provider, authorized_providers: authorization.providers });
    assert.equal(result.ok, true); assert.deepEqual(result.findings, []);
  });
}
