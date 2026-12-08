// PKG-4 package tests: the shipped format/dispatch documents agree with the shipped code, the order template carries the
// two workflow guards (no directory argument to node --test; exercise the real program), and shipped text never uses the
// failing directory form. Synthetic data only. Package layout: test/portable/ -> ../../
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...p) => readFileSync(path.join(pkg, ...p), "utf8");
const ex = (f) => JSON.parse(read("examples", "synthetic-project", f));
const core = (n) => import(pathToFileURL(path.join(pkg, "core", n)).href);
const ctx = (over = {}) => ({ catalog: ex("catalog.json"), providers: ex("providers.json"), authorization: ex("authorization.json"), now: "2030-01-02T00:00:00Z", active_dispatches: 0, ledger_state: null, ...over });

test("PKG-4 FORMATS.md: the difficulty enum is routine/moderate/complex/hard and 'low' is rejected", async () => {
  const { route } = await core("v22-router.mjs");
  const doc = read("docs", "FORMATS.md");
  for (const d of ["routine", "moderate", "complex", "hard"]) { assert.ok(doc.includes(`\`${d}\``), d); assert.doesNotThrow(() => route({ ...ex("request.json"), difficulty: d }, ctx()), d); }
  assert.ok(doc.includes("`low` is rejected"));
  assert.throws(() => route({ ...ex("request.json"), difficulty: "low" }, ctx()), (e) => e.code === "INVALID_INPUT");
});

test("PKG-4 FORMATS.md: authorization validity is mandatory and the limit is exclusive", async () => {
  const { route } = await core("v22-router.mjs");
  const bad = ctx(); delete bad.authorization.valid_until_utc;
  assert.throws(() => route(ex("request.json"), bad), (e) => e.code === "INVALID_INPUT");
  assert.equal(route(ex("request.json"), ctx({ now: ex("authorization.json").valid_until_utc })).code, "AUTH_EXPIRED");
  assert.match(read("docs", "FORMATS.md"), /at exactly `valid_until_utc` the authorization is already expired/);
});

test("PKG-4 FORMATS.md: NO_FALLBACK behaviour matches the code (single-model catalog)", async () => {
  const { route } = await core("v22-router.mjs");
  const one = ex("catalog.json"); one.providers[0].models = one.providers[0].models.filter((m) => m.id === "gpt-6.2-luna");
  const refused = route(ex("request.json"), ctx({ catalog: one }));
  assert.equal(refused.ok, false); assert.equal(refused.code, "NO_FALLBACK");
  const allowed = route({ ...ex("request.json"), require_fallback: false }, ctx({ catalog: one }));
  assert.equal(allowed.ok, true); assert.equal(allowed.decision.fallback, null); assert.ok(allowed.decision.warnings.includes("NO_FALLBACK"));
  const doc = read("docs", "FORMATS.md"); assert.ok(doc.includes("NO_FALLBACK") && doc.includes("require_fallback: false"));
});

test("PKG-4 FORMATS.md: the basis input key order is strict and spec_sha256 is a 64-hex hash", async () => {
  const { createBasis } = await core("v22-basis.mjs");
  const good = { task_id: "AWOS-EXAMPLE-001", kind: "CODE_HIDDEN_TESTS", created_utc: "2030-01-02T00:00:00Z", spec_path: "order.md", spec_sha256: "a".repeat(64), items: [{ path: "hidden.test.mjs", sha256: "b".repeat(64) }], uses_worker_helpers: false };
  assert.doesNotThrow(() => createBasis(good));
  const swapped = { kind: good.kind, task_id: good.task_id, created_utc: good.created_utc, spec_path: good.spec_path, spec_sha256: good.spec_sha256, items: good.items, uses_worker_helpers: good.uses_worker_helpers };
  assert.throws(() => createBasis(swapped), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => createBasis({ ...good, spec_sha256: "xyz" }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => createBasis({ ...good, items: [{ sha256: "b".repeat(64), path: "hidden.test.mjs" }] }), (e) => e.code === "INVALID_INPUT");
  const doc = read("docs", "FORMATS.md");
  assert.ok(doc.includes("task_id, kind, created_utc, spec_path, spec_sha256, items, uses_worker_helpers"));
});

test("PKG-4 FORMATS.md: the parent record needs children and dispatch_accounting", async () => {
  const flow = await core("v22-flow.mjs");
  const doc = read("docs", "FORMATS.md");
  for (const k of ["authorization_id", "children", "dispatch_accounting", "authorized_objectives", "authorized_dispatch_attempts", "actual_dispatch_attempts"]) assert.ok(doc.includes(k), k);
  assert.ok(Array.isArray(flow.CONSISTENCY_CODES) || Object.isFrozen(flow.CONSISTENCY_CODES));
  for (const c of ["BASIS_SPEC_HASH_MISMATCH", "DISPATCH_ATTEMPTS_EXCEEDED", "ORDER_PATH_OUTSIDE_SCOPE"]) assert.ok(flow.CONSISTENCY_CODES.includes(c), c);
});

test("PKG-4 the order template guards against directory test commands and unexercised output", () => {
  const t = read("templates", "TASK_ORDER_TEMPLATE.md");
  assert.match(t, /never pass a directory to `node --test`/);
  assert.match(t, /real stdout, stderr and exit code/);
  assert.match(t, /heredoc/i);
  assert.match(t, /--observed-runtime-mode/);
  // Close-out R4-1: the order template states that no diagnostic result is a dispatch authorization (exact wording), and the checklist does not read a recheck success as a gate.
  assert.ok(t.includes("### Diagnostic results are not dispatch authorization"));
  assert.ok(t.includes("A successful diagnostic result, including exit code 0, ok: true, or DIAGNOSTIC_OK, does not establish or restore dispatch eligibility."));
  assert.ok(t.includes("Dispatch requires an explicitly successful delivery operation and completion of all mandatory final authorization, timing, binding, and runtime-mode checks."));
  assert.ok(t.includes("An uncertain, failed, or unconfirmed delivery must not proceed on the basis of a subsequent diagnostic result."));
  assert.ok(t.includes("When execution eligibility cannot be established, stop and reconcile the task before taking further action."));
  assert.match(t, /`deliver` returned `ok:true`/);
  assert.equal(/returned `DIAGNOSTIC_OK` immediately before the host call/.test(t), false);
  assert.ok(existsSync(path.join(pkg, "templates", "HANDOVER_RECORD_TEMPLATE.md")));
  const h = read("templates", "HANDOVER_RECORD_TEMPLATE.md");
  for (const s of ["## 1. Identity", "## 3. Reusable as is", "## 4. Must be rebuilt"]) assert.ok(h.includes(s), s);
});

test("PKG-4 shipped text and scripts never use the failing directory form of node --test", () => {
  const re = /node --test +[A-Za-z0-9_.][A-Za-z0-9_./-]*\/(?=[\s`'")]|$)/m;
  const files = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const f = path.join(d, n); if (n === "node_modules" || n === "test") continue; if (statSync(f).isDirectory()) walk(f); else if (/\.(md|json|template|txt)$/.test(n) || n === "SKILL.md") files.push(f); } };
  walk(pkg);
  assert.ok(files.length > 10);
  for (const f of files) { if (path.basename(f) === "MANIFEST.sha256.json") continue; assert.doesNotMatch(readFileSync(f, "utf8"), re, path.relative(pkg, f)); }
  assert.doesNotMatch(read("package.json"), re);
});

test("PKG-4 DISPATCH_GUIDE documents the permission gate, the deliver/dispatched gap and the preflight refresh", () => {
  const g = read("docs", "DISPATCH_GUIDE.md");
  for (const s of ["--observed-runtime-mode", "RUNTIME_MODE_DRIFT", "reserved", "STOPPED_UNCERTAIN", "valid_until_utc", "1800", "fresh `--as-of`", "Omit target.projectId", "t3_project_create", "capability_denied", "not a host lock"]) assert.ok(g.includes(s), s);
  const k = read("docs", "KNOWN_LIMITS.md");
  assert.match(k, /Permission drift cannot be prevented by the package/);
  // Close-out: R4-1 call pattern, R4-2 and O1/O5 disclosures, and the copyright decision.
  assert.ok(g.includes("Diagnostic results are not dispatch authorization"));
  assert.match(read("skills", "awos-routing", "SKILL.md"), /Continue to the host call only if `deliver` printed `ok:true`/);
  assert.match(k, /ends in `\.`[\s\S]*false `ORDER_HEADER_MISMATCH`/);
  assert.match(k, /`ledger dispatched` records what the Lead reports/);
  assert.match(k, /even `status` exits 4/);
  assert.match(k, /does not provide host-level filesystem isolation/);
  assert.ok(read("LICENSE").includes("Copyright (c) 2026 Zhoujun Ju"));
  assert.ok(read("NOTICE").includes("Copyright (c) 2026 Zhoujun Ju"));
  assert.ok(existsSync(path.join(pkg, "docs", "RELEASE_NOTES.md")));
});

test("PKG-4 the example ledger task carries a finite authorization validity", async () => {
  const { createTaskRecord } = await core("v22-ledger.mjs");
  const rec = createTaskRecord(ex("ledger-task.json"));
  assert.equal(rec.authorization_valid_until_utc, "2030-12-31T00:00:00Z");
});
