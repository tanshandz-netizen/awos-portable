import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { verifyPreflightRecord, effectiveAuthorizationExpiry, authorizationExpired } from "../../core/v22-flow.mjs";
import { createTaskRecord, writeTaskRecord, loadState, confirmDelivery, verifyDeliveryConfirmation, checkDispatchAllowed, persistTransition, recoverTask, migrateHistory, trustedSystemNowUtc, LedgerError, isValidUtcTimestamp, RUNTIME_MODES } from "../../core/v22-ledger.mjs";

const commands = ["create", "status", "check-dispatch", "deliver", "dispatched", "receipt", "verdict", "uncertain", "cancel-requested", "cancelled", "reconcile", "recover", "migrate-history", "withdraw", "recheck"];
const defaultBase = path.join(process.cwd(), ".awos", "state", "communication") + path.sep; // package rewrite: state relative to the current directory (the project root), not to the repo
const commandOptions = {
  create: ["input"], status: ["task", "attempt"], "check-dispatch": ["task", "attempt"],
  deliver: ["task", "attempt", "expected-version", "preflight", "observed-runtime-mode", "router-authorization-file"], dispatched: ["task", "attempt", "expected-version", "run-id", "host-task-id", "child-thread-id"],
  receipt: ["task", "attempt", "expected-version", "receipt-sha256"], verdict: ["task", "attempt", "expected-version", "accepted", "rejected", "review-sha256"],
  uncertain: ["task", "attempt", "expected-version", "reason"], "cancel-requested": ["task", "attempt", "expected-version"],
  cancelled: ["task", "attempt", "expected-version", "confirmed"], reconcile: ["task", "attempt", "expected-version", "receipt-sha256"], recover: ["task", "attempt"], "migrate-history": ["task", "attempt", "confirm-no-prior-dispatch"],
  withdraw: ["task", "attempt", "expected-version", "reason"], recheck: ["task", "attempt", "router-authorization-file", "observed-runtime-mode", "preflight"],
};
const flags = new Set(["accepted", "rejected", "confirmed", "confirm-no-prior-dispatch"]);
// Same naming as the ledger library: attempt 1 keeps the historical names, attempt N>1 uses a .attempt-N suffix.
const suffix = (attempt, name, ext) => attempt === 1 ? `${name}.${ext}` : `${name}.attempt-${attempt}.${ext}`;
function usage(message) { throw new LedgerError("USAGE", message); }
function positive(value, name) {
  const n = Number(value);
  if (!/^[1-9]\d*$/.test(String(value ?? "")) || !Number.isSafeInteger(n)) usage(`${name} must be a positive integer`);
  return n;
}
function parse(args) {
  const command = args[0];
  if (command === "--help") {
    if (args.length === 1 || (args.length === 3 && args[1] === "--base" && path.isAbsolute(args[2]))) return { command: "help", opts: {} };
    usage("unknown help option");
  }
  if (!commands.includes(command)) usage("unknown command");
  const opts = {};
  const allowed = new Set(["base", "now", ...commandOptions[command]]);
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith("--") || !allowed.has(arg.slice(2))) usage("unknown option");
    const name = arg.slice(2);
    if (Object.hasOwn(opts, name)) usage("duplicate option");
    if (flags.has(name)) { opts[name] = true; continue; }
    if (i + 1 >= args.length || args[i + 1].startsWith("--")) usage("missing option value");
    opts[name] = args[++i];
  }
  opts.base ??= defaultBase;
  if (!path.isAbsolute(opts.base)) usage("--base must be an absolute path");
  if (opts.now !== undefined && !isValidUtcTimestamp(opts.now)) usage("--now must be a strict UTC timestamp");
  // PKG-5 Phase C (D2): a real dispatch uses the system clock only. --now stays for simulation and history replay on read paths, never for deliver.
  if (command === "deliver" && opts.now !== undefined) usage("--now is not accepted by deliver: formal delivery uses the system clock");
  if (command === "create") {
    if (!opts.input || !path.isAbsolute(opts.input)) usage("--input must be an absolute JSON file path");
  } else {
    if (!opts.task || !/^AWOS-[A-Za-z0-9._-]+$/.test(opts.task) || opts.task.includes("..") || opts.task.endsWith(".") || opts.task.length > 100) usage("--task is invalid");
    opts.attempt = positive(opts.attempt ?? "1", "--attempt");
    if (opts.attempt > 9) usage("--attempt must be at most 9");
  }
  if (["deliver", "dispatched", "receipt", "verdict", "uncertain", "cancel-requested", "cancelled", "reconcile", "withdraw"].includes(command)) {
    if (opts["expected-version"] === undefined) usage("--expected-version is required");
    opts.expectedVersion = positive(opts["expected-version"], "--expected-version");
  }
  for (const name of ({ deliver: ["observed-runtime-mode", "router-authorization-file"], dispatched: ["run-id", "host-task-id", "child-thread-id"], receipt: ["receipt-sha256"], verdict: ["review-sha256"], uncertain: ["reason"], reconcile: ["receipt-sha256"], withdraw: ["reason"], recheck: ["observed-runtime-mode", "router-authorization-file"] }[command] ?? [])) if (!opts[name]) usage(`--${name} is required`);
  if (command === "recheck" && opts.now !== undefined) usage("--now is not accepted by recheck: it uses the system clock");
  if (command === "verdict" && Boolean(opts.accepted) === Boolean(opts.rejected)) usage("specify exactly one of --accepted or --rejected");
  if (command === "cancelled" && !opts.confirmed) usage("--confirmed is required");
  return { command, opts };
}

// PKG-5 Round 4 (R3-1): recheck is DIAGNOSTIC ONLY (DISPATCH_QUALIFICATION = false). Its success code is DIAGNOSTIC_OK, never a dispatch permission: the only thing that qualifies a dispatch is
// a `deliver` that returned ok:true (the reservation persisted and confirmed). The final pre-host check KEEPS ITS VETO: any refusal below (expired or changed authorization, runtime mode drift,
// missing or mismatching confirmation) means do not call the host. A success only says that no veto was found at checked_utc; it can never re-grant qualification after an UNCERTAIN, failed
// or unconfirmed delivery (those leave the ledger STOPPED_UNCERTAIN or DELIVERING without a valid confirmation, and recheck then refuses).
// PKG-5 Round 2 (D1-b): the LAST check, run immediately before the host call (read-only; it changes nothing). It re-reads the authorization files, re-judges the effective
// expiry at the system clock and compares them with what the reservation was bound to. The host call itself happens outside this CLI, so a gap after this check remains.
async function recheck(base, task, attempt, o) {
  if (!RUNTIME_MODES.includes(o["observed-runtime-mode"])) return { ok: false, code: "RUNTIME_MODE_DRIFT", message: `observed Lead runtimeMode ${JSON.stringify(String(o["observed-runtime-mode"]).slice(0, 40))} is not an allowed mode (${RUNTIME_MODES.join(", ")}); do not dispatch` };
  const now = trustedSystemNowUtc();
  const state = await loadState(base, task, attempt, { now });
  const entry = state.history.findLast((h) => h.to === "DELIVERING");
  if (state.status !== "DELIVERING" || !entry) return { ok: false, code: "RECHECK_NOT_APPLICABLE", message: `recheck applies only between deliver and dispatched (the ledger is ${state.status}); do not call the host`, status: state.status, version: state.version };
  // PKG-5 Round 3 (D9): recheck verifies only a reservation that deliver itself completed and confirmed; it never re-creates eligibility from DELIVERING state.
  let proof;
  if (o.preflight !== undefined) {
    // Optional diagnostic input: the live preflight record, hashed exactly as deliver hashed it (utf8 text). Unreadable means the binding could not be verified: refuse (veto), never imply a match.
    try { proof = { preflight_sha256: createHash("sha256").update(await readFile(o.preflight, "utf8")).digest("hex") }; }
    catch { return { ok: false, code: "PREFLIGHT_INVALID", message: "the supplied preflight record cannot be read, so the delivery binding is NOT_VERIFIED; do not dispatch", preflight_binding: "NOT_VERIFIED", diagnostic_only: true, dispatch_qualification: false, status: state.status, version: state.version }; }
  }
  const confirmed = await verifyDeliveryConfirmation(base, task, attempt, state, {}, proof);
  if (!confirmed.ok && confirmed.preflight_binding === "MISMATCH") return { ok: false, code: "PREFLIGHT_BINDING_MISMATCH", message: `${confirmed.reason}; do not dispatch`, preflight_binding: "MISMATCH", diagnostic_only: true, dispatch_qualification: false, status: state.status, version: state.version };
  if (!confirmed.ok) return { ok: false, code: "DELIVERY_NOT_CONFIRMED", message: `${confirmed.reason}; do not dispatch (the reservation stays consumed: record it with \`ledger uncertain\` or \`ledger recover\`)`, status: state.status, version: state.version };
  const bound = entry.evidence ?? {};
  let routerBytes, routerJson, childBytes;
  try { routerBytes = await readFile(o["router-authorization-file"]); routerJson = JSON.parse(routerBytes.toString("utf8")); } catch { return { ok: false, code: "AUTH_INVALID", message: "router authorization cannot be read or is not JSON; do not dispatch" }; }
  try { childBytes = await readFile(path.join(base, task, suffix(attempt, "authorization", "json"))); } catch { return { ok: false, code: "AUTH_INVALID", message: "child authorization cannot be read; do not dispatch" }; }
  const effective = effectiveAuthorizationExpiry({ router_valid_until_utc: routerJson?.valid_until_utc, ledger_valid_until_utc: state.authorization_valid_until_utc });
  if (!effective.ok) return { ok: false, code: "AUTH_INVALID", message: `${effective.message}; do not dispatch`, source: effective.source };
  if (authorizationExpired(effective.effective_valid_until_utc, now)) return { ok: false, code: "AUTH_EXPIRED", message: "the effective authorization expiry has passed; do not dispatch (the reservation stays consumed: record it with `ledger uncertain`)", effective_valid_until_utc: effective.effective_valid_until_utc, checked_utc: now };
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  if (bound.router_authorization_sha256 !== sha(routerBytes) || bound.child_authorization_sha256 !== sha(childBytes) || bound.effective_valid_until_utc !== effective.effective_valid_until_utc) return { ok: false, code: "AUTHORIZATION_CHANGED", message: "an authorization changed after the reservation was bound; do not dispatch (record the reservation with `ledger uncertain`)", checked_utc: now };
  return { ok: true, code: "DIAGNOSTIC_OK", diagnostic_only: true, dispatch_qualification: false, preflight_binding: confirmed.preflight_binding, task_id: task, attempt, status: state.status, version: state.version, checked_utc: now, effective_valid_until_utc: effective.effective_valid_until_utc, note: "diagnostic only: no veto was found at checked_utc. This is NOT a dispatch permission; only a deliver that returned ok:true qualifies a dispatch. The host call happens outside the ledger and a gap after this check remains" };
}
async function run(command, o) {
  if (command === "help") return { ok: true, commands };
  const { base, task, attempt, expectedVersion } = o;
  const clock = o.now === undefined ? {} : { now: o.now };
  if (command === "create") {
    let inputText;
    try { inputText = await readFile(o.input, "utf8"); }
    catch (error) {
      const code = typeof error?.code === "string" && /^E[A-Z0-9]+$/.test(error.code) ? error.code : "UNKNOWN";
      throw new LedgerError("IO_ERROR", `input: filesystem error ${code}`, { category: "IO", fs_code: code, op: "input" });
    }
    let input;
    try { input = JSON.parse(inputText); } catch { throw new LedgerError("INVALID_INPUT", "input: invalid JSON"); }
    const record = createTaskRecord(input);
    const result = await writeTaskRecord(base, record);
    return { ok: true, result: result.result, task_id: record.task_id, attempt: record.attempt, status: record.status, path: result.path, task_spec_sha256: record.task_spec_sha256, payload_sha256: record.payload_sha256, version: 1, ...(result.durability ? { durability: result.durability } : {}) };
  }
  if (command === "status") {
    const record = await loadState(base, task, attempt);
    return { ok: true, task_id: record.task_id, attempt: record.attempt, status: record.status, version: record.version, dispatch_count: record.dispatch_count, tip_sha256: record.tip_sha256, ...(record.history_unverified ? { history_unverified: true } : {}) };
  }
  if (command === "check-dispatch") {
    const result = await checkDispatchAllowed(base, task, attempt, clock);
    // D2: with --now this is a simulation. It is labelled and never a dispatch qualification; deliver re-judges everything at the system time.
    return { ok: result.ok, ...result, ...(o.now === undefined ? {} : { simulated_clock: true, dispatch_qualification: false, note: "simulated time only; deliver uses the system clock and judges every authorization again" }) };
  }
  if (command === "migrate-history") return { ok: true, task_id: task, attempt, ...(await migrateHistory(base, task, attempt, { confirmedNoPriorDispatch: o["confirm-no-prior-dispatch"] === true })) };
  if (command === "recover") return { ok: true, task_id: task, attempt, ...(await recoverTask(base, task, attempt, clock)) };
  let preflightSha, deliverEvidence = {}, runClock = clock, judgeDeliver = null;
  if (command === "recheck") return await recheck(base, task, attempt, o);
  if (command === "deliver") {
    // PKG-4 (item 1): the Lead must pass the runtimeMode it just read from the host thread list. A value outside the allowed modes (for example full-access) stops delivery.
    // This is a Lead-process check on a value the Lead reports; the package cannot read host metadata and cannot lock the host mode.
    if (!RUNTIME_MODES.includes(o["observed-runtime-mode"])) return { ok: false, code: "RUNTIME_MODE_DRIFT", message: `observed Lead runtimeMode ${JSON.stringify(String(o["observed-runtime-mode"]).slice(0, 40))} is not an allowed mode (${RUNTIME_MODES.join(", ")}); stop, report the drift to the coordinator, and do not dispatch` };
    // PKG-5 Phase C (D2) + Round 2 (D1-b): a real delivery uses the system clock only, and time is judged again at EVERY commit point, not once at the start:
    //   1 preliminary check at the start; 2 after all blocking reads and validations; 3 immediately before the reservation is persisted; 4 after it is persisted, before a
    //   dispatchable result is returned. (The last check, right before the host call, is `ledger recheck`; the host call itself happens outside this CLI.)
    const startNow = trustedSystemNowUtc();
    runClock = { now: startNow };
    const checked = await checkDispatchAllowed(base, task, attempt, runClock);
    if (!checked.ok) return { ok: false, code: checked.code, message: checked.reason, version: checked.version, status: checked.status };
    // P4-B (R1-F01): a valid, current preflight record bound to this task, ledger version and order is mandatory before DELIVERING.
    // This is a Lead-process check in the ledger CLI, not a host-level interlock: a caller that does not use this CLI is not stopped.
    if (o.preflight === undefined) return { ok: false, code: "PREFLIGHT_REQUIRED", message: "deliver requires --preflight <absolute path of a preflight record>", version: checked.version, status: checked.status };
    let text;
    try { text = await readFile(o.preflight, "utf8"); }
    catch { return { ok: false, code: "PREFLIGHT_INVALID", message: "preflight record cannot be read", reasons: ["UNREADABLE"], version: checked.version, status: checked.status }; }
    let parsed;
    try { parsed = JSON.parse(text); } catch { return { ok: false, code: "PREFLIGHT_INVALID", message: "preflight record is not JSON", reasons: ["NOT_JSON"], version: checked.version, status: checked.status }; }
    const rec = parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.record && typeof parsed.record === "object" ? parsed.record : parsed;
    const state = await loadState(base, task, attempt, runClock);
    // PKG-5 Phase C (D1) + Round 2 (D1-a): every required authorization is judged again from the files as they are NOW, each read ONCE as raw bytes; the router file is parsed
    // and hashed from that one snapshot. The effective limit is the earliest of the router authorization and the ledger task authorization; neither can extend the other.
    const authFail = (code, message, extra = {}) => ({ ok: false, code, message, version: checked.version, status: checked.status, ...extra });
    let routerBytes, routerJson;
    try { routerBytes = await readFile(o["router-authorization-file"]); } catch { return authFail("AUTH_INVALID", "router authorization cannot be read"); }
    try { routerJson = JSON.parse(routerBytes.toString("utf8")); } catch { return authFail("AUTH_INVALID", "router authorization is not JSON"); }
    let childBytes;
    try { childBytes = await readFile(path.join(base, task, suffix(attempt, "authorization", "json"))); } catch { return authFail("AUTH_INVALID", "child authorization for this attempt cannot be read"); }
    const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const bound = { router_authorization_sha256: sha(routerBytes), child_authorization_sha256: sha(childBytes) };
    // One judgement used at every checkpoint, with the instant passed in.
    judgeDeliver = (now) => {
      const effective = effectiveAuthorizationExpiry({ router_valid_until_utc: routerJson?.valid_until_utc, ledger_valid_until_utc: state.authorization_valid_until_utc });
      if (!effective.ok) return authFail("AUTH_INVALID", effective.message, { source: effective.source });
      if (authorizationExpired(effective.effective_valid_until_utc, now)) return authFail("AUTH_EXPIRED", "the effective authorization expiry (earliest of router and ledger) has passed", { limited_by: effective.limited_by, effective_valid_until_utc: effective.effective_valid_until_utc, checked_utc: now });
      const verdict = verifyPreflightRecord(rec, { task_id: task, attempt, ledger_version: expectedVersion, task_spec_sha256: state.task_spec_sha256, payload_sha256: state.payload_sha256, now, ...bound, effective_valid_until_utc: effective.effective_valid_until_utc });
      if (!verdict.ok) return { ok: false, code: "PREFLIGHT_INVALID", message: "preflight record does not satisfy the delivery gate", reasons: verdict.reasons, version: checked.version, status: checked.status, checked_utc: now, ...(verdict.reasons.includes("STALE") ? { hint: "The preflight record is older than the 1800 s limit. Re-run the flow preflight with a fresh --as-of, then deliver again with the same --expected-version. The limit is not relaxed." } : {}), ...(verdict.reasons.some((r) => ["ROUTER_AUTHORIZATION_CHANGED", "CHILD_AUTHORIZATION_CHANGED", "EFFECTIVE_EXPIRY_CHANGED"].includes(r)) ? { hint: "An authorization changed after the preflight. Re-run the flow preflight against the current authorization files." } : {}) };
      deliverEvidence = { ...bound, effective_valid_until_utc: effective.effective_valid_until_utc };
      return null;
    };
    const afterReads = trustedSystemNowUtc(); // checkpoint 2: after every blocking read and validation
    const refused = judgeDeliver(afterReads);
    if (refused) return refused;
    preflightSha = createHash("sha256").update(text).digest("hex");
  }
  const transitions = {
    deliver: ["DELIVERING", { observed_runtime_mode: o["observed-runtime-mode"], ...deliverEvidence }],
    dispatched: ["DISPATCHED", { run_id: o["run-id"], host_task_id: o["host-task-id"], child_thread_id: o["child-thread-id"] }],
    receipt: ["RECEIPT_RECORDED", { receipt_sha256: o["receipt-sha256"] }],
    verdict: [o.accepted ? "ACCEPTED" : "REJECTED", { review_sha256: o["review-sha256"] }],
    uncertain: ["STOPPED_UNCERTAIN", { reason: o.reason }],
    "cancel-requested": ["CANCEL_REQUESTED", {}],
    cancelled: ["CANCELLED", { cancel_confirmed: true }],
    reconcile: ["RECEIPT_RECORDED", { receipt_sha256: o["receipt-sha256"], reconciled: true }],
    withdraw: ["CANCELLED", { withdrawn: true, reason: o.reason }],
  };
  const [next, evidence] = transitions[command];
  if (command === "deliver") {
    const beforePersist = trustedSystemNowUtc(); // checkpoint 3: immediately before the reservation is persisted
    const refused = judgeDeliver(beforePersist);
    if (refused) return refused;
    runClock = { now: beforePersist };
    evidence.router_authorization_sha256 = deliverEvidence.router_authorization_sha256; evidence.child_authorization_sha256 = deliverEvidence.child_authorization_sha256; evidence.effective_valid_until_utc = deliverEvidence.effective_valid_until_utc;
  }
  const result = await persistTransition(base, task, attempt, expectedVersion, next, evidence, runClock);
  if (command === "deliver") {
    const afterPersist = trustedSystemNowUtc(); // checkpoint 4: after persisting, before any dispatchable result is returned
    const late = judgeDeliver(afterPersist);
    if (late) {
      // The reservation IS persisted (count kept, never reset). It must not be reported as dispatchable: move it to the conservative state the state machine allows. If even that fails, say UNCERTAIN.
      try {
        const stopped = await persistTransition(base, task, attempt, result.version, "STOPPED_UNCERTAIN", { reason: `authorization or preflight validity ended while the reservation was being persisted (${late.code}); the reservation is kept and not dispatchable`, expired_during_delivery: true, checked_utc: afterPersist }, { now: afterPersist });
        return { ok: false, code: "EXPIRED_DURING_DELIVERY", message: `${late.code}: validity ended while the reservation was being persisted; it is recorded as STOPPED_UNCERTAIN (count kept). Do NOT dispatch.`, task_id: task, attempt, version: stopped.version, status: stopped.record.status, dispatch_count: stopped.record.dispatch_count, caused_by: late.code };
      } catch {
        return { ok: false, code: "UNCERTAIN", message: "validity ended while the reservation was being persisted and the conservative state update failed; the ledger shows DELIVERING (blocks every further execution). Do NOT dispatch; run `ledger recover`.", task_id: task, attempt, version: result.version, status: "DELIVERING", caused_by: late.code };
      }
    }
  }
  if (command === "deliver") {
    // PKG-5 Round 3 (D9): the reservation is "validly established" only when the confirmation is on disk. If it cannot be written the delivery is UNCERTAIN, never dispatchable.
    try { await confirmDelivery(base, task, attempt, result.version, { preflight_sha256: preflightSha }); }
    catch (error) {
      // PKG-5 Round 4 (R3-1): a confirmation error (including a directory-sync failure AFTER the file was published) is recorded conservatively: the ledger leaves DELIVERING, so no later
      // diagnostic can look like a clean delivery. The consumed count is kept, never reset. If even that write fails the ledger keeps DELIVERING and the result says UNCERTAIN.
      const why = error?.code ?? "error";
      try {
        const stopped = await persistTransition(base, task, attempt, result.version, "STOPPED_UNCERTAIN", { reason: `the delivery confirmation could not be completed (${why}); the reservation is kept and not dispatchable`, confirmation_failed: true, checked_utc: trustedSystemNowUtc() }, { now: trustedSystemNowUtc() });
        return { ok: false, code: "UNCERTAIN", message: `the reservation was persisted but its delivery confirmation could not be completed (${why}); it is recorded as STOPPED_UNCERTAIN (count kept). Do NOT dispatch.`, task_id: task, attempt, version: stopped.version, status: stopped.record.status, dispatch_count: stopped.record.dispatch_count, caused_by: "CONFIRMATION_FAILED" };
      } catch {
        return { ok: false, code: "UNCERTAIN", message: `the reservation was persisted but its delivery confirmation could not be completed (${why}) and the conservative state update failed; the ledger shows DELIVERING (blocks every further execution). Do NOT dispatch; run \`ledger recover\`.`, task_id: task, attempt, version: result.version, status: "DELIVERING", caused_by: "CONFIRMATION_FAILED" };
      }
    }
  }
  return { ok: true, result: result.result, task_id: task, attempt, version: result.version, status: result.record.status, ...(result.durability ? { durability: result.durability } : {}), ...(preflightSha ? { preflight_sha256: preflightSha } : {}) };
}

function exitFor(code) {
  if (["USAGE", "INVALID_INPUT"].includes(code)) return 2;
  if (["CORRUPT", "HASH_MISMATCH", "NOT_FOUND", "HISTORY_UNVERIFIED", "HISTORY_BLOCKED"].includes(code)) return 4;
  if (code === "IO_ERROR") return 5;
  if (["PREFLIGHT_REQUIRED", "PREFLIGHT_INVALID", "ILLEGAL_TRANSITION", "VERSION_CONFLICT", "AUTH_EXPIRED", "AUTH_INVALID", "RUNTIME_MODE_DRIFT", "CLOCK_UNTRUSTED", "REPLACEMENT_BLOCKED", "EXPIRED_DURING_DELIVERY", "AUTHORIZATION_CHANGED", "DELIVERY_NOT_CONFIRMED", "PREFLIGHT_BINDING_MISMATCH", "RECHECK_NOT_APPLICABLE", "DISPATCH_LIMIT", "RECEIPT_CONFLICT", "VERDICT_CONFLICT", "CONFLICT", "UNCERTAIN", "ALREADY_DISPATCHED"].includes(code)) return 3;
  return 1;
}

try {
  const { command, opts } = parse(process.argv.slice(2));
  const output = await run(command, opts);
  process.stdout.write(`${JSON.stringify(output)}\n`);
  if (!output.ok) process.exitCode = exitFor(output.code);
} catch (error) {
  const code = error instanceof LedgerError ? error.code : "UNEXPECTED";
  process.stdout.write(`${JSON.stringify({ ok: false, code, message: error instanceof LedgerError ? error.message : "unexpected error", ...(error instanceof LedgerError && error.detail !== undefined ? { detail: error.detail } : {}) })}\n`);
  process.exitCode = exitFor(code);
}
