import test from "node:test";
import assert from "node:assert/strict";
import { T3_PROFILE, MANUAL_PROFILE, validateHostProfile, profileById, HostProfileError } from "../../core/v22-host-profile.mjs";
import { verifyProvenance } from "../../core/v22-provenance.mjs";
import { canDispatch } from "../../core/v22-receipt.mjs";

const providers = { providers: { codex: { provider_instance: "codex", role: "Worker", availability: "AVAILABLE_LIMITED", models: { m1: { reasoning: ["low"] } } } } };
const expected = { parentThreadId: "p", providerInstanceId: "codex", model: "m1", runtimeMode: "auto-accept-edits" };
const row = { threadId: "c", parentThreadId: "p", relationshipToParent: "subagent", createdBy: "agent", providerInstanceId: "codex", model: "m1", runtimeMode: "auto-accept-edits" };
const attempt = (limit, threads) => ({ limit, response: { currentThreadId: "c", threads } });

test("default profile is T3 and is frozen", () => {
  assert.equal(T3_PROFILE.profile_id, "host-t3");
  assert.ok(Object.isFrozen(T3_PROFILE) && Object.isFrozen(T3_PROFILE.runtime_modes.worker_allowed));
  assert.equal(profileById("t3"), T3_PROFILE);
  assert.throws(() => profileById("nope"), HostProfileError);
});

test("T3 provenance still verifies with the default profile and with an explicit one", () => {
  const input = { expected, attempts: [attempt(10, [row])] };
  assert.equal(verifyProvenance(input).code, "VERIFIED");
  assert.deepEqual(verifyProvenance(input), verifyProvenance(input, T3_PROFILE));
});

test("manual profile reports UNAVAILABLE and never VERIFIED, even for a perfect-looking response", () => {
  const r = verifyProvenance({ expected, attempts: [attempt(10, [row])] }, MANUAL_PROFILE);
  assert.equal(r.ok, false);
  assert.equal(r.code, "UNAVAILABLE");
  assert.equal(r.thread_read_allowed, false);
  assert.match(r.reason, /UNAVAILABLE/);
});

test("a custom field map is honoured and the T3 names are then rejected", () => {
  const custom = structuredClone(T3_PROFILE);
  custom.profile_id = "host-x";
  custom.provenance.field_map = { thread_id: "id", parent_thread_id: "parent", provider: "prov", model: "mdl", runtime_mode: "mode", relationship: "rel", created_by: "by" };
  const ex = { parent: "p", prov: "codex", mdl: "m1", mode: "auto-accept-edits" };
  const rx = { id: "c", parent: "p", rel: "subagent", by: "agent", prov: "codex", mdl: "m1", mode: "auto-accept-edits" };
  assert.equal(verifyProvenance({ expected: ex, attempts: [attempt(10, [rx])] }, custom).code, "VERIFIED");
  assert.throws(() => verifyProvenance({ expected, attempts: [attempt(10, [row])] }, custom), /invalid provenance input/);
});

test("invalid profiles are rejected", () => {
  for (const mutate of [
    (p) => { p.schema = "x"; }, (p) => { p.kind = "weird"; }, (p) => { delete p.provenance.field_map.model; },
    (p) => { p.runtime_modes.worker_allowed = []; }, (p) => { p.runtime_modes.worker_allowed.push("inherit"); },
    (p) => { p.provenance.available = "yes"; },
  ]) {
    const p = structuredClone(T3_PROFILE); mutate(p);
    assert.throws(() => validateHostProfile(p), HostProfileError);
  }
  assert.throws(() => verifyProvenance({ expected, attempts: [] }, { schema: "x" }), /invalid provenance input/);
});

test("canDispatch uses the profile runtime-mode set and keeps inherit/full-access forbidden", () => {
  const req = (runtimeMode) => ({ provider: "codex", model: "m1", reasoningEffort: "low", runtimeMode });
  assert.equal(canDispatch(req("auto-accept-edits"), providers).ok, true);
  assert.equal(canDispatch(req("inherit"), providers).reason, "inherit is forbidden");
  assert.equal(canDispatch(req("full-access"), providers).reason, "full-access exception does not pass to workers");
  assert.match(canDispatch(req("bogus"), providers).reason, /unknown runtimeMode/);
  assert.equal(canDispatch({ ...req("x"), runtimeMode: undefined }, providers).reason, "runtimeMode must be explicit");
  const narrow = structuredClone(T3_PROFILE); narrow.runtime_modes.worker_allowed = ["approval-required"];
  assert.match(canDispatch(req("auto-accept-edits"), providers, narrow).reason, /unknown runtimeMode/);
  assert.equal(canDispatch(req("approval-required"), providers, MANUAL_PROFILE).ok, true);
});
