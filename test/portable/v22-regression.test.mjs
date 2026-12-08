import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyReceipt, canDispatch } from "../../core/v22-receipt.mjs";

const fixtures = { receipts: [
 { id: "P-1", status: "completed", summary: '{"value":1}', independent: { value: 1 }, executedModel: "gpt-6-luna", request: { model: "gpt-6-luna" }, expect: "ACCEPT" },
 { id: "P-2", status: "completed", summary: "", expect: "REJECT_NOT_ACHIEVED" },
 { id: "P-3", status: "failed", summary: "upstream 403", executedModel: "gpt-6-luna", expect: "FAILED_UPSTREAM_AUTH" },
 { id: "P-4", status: "interrupted", cancel: { requested: true, running_command_observed: true, residual_process_count: 0 }, expect: "CANCEL_VERIFIED" }
] };
const efforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
const providers = {
 providers: {
  codex: { provider_instance: "codex", role: "Worker", availability: "AVAILABLE_LIMITED", stability: "PARTIAL", auth: { state: "VERIFIED_AT_LAST_RUN", method: "UNKNOWN", validity: "UNKNOWN", cost_source: "UNKNOWN" }, models: {
   "gpt-6-luna": { reasoning: efforts.slice(0,5), default: "medium" },
   "gpt-6.2-sol": { reasoning: efforts, default: "medium" }
  }, cancel: { state: "VERIFIED", unverified: ["other providers", "upstream request termination", "billing stop"] } },
  example_gated: { provider_instance: "example_gated", role: "Worker", availability: "AVAILABLE_LIMITED", level: 0, required_for_v22: false, owner_release: { status: "RELEASED_SYNTHETIC", budget_cap_cny: 1, auto_topup: false }, models: { "example-model": { reasoning: ["low"] } } },
  example_disabled: { availability: "DISABLED" },
  example_coordinator: { dispatch_authority: false, spend_authority: false, scope_expansion_authority: false },
  example_lead: { role: "Lead", lead_runtime: { inherits_to_workers: false }, models: { "example-lead-model": { reasoning: ["low"] } } }
 }, cost_record: { unknown_is_not_zero: true, lead_inference_cost: "UNKNOWN", actual_token_or_balance_consumption: "UNAVAILABLE" }
};

test("P-1..P-4 receipts classify as a synthetic sample", () => {
  assert.equal(fixtures.receipts.length, 4);
  for (const r of fixtures.receipts) {
    assert.equal(classifyReceipt(r).verdict, r.expect, r.id);
  }
});

test("no receipt class triggers automatic redispatch", () => {
  for (const r of fixtures.receipts) assert.equal(classifyReceipt(r).autoRedispatch, false, r.id);
});

test("P-2: completed is not achieved", () => {
  const r = fixtures.receipts.find((x) => x.id === "P-2");
  assert.equal(r.status, "completed");
  assert.equal(classifyReceipt(r).verdict, "REJECT_NOT_ACHIEVED");
});

test("P-3: executedModel is populated on a failed request and is not evidence", () => {
  const r = fixtures.receipts.find((x) => x.id === "P-3");
  assert.equal(r.executedModel, "gpt-6-luna");
  const c = classifyReceipt(r);
  assert.equal(c.verdict, "FAILED_UPSTREAM_AUTH");
  assert.equal(c.executedModelIsEvidence, false);
  assert.match(c.retry, /OWNER_REAUTH/);
});

test("P-4: cancel is verified only in the synthetic scope", () => {
  const c = classifyReceipt(fixtures.receipts.find((x) => x.id === "P-4"));
  assert.equal(c.verdict, "CANCEL_VERIFIED");
  assert.deepEqual(c.unverified, ["other providers", "upstream request termination", "billing stop"]);
  const noProof = { status: "interrupted", cancel: { requested: true, running_command_observed: false, residual_process_count: 0 } };
  assert.equal(classifyReceipt(noProof).verdict, "CANCEL_UNCONFIRMED");
  const residual = { status: "interrupted", cancel: { requested: true, running_command_observed: true, residual_process_count: 1 } };
  assert.equal(classifyReceipt(residual).verdict, "CANCEL_UNCONFIRMED");
});

test("receipt edge cases: identity, independent check, unknown state", () => {
  const base = { status: "completed", summary: "{\"a\":1}", independent: { a: 1 }, request: { model: "gpt-6-luna" } };
  assert.equal(classifyReceipt({ ...base, executedModel: "gpt-6-luna" }).verdict, "ACCEPT");
  assert.equal(classifyReceipt({ ...base, executedModel: null }).verdict, "IDENTITY_UNKNOWN");
  assert.equal(classifyReceipt({ ...base, executedModel: "gpt-6-sol" }).verdict, "IDENTITY_MISMATCH");
  assert.equal(classifyReceipt({ ...base, executedModel: "gpt-6-luna", independent: { a: 2 } }).verdict, "REJECT_CHECK_FAILED");
  assert.equal(classifyReceipt({ status: "completed", summary: "  " }).verdict, "REJECT_NOT_ACHIEVED");
  assert.equal(classifyReceipt({ status: "completed", summary: "{\"error\":\"blocked\"}", executedModel: "x" }).verdict, "REJECT_BLOCKED");
  assert.equal(classifyReceipt({ status: "running" }).verdict, "STATE_UNKNOWN");
});

test("dispatch gate: explicit runtimeMode, no inherit, no full-access to workers", () => {
  const ok = { provider: "codex", model: "gpt-6-luna", reasoningEffort: "low", runtimeMode: "approval-required" };
  assert.equal(canDispatch(ok, providers).ok, true);
  assert.equal(canDispatch({ ...ok, runtimeMode: "auto-accept-edits" }, providers).ok, true);
  assert.equal(canDispatch({ ...ok, runtimeMode: undefined }, providers).ok, false);
  assert.match(canDispatch({ ...ok, runtimeMode: "inherit" }, providers).reason, /inherit/);
  assert.match(canDispatch({ ...ok, runtimeMode: "full-access" }, providers).reason, /full-access/);
});

test("dispatch gate: catalog values, stopped providers", () => {
  const luna = { provider: "codex", model: "gpt-6-luna", runtimeMode: "approval-required" };
  assert.equal(canDispatch({ ...luna, reasoningEffort: "xhigh" }, providers).ok, true);
  assert.equal(canDispatch({ ...luna, reasoningEffort: "ultra" }, providers).ok, false);
  assert.equal(canDispatch({ ...luna, model: "gpt-6.2-sol", reasoningEffort: "ultra" }, providers).ok, true);
  assert.equal(canDispatch({ ...luna, model: "gpt-9" }, providers).ok, false);
  // A stopped provider is still refused by the gate; the Owner release itself is recorded in providers.json.
  const gated = structuredClone(providers); gated.providers.example_gated.availability = "STOPPED_GATE";
  const ds = canDispatch({ provider: "example_gated", model: "example-model", runtimeMode: "approval-required" }, gated);
  assert.equal(ds.ok, false);
  assert.match(ds.reason, /STOPPED_GATE/);
  // Released state: the stop gate no longer blocks it (the model catalog check still applies).
  assert.doesNotMatch(canDispatch({ provider: "example_gated", model: "example-model", runtimeMode: "approval-required" }, providers).reason ?? "", /STOPPED_GATE/);
  assert.match(canDispatch({ provider: "example_disabled", model: "x", runtimeMode: "approval-required" }, providers).reason, /not recorded|DISABLED/);
  assert.equal(canDispatch({ provider: "example_lead", model: "example-lead-model", runtimeMode: "approval-required" }, providers).ok, false);
});

