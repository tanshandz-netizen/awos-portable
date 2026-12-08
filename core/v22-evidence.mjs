export class EvidenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EvidenceError";
    this.code = code;
  }
}

const invalid = (message) => { throw new EvidenceError("INVALID_INPUT", message); };
const HASH = /^[0-9a-f]{64}$/;
const LIMITS = "The ledger is local duplicate prevention, not host-level exactly-once; clientRequestId server dedup stays UNKNOWN; executedModel is host-reported auxiliary evidence; usage UNAVAILABLE, never recorded as 0.";

function object(value, keys, field) {
  if (value === null || typeof value !== "object" || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid(`${field} must be a plain object`);
  const actual = Reflect.ownKeys(value);
  if (actual.some((key) => typeof key !== "string") || actual.length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) invalid(`${field} has missing or unknown keys`);
  for (const key of actual) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d.enumerable || !Object.hasOwn(d, "value")) invalid(`${field}.${key} must be a data property`);
  }
}
function str(value, field, min = 1, max = Infinity) {
  if (typeof value !== "string" || value.length < min || value.length > max) invalid(`${field} must be a string of length ${min}..${max}`);
}
function int(value, field, min, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isInteger(value) || value < min || value > max) invalid(`${field} must be an integer in range`);
}
function hash(value, field) {
  if (typeof value !== "string" || !HASH.test(value)) invalid(`${field} must be a lowercase SHA-256 hash`);
}
function utcMillis(value, field) {
  str(value, field);
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$/.exec(value);
  if (!m) invalid(`${field} must be a UTC ISO timestamp with milliseconds`);
  const [y, mo, d, h, mi, s, ms] = m.slice(1).map(Number);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > monthDays[mo - 1] || h > 23 || mi > 59 || s > 59) invalid(`${field} is not a valid UTC timestamp`);
  // Howard Hinnant's days-from-civil calculation, using only integer arithmetic.
  const yy = y - (mo <= 2 ? 1 : 0);
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = mo + (mo > 2 ? -3 : 9);
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe;
  return (((days * 24 + h) * 60 + mi) * 60 + s) * 1000 + ms;
}

export function buildDispatchEvidence(input) {
  try { return build(input); }
  catch (error) {
    if (error instanceof EvidenceError) throw error;
    throw new EvidenceError("INVALID_INPUT", "input is invalid");
  }
}

function build(input) {
  object(input, ["ledger_state", "steps", "receipt_sha256", "review_sha256", "host_ids", "router_live_run", "timing", "deliverable_sha256_final", "retry_statistics"], "input");
  const ls = input.ledger_state;
  object(ls, ["task_id", "attempt", "status", "version", "dispatch_count", "tip_sha256"], "ledger_state");
  str(ls.task_id, "ledger_state.task_id");
  if (!/^AWOS-[A-Za-z0-9._-]+$/.test(ls.task_id)) invalid("ledger_state.task_id is invalid");
  int(ls.attempt, "ledger_state.attempt", 1, 9);
  str(ls.status, "ledger_state.status");
  int(ls.version, "ledger_state.version", 1);
  int(ls.dispatch_count, "ledger_state.dispatch_count", 0);
  hash(ls.tip_sha256, "ledger_state.tip_sha256");
  hash(input.receipt_sha256, "receipt_sha256"); hash(input.review_sha256, "review_sha256");

  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 20) invalid("steps must contain 1..20 items");
  const stepKeys = Reflect.ownKeys(input.steps);
  if (stepKeys.length !== input.steps.length + 1 || stepKeys.some((key) => key !== "length" && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= input.steps.length))) invalid("steps must be a dense array without extra keys");
  let receiptSeen = 0, verdictSeen = 0;
  const ledger = input.steps.map((step, i) => {
    object(step, ["command", "result"], `steps[${i}]`);
    str(step.command, `steps[${i}].command`, 1, 80); str(step.result, `steps[${i}].result`, 1, 300);
    if (step.command.startsWith("receipt")) receiptSeen++;
    if (step.command.startsWith("verdict")) verdictSeen++;
    const row = { step: i + 1, command: step.command, result: step.result };
    if (step.command.startsWith("receipt")) row.receipt_sha256 = input.receipt_sha256;
    if (step.command.startsWith("verdict")) row.review_sha256 = input.review_sha256;
    return row;
  });
  if (receiptSeen > 1 || verdictSeen > 1) invalid("steps may contain only one receipt and one verdict step");
  if (receiptSeen !== 1 || verdictSeen !== 1) throw new EvidenceError("HASH_MISMATCH", "receipt and verdict hashes must be attached to steps");
  ledger.push({ step: ledger.length + 1, command: "status", result: `${ls.status} version ${ls.version} dispatch_count ${ls.dispatch_count}`, tip_sha256: ls.tip_sha256 });

  object(input.host_ids, ["taskId", "childThreadId", "childRunId"], "host_ids");
  for (const [k, v] of Object.entries(input.host_ids)) str(v, `host_ids.${k}`, 1, 400);
  object(input.router_live_run, ["tool", "evidence", "runs", "first_result", "final_result", "dispatched_with"], "router_live_run");
  for (const [k, v] of Object.entries(input.router_live_run)) if (k !== "runs") str(v, `router_live_run.${k}`);
  int(input.router_live_run.runs, "router_live_run.runs", 1);
  object(input.timing, ["requested", "completed"], "timing");
  const requestedMs = utcMillis(input.timing.requested, "timing.requested");
  const completedMs = utcMillis(input.timing.completed, "timing.completed");
  if (completedMs < requestedMs) invalid("timing.completed is before requested");
  const totalSeconds = Math.floor((completedMs - requestedMs) / 1000);
  const duration = `${Math.floor(totalSeconds / 60)} min ${String(totalSeconds % 60).padStart(2, "0")} s`;

  const hashes = input.deliverable_sha256_final;
  if (hashes === null || typeof hashes !== "object" || Array.isArray(hashes) || (Object.getPrototypeOf(hashes) !== Object.prototype && Object.getPrototypeOf(hashes) !== null)) invalid("deliverable_sha256_final must be an object");
  const paths = Reflect.ownKeys(hashes);
  if (paths.some((p) => typeof p !== "string") || paths.length < 1 || paths.length > 30) invalid("deliverable_sha256_final must map 1..30 paths");
  const sortedHashes = {};
  for (const p of paths.sort()) {
    const desc = Object.getOwnPropertyDescriptor(hashes, p);
    if (!desc.enumerable || !Object.hasOwn(desc, "value")) invalid("deliverable hash must be data property");
    if (p.startsWith("/") || p.includes("..") || p.includes("\\") || p.length === 0) invalid("deliverable path is invalid");
    hash(desc.value, `deliverable_sha256_final.${p}`); Object.defineProperty(sortedHashes, p, { value: desc.value, enumerable: true, writable: true, configurable: true }); // P4-B (R2-F10): a plain assignment drops "__proto__"
  }
  const retry = input.retry_statistics;
  object(retry, ["in_task_active_retries", "extra_authorized_followup_attempts", "cumulative_dispatches_for_this_development_task", "final_task_achieved"], "retry_statistics");
  int(retry.in_task_active_retries, "retry_statistics.in_task_active_retries", 0);
  int(retry.extra_authorized_followup_attempts, "retry_statistics.extra_authorized_followup_attempts", 0);
  int(retry.cumulative_dispatches_for_this_development_task, "retry_statistics.cumulative_dispatches_for_this_development_task", 1);
  if (typeof retry.final_task_achieved !== "boolean") invalid("retry_statistics.final_task_achieved must be boolean");

  return {
    schema: "awos-dispatch-evidence-v1", task_id: ls.task_id, attempt: ls.attempt,
    router_live_run: { tool: input.router_live_run.tool, evidence: input.router_live_run.evidence, runs: input.router_live_run.runs, first_result: input.router_live_run.first_result, final_result: input.router_live_run.final_result, dispatched_with: input.router_live_run.dispatched_with },
    ledger_live_run: ledger,
    host_ids: { taskId: input.host_ids.taskId, childThreadId: input.host_ids.childThreadId, childRunId: input.host_ids.childRunId },
    timing_utc: { requested: input.timing.requested, completed: input.timing.completed, duration },
    deliverable_sha256_final: sortedHashes,
    retry_statistics: { in_task_active_retries: retry.in_task_active_retries, extra_authorized_followup_attempts: retry.extra_authorized_followup_attempts, cumulative_dispatches_for_this_development_task: retry.cumulative_dispatches_for_this_development_task, final_task_achieved: retry.final_task_achieved },
    limits: LIMITS,
  };
}
