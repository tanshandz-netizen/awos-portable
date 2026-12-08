import test from "node:test";
import assert from "node:assert/strict";
import { verifyProvenance, ProvenanceError, SCOPE_LADDER } from "../../core/v22-provenance.mjs";

const expected = { parentThreadId: "lead", providerInstanceId: "codex", model: "gpt-6-sol", runtimeMode: "auto-accept-edits" };
const own = () => ({ threadId: "own", parentThreadId: "lead", relationshipToParent: "subagent", createdBy: "agent", providerInstanceId: "codex", model: "gpt-6-sol", runtimeMode: "auto-accept-edits", title: "private unrelated title" });
const attempt = (limit, threads = []) => ({ limit, response: { currentThreadId: "own", threads } });
const verify = (...attempts) => verifyProvenance({ expected, attempts });
const isInvalid = (e) => e instanceof ProvenanceError && e.code === "INVALID_INPUT";

test("scope ladder is frozen", () => { assert.deepEqual(SCOPE_LADDER, [10, 25, 50]); assert.ok(Object.isFrozen(SCOPE_LADDER)); });
test("initial miss asks for limit 25", () => assert.deepEqual(verify(attempt(10)), { ok: false, code: "NEED_WIDER_SCOPE", next_limit: 25, thread_read_allowed: false }));
test("second miss asks for limit 50", () => assert.equal(verify(attempt(10), attempt(25)).next_limit, 50));
test("valid row at limit 10 is VERIFIED", () => { const r = verify(attempt(10, [own()])); assert.equal(r.code, "VERIFIED"); assert.equal(r.scope_limit_used, 10); assert.equal(r.attempts_used, 1); });
test("valid row after widening is VERIFIED at limit 25", () => { const r = verify(attempt(10), attempt(25, [own()])); assert.equal(r.code, "VERIFIED"); assert.equal(r.scope_limit_used, 25); assert.equal(r.attempts_used, 2); });
test("valid row at limit 50 is VERIFIED at limit 50", () => { const r = verify(attempt(10), attempt(25), attempt(50, [own()])); assert.equal(r.scope_limit_used, 50); assert.equal(r.attempts_used, 3); });
test("three misses stop and report", () => assert.deepEqual(verify(attempt(10), attempt(25), attempt(50)), { ok: false, code: "UNVERIFIED_STOP", action: "STOP_AND_REPORT", thread_read_allowed: false }));
test("duplicate own rows are ambiguous", () => assert.equal(verify(attempt(10, [own(), own()])).code, "UNVERIFIED_AMBIGUOUS"));
for (const [field, value] of [["parentThreadId", "other"], ["relationshipToParent", "fork"], ["createdBy", "user"], ["providerInstanceId", "other"], ["model", "other"], ["runtimeMode", "full-access"]]) {
  test(`mismatch in ${field} is identified`, () => {
    const r = verify(attempt(10, [{ ...own(), [field]: value }]));
    assert.deepEqual(r, { ok: false, code: "UNVERIFIED_MISMATCH", field, thread_read_allowed: false });
  });
}
test("earlier hit decides without consulting later matching row", () => {
  const r = verify(attempt(10, [{ ...own(), model: "wrong" }]), attempt(25, [own()]));
  assert.equal(r.code, "UNVERIFIED_MISMATCH"); assert.equal(r.field, "model");
});
test("later malformed response is not consulted after first hit", () => {
  const r = verify(attempt(10, [own()]), { limit: 25, response: { currentThreadId: "own", threads: [{ threadId: "own", messages: "private" }] } });
  assert.equal(r.code, "VERIFIED"); assert.equal(r.attempts_used, 1);
});
test("verified evidence includes only required own metadata", () => {
  const r = verify(attempt(10, [{ threadId: "other", title: "secret-other", contentless: "secret-other" }, own()]));
  assert.deepEqual(r.evidence, { own_thread_id: "own", parent_thread_id: "lead", relationship: "subagent", created_by: "agent", provider: "codex", model: "gpt-6-sol", runtime_mode: "auto-accept-edits" });
  assert.doesNotMatch(JSON.stringify(r), /secret-other|private unrelated title/);
});
for (const key of ["messages", "text", "items", "content", "activity"]) {
  test(`thread row ${key} body is rejected`, () => assert.throws(() => verify(attempt(10, [{ ...own(), [key]: "private" }])), isInvalid));
}
test("every decision forbids thread reads and carries no body key", () => {
  const results = [verify(attempt(10)), verify(attempt(10, [own()])), verify(attempt(10, [own(), own()])), verify(attempt(10, [{ ...own(), model: "bad" }])), verify(attempt(10), attempt(25), attempt(50))];
  for (const r of results) { assert.equal(r.thread_read_allowed, false); for (const key of ["messages", "text", "items", "content", "activity"]) assert.equal(Object.hasOwn(r, key), false); }
});
test("frozen input is not mutated and result is deterministic", () => {
  const row = Object.freeze(own()), response = Object.freeze({ currentThreadId: "own", threads: Object.freeze([row]) });
  const input = Object.freeze({ expected: Object.freeze({ ...expected }), attempts: Object.freeze([Object.freeze({ limit: 10, response })]) });
  assert.deepEqual(verifyProvenance(input), verifyProvenance(input));
});
for (const input of [null, {}, { expected, attempts: [] }, { expected, attempts: [attempt(25)] }, { expected, attempts: [attempt(10), attempt(50)] }, { expected, attempts: [attempt(10), attempt(25), attempt(50), attempt(50)] }, { expected, attempts: {} }, { expected, attempts: [attempt(10)], extra: true }, { expected: { ...expected, extra: true }, attempts: [attempt(10)] }, { expected: { ...expected, model: "" }, attempts: [attempt(10)] }]) {
  test("malformed provenance input is rejected", () => assert.throws(() => verifyProvenance(input), isInvalid));
}
test("unknown response top-level field is rejected", () => assert.throws(() => verifyProvenance({ expected, attempts: [{ limit: 10, response: { currentThreadId: "own", threads: [], extra: true } }] }), isInvalid));
test("missing current thread id is rejected", () => assert.throws(() => verify(attempt(10, [{ ...own(), threadId: "" }])), isInvalid));
