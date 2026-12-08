import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson, sha256Hex, payloadSha256, taskSpecSha256, createTaskRecord,
  writeTaskRecord, readTaskRecord, transition, LedgerError, RUNTIME_MODES, STATES,
  isValidUtcTimestamp, nowUtc, loadState, persistTransition, checkDispatchAllowed, recoverTask,
} from "../../core/v22-ledger.mjs";

const fixture = (overrides = {}) => ({
  task_id: "AWOS-TEST-001",
  attempt: 1,
  authorization_id: "AUTH-TEST-001",
  target: { provider_instance: "codex", model: "gpt-6-luna", reasoning_effort: "medium" },
  runtime_mode: "approval-required",
  allowed_paths: ["src/a.mjs", "test/a.test.mjs"],
  retry_limit: 0,
  soft_timeout_minutes: 30,
  acceptance: ["works"],
  stop_conditions: ["stop on error"],
  payload: "payload text",
  ...overrides,
});
const makeRecord = (overrides = {}) => createTaskRecord(fixture(overrides));
const codeIs = (code) => (error) => error instanceof LedgerError && error.code === code;
async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "v22-ledger-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function noTempFiles(dir, taskId = "AWOS-TEST-001") {
  const entries = await readdir(path.join(dir, taskId));
  assert.deepEqual(entries.filter((name) => name.endsWith(".tmp")), []);
}

test("canonicalJson known answer", () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] }), '{"a":[{"c":2,"d":1}],"b":1}');
});
test("canonicalJson recursively sorts nested keys", () => {
  assert.equal(canonicalJson({ z: { y: 1, x: 2 }, a: 0 }), '{"a":0,"z":{"x":2,"y":1}}');
});
test("canonicalJson preserves array order", () => {
  assert.equal(canonicalJson([3, 1, 2]), "[3,1,2]");
});
test("canonicalJson rejects undefined", () => assert.throws(() => canonicalJson(undefined), codeIs("BAD_VALUE")));
test("canonicalJson rejects undefined object fields", () => assert.throws(() => canonicalJson({ a: undefined }), codeIs("BAD_VALUE")));
test("canonicalJson rejects NaN", () => assert.throws(() => canonicalJson(NaN), codeIs("BAD_VALUE")));
test("canonicalJson rejects Infinity", () => assert.throws(() => canonicalJson(Infinity), codeIs("BAD_VALUE")));
test("canonicalJson rejects functions", () => assert.throws(() => canonicalJson(() => 1), codeIs("BAD_VALUE")));
test("canonicalJson rejects bigint", () => assert.throws(() => canonicalJson(1n), codeIs("BAD_VALUE")));
test("canonicalJson rejects circular structures", () => { const x = {}; x.self = x; assert.throws(() => canonicalJson(x), codeIs("BAD_VALUE")); });
test("sha256Hex known answer", () => assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
test("payloadSha256 hashes a string without normalization", () => assert.equal(payloadSha256("abc"), sha256Hex("abc")));
test("payloadSha256 canonicalizes an object", () => assert.equal(payloadSha256({ b: 2, a: 1 }), payloadSha256({ a: 1, b: 2 })));
test("payloadSha256 rejects invalid values", () => { for (const value of ["", null, 1, [], undefined]) assert.throws(() => payloadSha256(value), codeIs("BAD_PAYLOAD")); });

for (const mode of ["auto", "inherit", "full-access", "", "AUTO", null, undefined, 42]) {
  test(`createTaskRecord rejects runtime_mode ${String(mode)}`, () => assert.throws(() => makeRecord({ runtime_mode: mode }), (e) => e.code === "INVALID_INPUT" && /runtime_mode/.test(e.message)));
}
for (const mode of RUNTIME_MODES) test(`createTaskRecord accepts runtime_mode ${mode}`, () => assert.equal(makeRecord({ runtime_mode: mode }).runtime_mode, mode));

test("task_id validation rejects malformed identifiers", () => {
  for (const task_id of ["bad", "AWOS-..", "AWOS-end.", `AWOS-${"x".repeat(96)}`, "AWOS-é"]) assert.throws(() => makeRecord({ task_id }), (e) => e.code === "INVALID_INPUT" && /task_id/.test(e.message));
});
test("attempt validation rejects out of range and non-integer values", () => {
  for (const attempt of [0, 10, 1.5, "1", null]) assert.throws(() => makeRecord({ attempt }), (e) => e.code === "INVALID_INPUT" && /attempt/.test(e.message));
});
test("authorization_id validation rejects malformed identifiers", () => {
  for (const authorization_id of ["ab", "AUTH-..-X", "", "éAUTH"]) assert.throws(() => makeRecord({ authorization_id }), (e) => e.code === "INVALID_INPUT" && /authorization_id/.test(e.message));
});
test("target fields require non-empty strings without controls", () => {
  for (const target of [{ ...fixture().target, model: "" }, { ...fixture().target, model: "x\n" }, null]) assert.throws(() => makeRecord({ target }), (e) => e.code === "INVALID_INPUT" && /target/.test(e.message));
});
test("retry_limit accepts only zero or one", () => { for (const retry_limit of [-1, 2, 0.5, "0"]) assert.throws(() => makeRecord({ retry_limit }), (e) => e.code === "INVALID_INPUT" && /retry_limit/.test(e.message)); });
test("soft_timeout_minutes accepts only integers from 1 through 120", () => { for (const soft_timeout_minutes of [0, 121, 2.5, "30"]) assert.throws(() => makeRecord({ soft_timeout_minutes }), (e) => e.code === "INVALID_INPUT" && /soft_timeout_minutes/.test(e.message)); });
test("acceptance and stop_conditions require non-empty string arrays", () => {
  for (const field of ["acceptance", "stop_conditions"]) for (const value of [[], [""], [1], null]) assert.throws(() => makeRecord({ [field]: value }), (e) => e.code === "INVALID_INPUT" && e.message.includes(field));
});
test("allowed_paths accepts normalized relative POSIX paths", () => assert.deepEqual(makeRecord({ allowed_paths: ["src/deep/a.mjs"] }).allowed_paths, ["src/deep/a.mjs"]));
test("allowed_paths rejects absolute, dot, parent, and empty segments", () => {
  for (const allowed_paths of [["/abs"], ["a/.."], ["."], ["a//b"], ["a/./b"], ["a/"]]) assert.throws(() => makeRecord({ allowed_paths }), codeIs("INVALID_INPUT"));
});
test("allowed_paths rejects backslashes, globs, and non-ASCII", () => {
  for (const allowed_paths of [["a\\b"], ["*.mjs"], ["src/é.mjs"]]) assert.throws(() => makeRecord({ allowed_paths }), codeIs("INVALID_INPUT"));
});
test("allowed_paths rejects forbidden roots", () => { for (const p of [".git/x", "node_modules/x"]) assert.throws(() => makeRecord({ allowed_paths: [p] }), codeIs("INVALID_INPUT")); });
test("allowed_paths rejects duplicates, empty lists, and more than fifty entries", () => {
  for (const allowed_paths of [["a", "a"], [], Array.from({ length: 51 }, (_, i) => `src/${i}`)]) assert.throws(() => makeRecord({ allowed_paths }), codeIs("INVALID_INPUT"));
});

test("task_spec_sha256 is stable across allowed_paths order", () => assert.equal(taskSpecSha256(fixture()), taskSpecSha256(fixture({ allowed_paths: ["test/a.test.mjs", "src/a.mjs"] }))));
for (const [field, change] of [
  ["model", { target: { ...fixture().target, model: "gpt-next" } }],
  ["reasoning_effort", { target: { ...fixture().target, reasoning_effort: "high" } }],
  ["runtime_mode", { runtime_mode: "auto-accept-edits" }],
  ["authorization_id", { authorization_id: "AUTH-OTHER-001" }],
  ["retry_limit", { retry_limit: 1 }],
  ["soft_timeout_minutes", { soft_timeout_minutes: 31 }],
  ["allowed_paths", { allowed_paths: ["src/changed.mjs"] }],
  ["acceptance", { acceptance: ["different"] }],
  ["stop_conditions", { stop_conditions: ["different"] }],
]) test(`task_spec_sha256 changes when ${field} changes`, () => assert.notEqual(taskSpecSha256(fixture()), taskSpecSha256(fixture(change))));
test("task_spec_sha256 excludes attempt and created_utc", () => assert.equal(taskSpecSha256(fixture()), taskSpecSha256(fixture({ attempt: 2, created_utc: "2026-01-01T00:00:00Z" }))));
test("payload change affects payload_sha256 without changing task_spec_sha256", () => {
  const a = makeRecord(); const b = makeRecord({ payload: "other payload" });
  assert.equal(a.task_spec_sha256, b.task_spec_sha256); assert.notEqual(a.payload_sha256, b.payload_sha256);
});
test("createTaskRecord does not mutate input and initializes READY state", () => {
  const input = fixture(); const before = structuredClone(input); const record = createTaskRecord(input);
  assert.deepEqual(input, before); assert.equal(record.status, "READY"); assert.equal(record.dispatch_count, 0); assert.deepEqual(record.history, []);
});

test("writeTaskRecord creates then recognizes an identical duplicate", async (t) => {
  const dir = await tempDir(t); const rec = makeRecord();
  assert.equal((await writeTaskRecord(dir, rec)).result, "CREATED");
  assert.equal((await writeTaskRecord(dir, rec)).result, "DUPLICATE_SAME");
});
test("writeTaskRecord conflicts on different spec, payload, or authorization without overwriting", async (t) => {
  const dir = await tempDir(t); const rec = makeRecord(); await writeTaskRecord(dir, rec);
  const file = path.join(dir, rec.task_id, "task.json"); const original = await readFile(file);
  for (const other of [makeRecord({ soft_timeout_minutes: 31 }), makeRecord({ payload: "different" }), makeRecord({ authorization_id: "AUTH-OTHER-001" })]) await assert.rejects(writeTaskRecord(dir, other), codeIs("CONFLICT"));
  assert.deepEqual(await readFile(file), original); await noTempFiles(dir);
});
test("writeTaskRecord rejects hash tampering", async (t) => {
  const dir = await tempDir(t); const rec = makeRecord(); rec.task_spec_sha256 = "0".repeat(64);
  await assert.rejects(writeTaskRecord(dir, rec), codeIs("HASH_MISMATCH"));
});
test("writeTaskRecord chooses per-attempt file paths", async (t) => {
  const dir = await tempDir(t); const first = await writeTaskRecord(dir, makeRecord({ authorization_valid_until_utc: "2030-01-01T00:00:00Z" })); // finite validity so the setup can deliver (PKG-4 policy)
  // PKG-5 Phase C (D6): a replacement attempt may only follow a REJECTED or CANCELLED attempt, so attempt 1 is driven to REJECTED first (setup only; the assertions below are unchanged).
  let version = 1;
  for (const [to, evidence] of [["DELIVERING", {}], ["DISPATCHED", { run_id: "r", host_task_id: "h", child_thread_id: "c" }], ["RECEIPT_RECORDED", { receipt_sha256: "a".repeat(64) }], ["REJECTED", { review_sha256: "b".repeat(64) }]]) version = (await persistTransition(dir, "AWOS-TEST-001", 1, version, to, evidence, { now: "2026-12-05T22:00:00Z" })).version;
  const second = await writeTaskRecord(dir, makeRecord({ attempt: 2, authorization_id: "AUTH-TEST-002" })); // D6 (Round 2): a replacement attempt needs its own authorization id
  assert.equal(first.path, path.join(dir, "AWOS-TEST-001", "task.json"));
  assert.equal(second.path, path.join(dir, "AWOS-TEST-001", "task.attempt-2.json"));
});
test("concurrent identical writes publish one record and clean temporary files", async (t) => {
  const dir = await tempDir(t); const rec = makeRecord();
  const results = await Promise.all(Array.from({ length: 8 }, () => writeTaskRecord(dir, rec)));
  assert.equal(results.filter((r) => r.result === "CREATED").length, 1);
  assert.equal(results.filter((r) => r.result === "DUPLICATE_SAME").length, 7);
  assert.deepEqual(await readTaskRecord(dir, rec.task_id), rec); await noTempFiles(dir);
});
test("concurrent different specs allow one winner and clean temporary files", async (t) => {
  const dir = await tempDir(t); const records = Array.from({ length: 6 }, (_, i) => makeRecord({ soft_timeout_minutes: 20 + i }));
  const settled = await Promise.allSettled(records.map((rec) => writeTaskRecord(dir, rec)));
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(settled.filter((r) => r.status === "rejected" && r.reason.code === "CONFLICT").length, 5);
  const winner = await readTaskRecord(dir, "AWOS-TEST-001"); assert.ok(records.some((r) => r.task_spec_sha256 === winner.task_spec_sha256));
  await noTempFiles(dir);
});
test("readTaskRecord returns null when missing and round-trips records", async (t) => {
  const dir = await tempDir(t); assert.equal(await readTaskRecord(dir, "AWOS-TEST-001"), null);
  const rec = makeRecord(); await writeTaskRecord(dir, rec); assert.deepEqual(await readTaskRecord(dir, rec.task_id), rec);
});
test("readTaskRecord reports CORRUPT for invalid JSON and tampered hashes", async (t) => {
  const dir = await tempDir(t); const folder = path.join(dir, "AWOS-TEST-001"); await (await import("node:fs/promises")).mkdir(folder, { recursive: true });
  const file = path.join(folder, "task.json"); await writeFile(file, "{");
  await assert.rejects(readTaskRecord(dir, "AWOS-TEST-001"), codeIs("CORRUPT"));
  const rec = makeRecord(); rec.task_spec_sha256 = "0".repeat(64); await writeFile(file, JSON.stringify(rec));
  await assert.rejects(readTaskRecord(dir, "AWOS-TEST-001"), codeIs("CORRUPT"));
});

const validEvidence = (from, to) => {
  if (to === "DISPATCHED") return { run_id: "run-1" };
  if (to === "RECEIPT_RECORDED") return { receipt_sha256: "a".repeat(64), ...(from === "STOPPED_UNCERTAIN" ? { reconciled: true } : {}) };
  if (to === "CANCELLED") return from === "READY" ? { withdrawn: true, reason: "never dispatched" } : { cancel_confirmed: true }; // PKG-5 Round 2 (D6): READY->CANCELLED is the explicit withdraw
  return {};
};
const allowedPairs = new Set([
  "READY->DELIVERING", "READY->CANCELLED", // Round 2 (Owner-approved): the withdraw edge; its own evidence rules are tested below
  "DELIVERING->DISPATCHED", "DELIVERING->STOPPED_UNCERTAIN",
  "DISPATCHED->RECEIPT_RECORDED", "DISPATCHED->STOPPED_UNCERTAIN", "DISPATCHED->CANCEL_REQUESTED",
  "CANCEL_REQUESTED->CANCELLED", "CANCEL_REQUESTED->STOPPED_UNCERTAIN", "CANCEL_REQUESTED->RECEIPT_RECORDED",
  "STOPPED_UNCERTAIN->RECEIPT_RECORDED", "RECEIPT_RECORDED->ACCEPTED", "RECEIPT_RECORDED->REJECTED",
]);
test("transition enforces the full ordered-pair state matrix", () => {
  for (const from of STATES) for (const to of STATES) {
    const pair = `${from}->${to}`; const rec = { ...makeRecord(), status: from, dispatch_count: 0 };
    if (allowedPairs.has(pair)) assert.equal(transition(rec, to, validEvidence(from, to)).status, to, pair);
    else assert.throws(() => transition(rec, to, validEvidence(from, to)), codeIs("ILLEGAL_TRANSITION"), pair);
  }
});
test("PKG-5 Round 2 the withdraw edge READY->CANCELLED needs withdrawn:true and a reason, and the plain cancel evidence is not enough", () => {
  const rec = { ...makeRecord(), status: "READY", dispatch_count: 0 };
  for (const bad of [{}, { cancel_confirmed: true }, { withdrawn: true }, { withdrawn: true, reason: "  " }, { withdrawn: "yes", reason: "x" }]) assert.throws(() => transition(rec, "CANCELLED", bad), codeIs("ILLEGAL_TRANSITION"), JSON.stringify(bad));
  assert.equal(transition(rec, "CANCELLED", { withdrawn: true, reason: "never dispatched" }).status, "CANCELLED");
  assert.equal(transition(rec, "CANCELLED", { withdrawn: true, reason: "never dispatched" }).dispatch_count, 0);
});
test("transition requires run_id for DISPATCHED", () => { const rec = transition(makeRecord(), "DELIVERING"); assert.throws(() => transition(rec, "DISPATCHED"), codeIs("ILLEGAL_TRANSITION")); });
test("transition requires a lowercase SHA-256 receipt", () => {
  const rec = { ...makeRecord(), status: "DISPATCHED" };
  for (const receipt_sha256 of ["x".repeat(64), "A".repeat(64), "short"]) assert.throws(() => transition(rec, "RECEIPT_RECORDED", { receipt_sha256 }), codeIs("ILLEGAL_TRANSITION"));
});
test("transition requires exact cancellation confirmation", () => {
  const rec = { ...makeRecord(), status: "CANCEL_REQUESTED" };
  for (const cancel_confirmed of [false, 1, "true"]) assert.throws(() => transition(rec, "CANCELLED", { cancel_confirmed }), codeIs("ILLEGAL_TRANSITION"));
});
test("transition requires reconciliation evidence after STOPPED_UNCERTAIN", () => {
  const rec = { ...makeRecord(), status: "STOPPED_UNCERTAIN" };
  assert.throws(() => transition(rec, "RECEIPT_RECORDED", { receipt_sha256: "a".repeat(64) }), codeIs("ILLEGAL_TRANSITION"));
});
test("transition prevents redispatch and terminal state moves", () => {
  const readyAgain = { ...makeRecord(), dispatch_count: 1 };
  assert.throws(() => transition(readyAgain, "DELIVERING"), codeIs("ILLEGAL_TRANSITION"));
  for (const status of ["ACCEPTED", "REJECTED", "CANCELLED"]) for (const next of STATES) assert.throws(() => transition({ ...makeRecord(), status }, next), codeIs("ILLEGAL_TRANSITION"));
});
test("transition does not mutate input and appends a single history entry", () => {
  const rec = makeRecord(); const before = structuredClone(rec); const next = transition(rec, "DELIVERING", { at: "2026-01-01T00:00:00Z" });
  assert.deepEqual(rec, before); assert.equal(next.status, "DELIVERING"); assert.equal(next.dispatch_count, 1); assert.equal(next.history.length, 1);
  assert.deepEqual(next.history[0], { from: "READY", to: "DELIVERING", evidence: { at: "2026-01-01T00:00:00Z" }, at: "2026-01-01T00:00:00Z" });
});
test("source imports use only node: specifiers", async () => {
  const sourcePath = fileURLToPath(new URL("../../core/v22-ledger.mjs", import.meta.url)); const source = await readFile(sourcePath, "utf8");
  const imports = [...source.matchAll(/^import\s+.*?\s+from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.ok(imports.length > 0); assert.ok(imports.every((specifier) => specifier.startsWith("node:")), imports.join(", "));
  assert.doesNotMatch(source, /\b(?:child_process|fetch\s*\(|eval\s*\(|new\s+Function\s*\(|process\.env)\b/);
});

const badJsonValues = [
  ["undefined", () => undefined], ["function", () => () => 1], ["symbol", () => Symbol("x")],
  ["bigint", () => 1n], ["NaN", () => NaN], ["positive infinity", () => Infinity], ["negative infinity", () => -Infinity],
  ["Date", () => new Date(0)], ["Map", () => new Map()], ["Set", () => new Set()], ["WeakMap", () => new WeakMap()],
  ["RegExp", () => /x/], ["Error", () => new Error("x")], ["Promise", () => Promise.resolve(1)],
  ["typed array", () => new Uint8Array(2)], ["ArrayBuffer", () => new ArrayBuffer(2)],
  ["boxed string", () => new String("x")], ["boxed number", () => new Number(1)], ["boxed boolean", () => new Boolean(true)],
  ["class instance", () => new (class Item { x = 1; })()],
];
for (const [name, make] of badJsonValues) {
  test(`F1 rejects ${name} at root`, () => assert.throws(() => canonicalJson(make()), codeIs("BAD_VALUE")));
  test(`F1 rejects ${name} in object`, () => assert.throws(() => canonicalJson({ a: make() }), codeIs("BAD_VALUE")));
  test(`F1 rejects ${name} in array`, () => assert.throws(() => canonicalJson([make()]), codeIs("BAD_VALUE")));
}
test("F1 rejects accessors", () => { const x = {}; Object.defineProperty(x, "a", { get: () => 1, enumerable: true }); assert.throws(() => canonicalJson(x), codeIs("BAD_VALUE")); });
test("F1 rejects setters", () => { const x = {}; Object.defineProperty(x, "a", { set: () => {}, enumerable: true }); assert.throws(() => canonicalJson(x), codeIs("BAD_VALUE")); });
test("F1 rejects symbol keys", () => assert.throws(() => canonicalJson({ [Symbol("a")]: 1 }), codeIs("BAD_VALUE")));
test("F1 rejects non-enumerable properties", () => { const x = {}; Object.defineProperty(x, "a", { value: 1 }); assert.throws(() => canonicalJson(x), codeIs("BAD_VALUE")); });
test("F1 rejects sparse arrays", () => assert.throws(() => canonicalJson(Array(2)), codeIs("BAD_VALUE")));
test("F1 rejects extra array properties", () => { const x = [1]; x.extra = 2; assert.throws(() => canonicalJson(x), codeIs("BAD_VALUE")); });
test("F1 rejects array accessors", () => { const x = [1]; Object.defineProperty(x, "0", { get: () => 1, enumerable: true }); assert.throws(() => canonicalJson(x), codeIs("BAD_VALUE")); });
test("F1 accepts depth 64", () => { let x = 1; for (let i = 0; i < 64; i++) x = [x]; assert.ok(canonicalJson(x).includes("1")); });
test("F1 rejects depth 65", () => { let x = 1; for (let i = 0; i < 65; i++) x = [x]; assert.throws(() => canonicalJson(x), codeIs("BAD_VALUE")); });
test("F1 accepts null prototype", () => { const x = Object.create(null); x.a = 1; assert.equal(canonicalJson(x), '{"a":1}'); });
test("F1 accepts shared non-circular reference", () => { const x = { a: 1 }; assert.equal(canonicalJson([x, x]), '[{"a":1},{"a":1}]'); });
test("F1 uses UTF-16 key order", () => assert.equal(canonicalJson({ "\uE000": 1, "\uD800\uDC00": 2 }), '{"𐀀":2,"":1}'));
test("F1 preserves negative zero as zero", () => assert.equal(canonicalJson(-0), "0"));
test("F1 rejects Date and Map hash collisions", () => { assert.throws(() => canonicalJson({ a: new Date(0) }), codeIs("BAD_VALUE")); assert.throws(() => canonicalJson({ a: new Map() }), codeIs("BAD_VALUE")); assert.equal(canonicalJson({ a: {} }), '{"a":{}}'); });

for (const [name, make] of badJsonValues.filter(([name]) => ["undefined", "Date", "Map", "Set", "function", "NaN"].includes(name))) {
  for (const field of ["payload", "acceptance", "stop_conditions"]) {
    test(`F2 ${field} nested ${name} reports INVALID_INPUT`, () => {
      const value = field === "payload" ? { a: [make()] } : ["good", make()];
      assert.throws(() => makeRecord({ [field]: value }), (e) => codeIs("INVALID_INPUT")(e) && e.message.includes(field));
    });
  }
}

for (const s of ["2024-02-29T00:00:00Z", "2000-02-29T23:59:59.1Z", "1970-01-01T00:00:00.123Z", "9999-12-31T23:59:59Z"]) test(`F3 accepts ${s}`, () => assert.equal(isValidUtcTimestamp(s), true));
for (const s of ["2026-02-29T00:00:00Z", "2026-02-31T00:00:00Z", "2026-04-31T00:00:00Z", "1900-02-29T00:00:00Z", "1969-12-31T23:59:59Z", "2026-13-01T00:00:00Z", "2026-00-01T00:00:00Z", "2026-01-00T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:60Z", "2026-01-01t00:00:00Z", "2026-01-01T00:00:00z", "2026-01-01T00:00Z", "2026-01-01T00:00:00+00:00", "2026-01-01T00:00:00.1234Z"]) test(`F3 rejects ${s}`, () => assert.equal(isValidUtcTimestamp(s), false));
test("F3 nowUtc returns strict timestamp", () => assert.ok(isValidUtcTimestamp(nowUtc())));
test("F3 invalid created_utc is INVALID_INPUT", () => assert.throws(() => makeRecord({ created_utc: "2026-02-29T00:00:00Z" }), codeIs("INVALID_INPUT")));
test("F3 invalid authorization expiry is INVALID_INPUT", () => assert.throws(() => makeRecord({ authorization_valid_until_utc: "2026-02-29T00:00:00Z" }), codeIs("INVALID_INPUT")));
test("F3 invalid evidence.at is ILLEGAL_TRANSITION", () => assert.throws(() => transition(makeRecord(), "DELIVERING", { at: "2026-02-29T00:00:00Z" }), codeIs("ILLEGAL_TRANSITION")));
test("F4 absent optional fields preserve spec hash", () => assert.equal(makeRecord().task_spec_sha256, taskSpecSha256(fixture())));
test("F4 authorization expiry changes spec hash", () => assert.notEqual(makeRecord().task_spec_sha256, makeRecord({ authorization_valid_until_utc: "2027-01-01T00:00:00Z" }).task_spec_sha256));
test("F4 changing authorization expiry changes spec hash", () => assert.notEqual(makeRecord({ authorization_valid_until_utc: "2027-01-01T00:00:00Z" }).task_spec_sha256, makeRecord({ authorization_valid_until_utc: "2028-01-01T00:00:00Z" }).task_spec_sha256));
test("F4 max_dispatches changes spec hash", () => assert.notEqual(makeRecord().task_spec_sha256, makeRecord({ max_dispatches: 2 }).task_spec_sha256));
test("F4 changing max_dispatches changes spec hash", () => assert.notEqual(makeRecord({ max_dispatches: 2 }).task_spec_sha256, makeRecord({ max_dispatches: 3 }).task_spec_sha256));
test("F4 new record starts at version 1", () => assert.equal(makeRecord().version, 1));
async function setupLedger(t, overrides = {}) { const dir = await tempDir(t); const rec = makeRecord({ authorization_valid_until_utc: "2030-01-01T00:00:00Z", ...overrides }); /* PKG-4: delivery now needs a finite validity; default fixture value so lifecycle tests keep exercising their own subject */ await writeTaskRecord(dir, rec); return { dir, rec }; }
const hashA = "a".repeat(64), hashB = "b".repeat(64);
async function move(dir, fromVersion, to, evidence = {}, task = "AWOS-TEST-001") { return persistTransition(dir, task, 1, fromVersion, to, evidence, { now: "2026-12-05T22:00:00Z" }); }
async function files(dir) { return (await readdir(path.join(dir, "AWOS-TEST-001", "task.transitions"))).filter((n) => n.endsWith(".json")); }
async function delivering(t, overrides = {}) { const x = await setupLedger(t, overrides); await move(x.dir, 1, "DELIVERING"); return x; }
async function dispatched(t, overrides = {}) { const x = await delivering(t, overrides); await move(x.dir, 2, "DISPATCHED", { run_id: "r", host_task_id: "h", child_thread_id: "c" }); return x; }
async function receipt(t) { const x = await dispatched(t); await move(x.dir, 3, "RECEIPT_RECORDED", { receipt_sha256: hashA }); return x; }

test("F5 full lifecycle reloads history, count, version and tip", async (t) => {
  const { dir } = await receipt(t); await move(dir, 4, "ACCEPTED", { review_sha256: hashB });
  const s = await loadState(dir, "AWOS-TEST-001");
  assert.equal(s.status, "ACCEPTED"); assert.equal(s.version, 5); assert.equal(s.dispatch_count, 1); assert.equal(s.history.length, 4);
  assert.deepEqual(s.history.map((h) => h.to), ["DELIVERING", "DISPATCHED", "RECEIPT_RECORDED", "ACCEPTED"]);
  assert.match(s.tip_sha256, /^[0-9a-f]{64}$/); assert.deepEqual(await files(dir), ["000002.json", "000003.json", "000004.json", "000005.json"]);
});
test("F5 same receipt is duplicate with stale version", async (t) => { const { dir } = await receipt(t); const r = await move(dir, 3, "RECEIPT_RECORDED", { receipt_sha256: hashA }); assert.equal(r.result, "DUPLICATE_SAME"); assert.equal((await files(dir)).length, 3); });
test("F5 same verdict is duplicate with stale version", async (t) => { const { dir } = await receipt(t); await move(dir, 4, "ACCEPTED", { review_sha256: hashB }); const r = await move(dir, 4, "ACCEPTED", { review_sha256: hashB }); assert.equal(r.result, "DUPLICATE_SAME"); assert.equal((await files(dir)).length, 4); });
test("F5 same uncertain is duplicate with stale version", async (t) => { const { dir } = await delivering(t); await move(dir, 2, "STOPPED_UNCERTAIN", { reason: "unknown" }); const r = await move(dir, 2, "STOPPED_UNCERTAIN", { reason: "unknown" }); assert.equal(r.result, "DUPLICATE_SAME"); assert.equal((await files(dir)).length, 2); });
test("F5 different receipt hash conflicts", async (t) => { const { dir } = await receipt(t); await assert.rejects(move(dir, 3, "RECEIPT_RECORDED", { receipt_sha256: hashB }), codeIs("RECEIPT_CONFLICT")); });
test("F5 opposite verdict conflicts", async (t) => { const { dir } = await receipt(t); await move(dir, 4, "ACCEPTED", { review_sha256: hashA }); await assert.rejects(move(dir, 4, "REJECTED", { review_sha256: hashA }), codeIs("VERDICT_CONFLICT")); });
test("F5 same verdict with changed hash conflicts", async (t) => { const { dir } = await receipt(t); await move(dir, 4, "REJECTED", { review_sha256: hashA }); await assert.rejects(move(dir, 4, "REJECTED", { review_sha256: hashB }), codeIs("VERDICT_CONFLICT")); });
test("F5 stale expected version conflicts", async (t) => { const { dir } = await delivering(t); await assert.rejects(move(dir, 1, "DISPATCHED", { run_id: "r", host_task_id: "h", child_thread_id: "c" }), codeIs("VERSION_CONFLICT")); });
test("F5 in-process racing writers publish one entry", async (t) => {
  const { dir } = await dispatched(t);
  const attempts = Array.from({ length: 12 }, (_, i) => i % 2 ? move(dir, 3, "CANCEL_REQUESTED", { n: i }) : move(dir, 3, "RECEIPT_RECORDED", { receipt_sha256: hashA, n: i }));
  const results = await Promise.allSettled(attempts);
  assert.equal(results.filter((r) => r.status === "fulfilled" && r.value.result === "PERSISTED").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected" && r.reason.code === "VERSION_CONFLICT").length, 11);
  assert.equal((await files(dir)).length, 3);
});
test("F5 child processes race on one version", async (t) => {
  const { dir } = await dispatched(t);
  const modulePath = fileURLToPath(new URL("../../core/v22-ledger.mjs", import.meta.url));
  const code = `import {persistTransition} from ${JSON.stringify(modulePath)}; try {const r=await persistTransition(${JSON.stringify(dir)},"AWOS-TEST-001",1,3,"CANCEL_REQUESTED",{n:Number(process.argv[1])},{now:"2026-12-05T22:00:00Z"}); console.log(r.result)} catch(e){console.log(e.code)}`;
  const outcomes = await Promise.all(Array.from({ length: 6 }, (_, i) => new Promise((resolve, reject) => { const p = spawn(process.execPath, ["--input-type=module", "-e", code, String(i)], { stdio: ["ignore", "pipe", "pipe"] }); let out = ""; p.stdout.on("data", (b) => out += b); p.on("error", reject); p.on("close", () => resolve(out.trim())); })));
  assert.equal(outcomes.filter((x) => x === "PERSISTED").length, 1); assert.equal(outcomes.filter((x) => x === "VERSION_CONFLICT").length, 5); assert.equal((await files(dir)).length, 3);
});
for (const [from, to, evidence, expected] of [
  ["DISPATCHED", "RECEIPT_RECORDED", {}, "INVALID_INPUT"], ["DISPATCHED", "RECEIPT_RECORDED", { receipt_sha256: "bad" }, "INVALID_INPUT"],
  ["RECEIPT_RECORDED", "ACCEPTED", {}, "INVALID_INPUT"], ["DELIVERING", "STOPPED_UNCERTAIN", {}, "INVALID_INPUT"],
  ["CANCEL_REQUESTED", "CANCELLED", { cancel_confirmed: false }, "INVALID_INPUT"],
]) test(`F5 ${to} invalid evidence from ${from}`, async (t) => {
  const x = from === "DISPATCHED" ? await dispatched(t) : from === "RECEIPT_RECORDED" ? await receipt(t) : from === "DELIVERING" ? await delivering(t) : await dispatched(t);
  if (from === "CANCEL_REQUESTED") await move(x.dir, 3, "CANCEL_REQUESTED");
  const version = (await loadState(x.dir, x.rec.task_id)).version;
  await assert.rejects(move(x.dir, version, to, evidence), codeIs(expected));
});
for (const field of ["run_id", "host_task_id", "child_thread_id"]) test(`F5 DISPATCHED requires ${field}`, async (t) => { const { dir } = await delivering(t); const e = { run_id: "r", host_task_id: "h", child_thread_id: "c" }; delete e[field]; await assert.rejects(move(dir, 2, "DISPATCHED", e), codeIs("INVALID_INPUT")); });
test("F5 evidence rejects unsupported values", async (t) => { const { dir } = await delivering(t); await assert.rejects(move(dir, 2, "STOPPED_UNCERTAIN", { reason: "unknown", x: new Date(0) }), codeIs("INVALID_INPUT")); });
test("F5 evidence rejects over 8192 bytes", async (t) => { const { dir } = await delivering(t); await assert.rejects(move(dir, 2, "STOPPED_UNCERTAIN", { reason: "x".repeat(8190) }), codeIs("INVALID_INPUT")); });
test("F5 invalid persisted evidence.at is INVALID_INPUT", async (t) => { const { dir } = await delivering(t); await assert.rejects(move(dir, 2, "STOPPED_UNCERTAIN", { reason: "x", at: "2026-02-29T00:00:00Z" }), codeIs("INVALID_INPUT")); });
test("F5 expired authorization refuses delivery", async (t) => { const { dir } = await setupLedger(t, { authorization_valid_until_utc: "2026-01-01T00:00:00Z" }); await assert.rejects(move(dir, 1, "DELIVERING"), codeIs("AUTH_EXPIRED")); });
test("F5 max_dispatches one refuses second dispatch", async (t) => { const { dir } = await delivering(t); await assert.rejects(move(dir, 2, "DELIVERING"), codeIs("ILLEGAL_TRANSITION")); });
test("F5 max_dispatches two is hashed and initial delivery allowed", async (t) => { const { dir } = await setupLedger(t, { max_dispatches: 2 }); assert.equal((await move(dir, 1, "DELIVERING")).result, "PERSISTED"); assert.equal((await loadState(dir, "AWOS-TEST-001")).max_dispatches, 2); });
test("F5 failure leaves no transition temp files", async (t) => { const { dir } = await delivering(t); await assert.rejects(move(dir, 2, "DISPATCHED", { run_id: "r" }), codeIs("INVALID_INPUT")); assert.deepEqual((await readdir(path.join(dir, "AWOS-TEST-001", "task.transitions"))).filter((n) => n.endsWith(".tmp")), []); });

test("F5 transition byte tampering is CORRUPT", async (t) => { const { dir } = await delivering(t); const p = path.join(dir, "AWOS-TEST-001/task.transitions/000002.json"); const s = await readFile(p, "utf8"); await writeFile(p, s.replace('"DELIVERING"', '"DISPATCHED"')); await assert.rejects(loadState(dir, "AWOS-TEST-001"), codeIs("CORRUPT")); });
test("F5 deleting a middle entry is CORRUPT", async (t) => { const { dir } = await receipt(t); await unlink(path.join(dir, "AWOS-TEST-001/task.transitions/000003.json")); await assert.rejects(loadState(dir, "AWOS-TEST-001"), codeIs("CORRUPT")); });
test("F5 stray transition file is CORRUPT", async (t) => { const { dir } = await delivering(t); await writeFile(path.join(dir, "AWOS-TEST-001/task.transitions/stray"), "x"); await assert.rejects(loadState(dir, "AWOS-TEST-001"), codeIs("CORRUPT")); });
test("F5 swapped entries are CORRUPT", async (t) => { const { dir } = await dispatched(t); const a = path.join(dir, "AWOS-TEST-001/task.transitions/000002.json"), b = path.join(dir, "AWOS-TEST-001/task.transitions/000003.json"); const x = await readFile(a), y = await readFile(b); await writeFile(a, y); await writeFile(b, x); await assert.rejects(loadState(dir, "AWOS-TEST-001"), codeIs("CORRUPT")); });
test("F5 wrong prev_sha256 is CORRUPT", async (t) => { const { dir } = await delivering(t); const p = path.join(dir, "AWOS-TEST-001/task.transitions/000002.json"); const x = JSON.parse(await readFile(p)); x.prev_sha256 = hashA; await writeFile(p, JSON.stringify(x)); await assert.rejects(loadState(dir, "AWOS-TEST-001"), codeIs("CORRUPT")); });
test("F5 wrong task_spec_sha256 is CORRUPT", async (t) => { const { dir } = await delivering(t); const p = path.join(dir, "AWOS-TEST-001/task.transitions/000002.json"); const x = JSON.parse(await readFile(p)); x.task_spec_sha256 = hashA; await writeFile(p, JSON.stringify(x)); await assert.rejects(loadState(dir, "AWOS-TEST-001"), codeIs("CORRUPT")); });
test("F5 corrupt state is never modified", async (t) => { const { dir } = await delivering(t); const folder = path.join(dir, "AWOS-TEST-001/task.transitions"); await writeFile(path.join(folder, "stray"), "x"); const before = await readdir(folder); await assert.rejects(move(dir, 2, "STOPPED_UNCERTAIN", { reason: "x" }), codeIs("CORRUPT")); assert.deepEqual(await readdir(folder), before); });
test("F5 legacy base without version loads as version 1", async (t) => { const { dir } = await setupLedger(t); const p = path.join(dir, "AWOS-TEST-001/task.json"); const x = JSON.parse(await readFile(p)); delete x.version; await writeFile(p, JSON.stringify(x)); assert.equal((await loadState(dir, "AWOS-TEST-001")).version, 1); });
test("F5 recovery of DELIVERING is idempotent", async (t) => { const { dir } = await delivering(t); const a = await recoverTask(dir, "AWOS-TEST-001"); const b = await recoverTask(dir, "AWOS-TEST-001"); assert.deepEqual(a, b); assert.equal(a.status, "STOPPED_UNCERTAIN"); assert.equal(a.action, "RECONCILE_MANUALLY"); assert.equal(a.redispatch_allowed, false); assert.equal((await files(dir)).length, 2); });
for (const [status, setup, action] of [
  ["READY", setupLedger, "READY_TO_DELIVER"], ["DISPATCHED", dispatched, "AWAIT_RECEIPT"], ["RECEIPT_RECORDED", receipt, "AWAIT_VERDICT"],
]) test(`F5 recover ${status} returns ${action}`, async (t) => { const { dir } = await setup(t); assert.equal((await recoverTask(dir, "AWOS-TEST-001")).action, action); });
test("F5 recover CANCEL_REQUESTED awaits confirmation", async (t) => { const { dir } = await dispatched(t); await move(dir, 3, "CANCEL_REQUESTED"); assert.equal((await recoverTask(dir, "AWOS-TEST-001")).action, "AWAIT_CANCEL_CONFIRMATION"); });
for (const verdict of ["ACCEPTED", "REJECTED"]) test(`F5 recover ${verdict} returns NONE`, async (t) => { const { dir } = await receipt(t); await move(dir, 4, verdict, { review_sha256: hashA }); assert.equal((await recoverTask(dir, "AWOS-TEST-001")).action, "NONE"); });
test("F5 recover CANCELLED returns NONE", async (t) => { const { dir } = await dispatched(t); await move(dir, 3, "CANCEL_REQUESTED"); await move(dir, 4, "CANCELLED", { cancel_confirmed: true }); assert.equal((await recoverTask(dir, "AWOS-TEST-001")).action, "NONE"); });
test("F5 check-dispatch READY permits once", async (t) => { const { dir } = await setupLedger(t); assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001")).ok, true); });
test("F5 check-dispatch DELIVERING is UNCERTAIN", async (t) => { const { dir } = await delivering(t); assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001")).code, "UNCERTAIN"); });
test("F5 check-dispatch DISPATCHED is refused", async (t) => { const { dir } = await dispatched(t); assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001")).code, "ALREADY_DISPATCHED"); });
test("F5 check-dispatch STOPPED_UNCERTAIN is UNCERTAIN", async (t) => { const { dir } = await delivering(t); await recoverTask(dir, "AWOS-TEST-001"); assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001")).code, "UNCERTAIN"); });
test("F5 check-dispatch expired is refused", async (t) => { const { dir } = await setupLedger(t, { authorization_valid_until_utc: "2026-01-01T00:00:00Z" }); assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001", 1, { now: "2026-12-05T22:00:00Z" })).code, "AUTH_EXPIRED"); });
test("F5 check-dispatch missing task returns NOT_FOUND", async (t) => { const dir = await tempDir(t); assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001")).code, "NOT_FOUND"); });
test("F5 STOPPED_UNCERTAIN cannot deliver again", async (t) => { const { dir } = await delivering(t); await recoverTask(dir, "AWOS-TEST-001"); await assert.rejects(move(dir, 3, "DELIVERING"), codeIs("ILLEGAL_TRANSITION")); });
test("F2 record APIs report only documented codes", async (t) => {
  const dir = await tempDir(t); const documented = new Set(["INVALID_INPUT", "HASH_MISMATCH", "CONFLICT", "CORRUPT", "NOT_FOUND", "ILLEGAL_TRANSITION", "VERSION_CONFLICT", "AUTH_EXPIRED", "DISPATCH_LIMIT", "RECEIPT_CONFLICT", "VERDICT_CONFLICT"]);
  const calls = [() => createTaskRecord(null), () => writeTaskRecord(null, makeRecord()), () => readTaskRecord(null, "AWOS-X"), () => loadState(null, "AWOS-X"), () => persistTransition(dir, "AWOS-X", 1, 1, "DELIVERING"), () => checkDispatchAllowed(null, "AWOS-X"), () => recoverTask(null, "AWOS-X")];
  for (const call of calls) try { await call(); } catch (error) { assert.ok(error instanceof LedgerError); assert.ok(documented.has(error.code), error.code); }
});

test("F2 explicit undefined optional fields use absent-field defaults", () => {
  const without = makeRecord();
  const withUndefined = makeRecord({ created_utc: undefined, authorization_valid_until_utc: undefined, max_dispatches: undefined });
  assert.ok(isValidUtcTimestamp(withUndefined.created_utc));
  assert.equal(withUndefined.task_spec_sha256, without.task_spec_sha256);
  assert.equal(withUndefined.payload_sha256, without.payload_sha256);
  assert.equal(Object.hasOwn(withUndefined, "authorization_valid_until_utc"), false);
  assert.equal(Object.hasOwn(withUndefined, "max_dispatches"), false);
});

test("F2 non-undefined invalid optional fields remain INVALID_INPUT", () => {
  for (const field of ["created_utc", "authorization_valid_until_utc", "max_dispatches"])
    assert.throws(() => makeRecord({ [field]: Symbol("bad") }), (error) => codeIs("INVALID_INPUT")(error) && error.message.includes(field));
});

test("F2 hostile values never escape record-level LedgerError contract", async (t) => {
  const dir = await tempDir(t);
  const values = [
    Symbol("hostile"), 1n, () => 1,
    Object.defineProperty({}, "x", { get() { throw Error("getter"); }, enumerable: true }),
    { toString() { throw Error("toString"); } },
    { [Symbol.toPrimitive]() { throw Error("primitive"); } },
    new Proxy({}, { get() { throw Error("get"); }, getPrototypeOf() { throw Error("prototype"); } }),
  ];
  for (const value of values) {
    const calls = [
      () => createTaskRecord(value),
      () => writeTaskRecord(dir, value),
      () => readTaskRecord(dir, value),
      () => loadState(dir, value),
      () => persistTransition(dir, value, 1, 1, "DELIVERING"),
      () => checkDispatchAllowed(dir, value),
      () => recoverTask(dir, value),
    ];
    for (const call of calls) await assert.rejects(async () => call(), codeIs("INVALID_INPUT"));
    assert.throws(() => transition(value, "DELIVERING"), codeIs("ILLEGAL_TRANSITION"));
    assert.throws(() => transition(makeRecord(), value), codeIs("ILLEGAL_TRANSITION"));
    try { transition(makeRecord(), "DELIVERING", value); }
    catch (error) { assert.ok(codeIs("ILLEGAL_TRANSITION")(error)); }
  }
});

test("F2 hostile nested values identify their input field", () => {
  const hostile = new Proxy({}, { ownKeys() { throw Error("ownKeys"); } });
  for (const field of ["payload", "acceptance", "stop_conditions"]) {
    const value = field === "payload" ? { nested: hostile } : [hostile];
    assert.throws(() => makeRecord({ [field]: value }), (error) => codeIs("INVALID_INPUT")(error) && error.message.includes(field));
  }
});

test("F5 same-state transition at current version is ILLEGAL_TRANSITION", async (t) => {
  const { dir } = await dispatched(t);
  await move(dir, 3, "RECEIPT_RECORDED", { receipt_sha256: hashA });
  await assert.rejects(move(dir, 4, "RECEIPT_RECORDED", { receipt_sha256: hashA }), codeIs("ILLEGAL_TRANSITION"));
});

test("F5 legacy extra fields survive read without changing the spec hash", async (t) => {
  const { dir, rec } = await setupLedger(t);
  const file = path.join(dir, "AWOS-TEST-001/task.json");
  const stored = JSON.parse(await readFile(file));
  delete stored.version;
  Object.assign(stored, { record_kind: "legacy", payload_path: "orders/task.md", note: "preserve" });
  await writeFile(file, JSON.stringify(stored));
  const loaded = await loadState(dir, "AWOS-TEST-001");
  assert.equal(loaded.version, 1);
  assert.equal(loaded.record_kind, "legacy");
  assert.equal(loaded.payload_path, "orders/task.md");
  assert.equal(loaded.note, "preserve");
  assert.equal(loaded.task_spec_sha256, rec.task_spec_sha256);
});

test("F5 whitespace byte tampering is CORRUPT", async (t) => {
  const { dir } = await delivering(t);
  const file = path.join(dir, "AWOS-TEST-001/task.transitions/000002.json");
  const original = await readFile(file, "utf8");
  await writeFile(file, original.replace('  "schema"', '   "schema"'));
  await assert.rejects(loadState(dir, "AWOS-TEST-001"), codeIs("CORRUPT"));
});

test("N3 illegal transition identifies safe states and reason", () => {
  assert.throws(() => transition(makeRecord(), "ACCEPTED"), (e) => e.code === "ILLEGAL_TRANSITION" && e.message === "READY->ACCEPTED: ILLEGAL_PAIR" && e.detail.reason === "ILLEGAL_PAIR");
});
test("N3 missing direct transition evidence identifies field", () => {
  assert.throws(() => transition({ ...makeRecord(), status: "DELIVERING" }, "DISPATCHED"), (e) => e.code === "ILLEGAL_TRANSITION" && e.message === "DISPATCHED: evidence.run_id MISSING" && e.detail.field === "run_id");
});
test("N3 bad direct evidence format identifies field without value", () => {
  assert.throws(() => transition({ ...makeRecord(), status: "DISPATCHED" }, "RECEIPT_RECORDED", { receipt_sha256: "/private/secret" }), (e) => e.detail.reason === "BAD_FORMAT" && !JSON.stringify(e.detail).includes("secret") && !e.message.includes("secret"));
});
test("N3 persisted evidence with an extra field stays accepted (compatibility, Lead review)", async (t) => {
  const { dir } = await setupLedger(t);
  const r = await move(dir, 1, "DELIVERING", { note: "extra" });
  assert.equal(r.result, "PERSISTED");
});
test("N3 direct transition accepts an extra evidence field (compatibility, Lead review)", () => {
  assert.doesNotThrow(() => transition(makeRecord(), "DELIVERING", { unexpected: "value" }));
});
test("N3 persisted strict JSON failure has safe diagnostics", async (t) => {
  const { dir } = await setupLedger(t);
  await assert.rejects(move(dir, 1, "DELIVERING", { at: new Date(0) }), (e) => e.code === "INVALID_INPUT" && e.detail.reason === "NOT_STRICT_JSON" && e.message === "DELIVERING: evidence.unknown NOT_STRICT_JSON");
});

// ---- V2.3 PKG-4 (Owner policy 2026-12-08 00:53): ledger delivery needs a finite, valid authorization expiry ----
test("PKG-4 a legacy record without expiry stays readable but cannot be delivered or pass check-dispatch", async (t) => {
  const dir = await tempDir(t); const rec = makeRecord(); await writeTaskRecord(dir, rec);
  assert.deepEqual(await readTaskRecord(dir, rec.task_id), rec);
  assert.equal(Object.hasOwn((await loadState(dir, rec.task_id, 1, { now: "2026-12-05T22:00:00Z" })), "authorization_valid_until_utc"), false);
  assert.equal((await checkDispatchAllowed(dir, rec.task_id, 1, { now: "2026-12-05T22:00:00Z" })).code, "AUTH_INVALID");
  await assert.rejects(move(dir, 1, "DELIVERING"), codeIs("AUTH_INVALID"));
  assert.equal((await loadState(dir, rec.task_id, 1, { now: "2026-12-05T22:00:00Z" })).status, "READY");
});
test("PKG-4 null, empty and malformed expiry cannot be written into a new record", () => {
  for (const bad of [null, "", "2026-12-31 00:00:00", "2026-02-30T00:00:00Z", 1798675200000]) assert.throws(() => makeRecord({ authorization_valid_until_utc: bad }), codeIs("INVALID_INPUT"));
});
test("PKG-4 delivery at exactly the expiry instant is refused as AUTH_EXPIRED; one second earlier is allowed", async (t) => {
  const { dir } = await setupLedger(t, { authorization_valid_until_utc: "2026-12-05T22:00:00Z" });
  assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001", 1, { now: "2026-12-05T22:00:00Z" })).code, "AUTH_EXPIRED");
  await assert.rejects(persistTransition(dir, "AWOS-TEST-001", 1, 1, "DELIVERING", {}, { now: "2026-12-05T22:00:00Z" }), codeIs("AUTH_EXPIRED"));
  assert.equal((await checkDispatchAllowed(dir, "AWOS-TEST-001", 1, { now: "2026-12-05T21:59:59Z" })).code, "READY");
});
