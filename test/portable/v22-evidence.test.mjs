import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildDispatchEvidence, EvidenceError } from "../../core/v22-evidence.mjs";

const H = "a".repeat(64), R = "b".repeat(64), V = "c".repeat(64);
function input() {
  return {
    ledger_state: { task_id: "AWOS-TEST-1", attempt: 1, status: "ACCEPTED", version: 5, dispatch_count: 1, tip_sha256: V },
    steps: [{ command: "create", result: "created" }, { command: "receipt --expected-version 3", result: "recorded" }, { command: "verdict --accepted", result: "accepted" }],
    receipt_sha256: R, review_sha256: H,
    host_ids: { taskId: "task", childThreadId: "thread", childRunId: "run" },
    router_live_run: { tool: "router", evidence: "router.json", runs: 1, first_result: "first", final_result: "final", dispatched_with: "final" },
    timing: { requested: "2026-12-06T00:15:26.804Z", completed: "2026-12-06T00:27:34.140Z" },
    deliverable_sha256_final: { "z.mjs": V, "a.mjs": H },
    retry_statistics: { in_task_active_retries: 0, extra_authorized_followup_attempts: 0, cumulative_dispatches_for_this_development_task: 1, final_task_achieved: true },
  };
}
const code = (expected) => (e) => e instanceof EvidenceError && e.code === expected;

test("builds the exact expected evidence object", () => {
  const x = input();
  assert.deepEqual(buildDispatchEvidence(x), {
    schema: "awos-dispatch-evidence-v1", task_id: "AWOS-TEST-1", attempt: 1,
    router_live_run: x.router_live_run,
    ledger_live_run: [
      { step: 1, command: "create", result: "created" },
      { step: 2, command: "receipt --expected-version 3", result: "recorded", receipt_sha256: R },
      { step: 3, command: "verdict --accepted", result: "accepted", review_sha256: H },
      { step: 4, command: "status", result: "ACCEPTED version 5 dispatch_count 1", tip_sha256: V },
    ],
    host_ids: x.host_ids,
    timing_utc: { requested: x.timing.requested, completed: x.timing.completed, duration: "12 min 07 s" },
    deliverable_sha256_final: { "a.mjs": H, "z.mjs": V }, retry_statistics: x.retry_statistics,
    limits: "The ledger is local duplicate prevention, not host-level exactly-once; clientRequestId server dedup stays UNKNOWN; executedModel is host-reported auxiliary evidence; usage UNAVAILABLE, never recorded as 0.",
  });
});
test("output keys and nested keys have stable order", () => {
  const o = buildDispatchEvidence(input());
  assert.deepEqual(Object.keys(o), ["schema", "task_id", "attempt", "router_live_run", "ledger_live_run", "host_ids", "timing_utc", "deliverable_sha256_final", "retry_statistics", "limits"]);
  assert.deepEqual(Object.keys(o.router_live_run), ["tool", "evidence", "runs", "first_result", "final_result", "dispatched_with"]);
  assert.deepEqual(Object.keys(o.host_ids), ["taskId", "childThreadId", "childRunId"]);
  assert.deepEqual(Object.keys(o.timing_utc), ["requested", "completed", "duration"]);
  assert.deepEqual(Object.keys(o.retry_statistics), Object.keys(input().retry_statistics));
});
for (const [name, requested, completed, expected] of [
  ["zero", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.999Z", "0 min 00 s"],
  ["over an hour", "2026-01-01T00:00:00.000Z", "2026-01-01T01:02:03.000Z", "62 min 03 s"],
  ["midnight", "2026-01-01T23:59:59.000Z", "2026-01-02T00:00:01.000Z", "0 min 02 s"],
  ["month boundary", "2026-01-31T23:59:00.000Z", "2026-02-01T00:01:00.000Z", "2 min 00 s"],
  ["year boundary", "2025-12-31T23:59:00.000Z", "2026-01-01T00:01:00.000Z", "2 min 00 s"],
  ["leap day", "2024-02-28T23:59:00.000Z", "2024-02-29T00:01:00.000Z", "2 min 00 s"],
  ["rounds down subsecond", "2026-01-01T00:00:00.000Z", "2026-01-01T00:01:01.999Z", "1 min 01 s"],
]) test(`duration ${name}`, () => { const x = input(); x.timing = { requested, completed }; assert.equal(buildDispatchEvidence(x).timing_utc.duration, expected); });
test("rejects completion before request", () => { const x = input(); x.timing = { requested: "2026-01-02T00:00:00.000Z", completed: "2026-01-01T00:00:00.000Z" }; assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });

const badInputs = [];
for (const field of ["ledger_state", "steps", "receipt_sha256", "review_sha256", "host_ids", "router_live_run", "timing", "deliverable_sha256_final", "retry_statistics"]) {
  badInputs.push([`missing ${field}`, (x) => { delete x[field]; }]);
  badInputs.push([`unknown ${field}`, (x) => {
    if (["ledger_state", "host_ids", "router_live_run", "timing", "deliverable_sha256_final", "retry_statistics"].includes(field)) x[field].unexpected = true;
    else x.unexpected = true;
  }]);
}
for (const [name, mutate] of badInputs) test(`rejects ${name}`, () => { const x = input(); mutate(x); assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });
for (const [field, value] of [["task_id", "bad"], ["attempt", 0], ["status", 4], ["version", 0], ["dispatch_count", -1], ["tip_sha256", "bad"]])
  test(`rejects invalid ledger_state.${field}`, () => { const x = input(); x.ledger_state[field] = value; assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });
for (const field of ["receipt_sha256", "review_sha256"]) test(`rejects malformed ${field}`, () => { const x = input(); x[field] = "A".repeat(64); assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });
test("missing receipt step is HASH_MISMATCH", () => { const x = input(); x.steps = x.steps.filter((s) => !s.command.startsWith("receipt")); assert.throws(() => buildDispatchEvidence(x), code("HASH_MISMATCH")); });
test("missing verdict step is HASH_MISMATCH", () => { const x = input(); x.steps = x.steps.filter((s) => !s.command.startsWith("verdict")); assert.throws(() => buildDispatchEvidence(x), code("HASH_MISMATCH")); });
test("duplicate receipt step is invalid", () => { const x = input(); x.steps.splice(2, 0, { command: "receipt again", result: "again" }); assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });
test("duplicate verdict step is invalid", () => { const x = input(); x.steps.push({ command: "verdict again", result: "again" }); assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });
test("step numbering and appended status are sequential", () => { const rows = buildDispatchEvidence(input()).ledger_live_run; assert.deepEqual(rows.map((r) => r.step), [1, 2, 3, 4]); assert.equal(rows[3].command, "status"); });
for (const path of ["/absolute", "a/../b", "a..b", "a\\b", ""]) test(`rejects deliverable path ${JSON.stringify(path)}`, () => { const x = input(); x.deliverable_sha256_final = { [path]: H }; assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });
test("rejects malformed deliverable hash", () => { const x = input(); x.deliverable_sha256_final = { "a.mjs": "bad" }; assert.throws(() => buildDispatchEvidence(x), code("INVALID_INPUT")); });
test("does not mutate input and accepts deeply frozen data", () => { const x = input(); const before = structuredClone(x); const freeze = (o) => { if (o && typeof o === "object") { Object.values(o).forEach(freeze); Object.freeze(o); } return o; }; assert.doesNotThrow(() => buildDispatchEvidence(freeze(x))); assert.deepEqual(x, before); });
test("build is deterministic", () => { const x = input(); assert.deepEqual(buildDispatchEvidence(x), buildDispatchEvidence(x)); });

test("module source stays dependency-free and pure", async () => {
  const source = await readFile(new URL("../../core/v22-evidence.mjs", import.meta.url), "utf8");
  for (const forbidden of [/\bimport\s/, /fs/, /http/, /child_process/, /process\.env/, /Date\.now/, /new Date/, /Math\.random/, /fetch\(/]) assert.doesNotMatch(source, forbidden);
});
