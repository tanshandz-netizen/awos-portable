import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export class LedgerError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.detail = detail === undefined ? undefined : Object.freeze({ ...detail });
  }
}

export const RUNTIME_MODES = Object.freeze(["approval-required", "auto-accept-edits"]);
export const STATES = Object.freeze([
  "READY", "DELIVERING", "DISPATCHED", "RECEIPT_RECORDED", "ACCEPTED",
  "REJECTED", "STOPPED_UNCERTAIN", "CANCEL_REQUESTED", "CANCELLED",
]);

const fail = (code, message) => { throw new LedgerError(code, message); };
const HASH_RE = /^[0-9a-f]{64}$/;
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
// PKG-5 Phase C: HISTORY_UNVERIFIED (D4: a legacy record whose transition history cannot be confirmed is not dispatchable) and CLOCK_UNTRUSTED (D2: the system clock is outside the trusted range).
const RECORD_CODES = new Set(["INVALID_INPUT", "HASH_MISMATCH", "CONFLICT", "CORRUPT", "NOT_FOUND", "ILLEGAL_TRANSITION", "VERSION_CONFLICT", "AUTH_EXPIRED", "AUTH_INVALID", "DISPATCH_LIMIT", "RECEIPT_CONFLICT", "VERDICT_CONFLICT", "IO_ERROR", "HISTORY_UNVERIFIED", "CLOCK_UNTRUSTED", "HISTORY_BLOCKED"]);

function recordError(error, field = "input") {
  try {
    if (error instanceof LedgerError && RECORD_CODES.has(error.code)) return error;
  } catch { /* A thrown proxy must not escape the record-level contract. */ }
  let code;
  try { code = error?.code; } catch { /* Hostile getter. */ }
  if (typeof code === "string" && /^E[A-Z0-9]+$/.test(code))
    return new LedgerError("IO_ERROR", `${field}: filesystem error ${code}`, { category: "IO", fs_code: code, op: field });
  let name;
  try { name = error?.name; } catch { /* Hostile getter. */ }
  return new LedgerError("INVALID_INPUT", `${field}: invalid value`, {
    category: "UNEXPECTED_OR_INVALID", error_type: typeof name === "string" && name.length <= 40 && /^[A-Za-z0-9_]+$/.test(name) ? name : "unknown",
  });
}

function fsCode(error) {
  try { return typeof error?.code === "string" && /^E[A-Z0-9]+$/.test(error.code) ? error.code : undefined; }
  catch { return undefined; }
}

function ioStep(error, op, step, outcome) {
  const code = fsCode(error);
  if (!code) return recordError(error, op);
  return new LedgerError("IO_ERROR", `${op}: filesystem error ${code}`, { category: "IO", fs_code: code, op, step, outcome });
}

const FS_METHODS = ["mkdir", "open", "link", "rm", "unlink", "readFile", "readdir"];
function fsFor(opts) {
  if (!isPlainObject(opts)) invalid("opts", "must be a plain object");
  const injected = opts.fs;
  if (injected === undefined) return fs;
  if (!isPlainObject(injected)) invalid("opts.fs", "must be a plain object of functions");
  for (const key of Reflect.ownKeys(injected)) {
    if (typeof key !== "string" || !FS_METHODS.includes(key) || typeof injected[key] !== "function") invalid("opts.fs", "must contain only supported functions");
  }
  return Object.fromEntries(FS_METHODS.map((key) => [key, hasOwn(injected, key) ? injected[key] : fs[key]]));
}

const UNSUPPORTED_DIR_SYNC = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
async function syncDirectory(io, dir, op, outcome) {
  let handle;
  try { handle = await io.open(dir, "r"); } catch (error) { throw ioStep(error, op, "dir_open", outcome); }
  let result = "OK", failure;
  try { await handle.sync(); }
  catch (error) { if (UNSUPPORTED_DIR_SYNC.has(fsCode(error))) result = "UNSUPPORTED"; else failure = ioStep(error, op, "dir_sync", outcome); }
  try { await handle.close(); } catch (error) { failure ??= ioStep(error, op, "dir_close", outcome); }
  if (failure) throw failure;
  return result;
}

// Node sync() uses fsync(2). On macOS it does not expose F_FULLFSYNC to flush a drive cache.
// This is no hardware-level durability or power-loss guarantee, and is not a transaction with remote dispatch.
async function atomicPublish(io, dir, temp, final, data, op, verify) {
  let created;
  try { created = await io.mkdir(dir, { recursive: true }); }
  catch (error) { throw ioStep(error, op, "mkdir", "NOT_PUBLISHED"); }
  // P4-B (R1-F07): the status of a required directory sync must not be dropped. P5-A-R1 (V1C-F02): recursive creation can add entries to
  // several directories, so every directory whose entry list changed is synchronised: the parent of the first created directory and every
  // created directory above the destination (the destination itself is synchronised after publication).
  let parentSync = "OK";
  if (typeof created === "string") {
    const toSync = [path.dirname(created)];
    // P5-A-R3 (RV4 partial finding, Lead-confirmed): walk whole path segments, not a ".." string prefix (a legal name such as "..x" is not
    // a parent reference) and without a depth cap that would silently skip levels.
    const segments = path.relative(created, dir).split(path.sep).filter((s) => s !== "");
    let cur = created;
    if (segments.length > 0 && !segments.includes("..")) {
      toSync.push(cur);
      for (const segment of segments.slice(0, -1)) { cur = path.join(cur, segment); toSync.push(cur); }
    } else if (created !== dir) toSync.push(created);
    for (const d of toSync) if ((await syncDirectory(io, d, op, "NOT_PUBLISHED")) !== "OK") parentSync = "UNSUPPORTED";
  }
  let handle;
  try {
    try { handle = await io.open(temp, "wx"); } catch (error) { throw ioStep(error, op, "file_open", "NOT_PUBLISHED"); }
    let failure;
    try { await handle.writeFile(data); } catch (error) { failure = ioStep(error, op, "file_write", "NOT_PUBLISHED"); }
    if (!failure) try { await handle.sync(); } catch (error) { failure = ioStep(error, op, "file_sync", "NOT_PUBLISHED"); }
    try { await handle.close(); } catch (error) { failure ??= ioStep(error, op, "file_close", "NOT_PUBLISHED"); }
    if (failure) throw failure;
    try { await io.link(temp, final); }
    catch (error) {
      if (fsCode(error) === "EEXIST") return { exists: true };
      throw ioStep(error, op, "publish", "UNKNOWN");
    }
    const dir_sync = await syncDirectory(io, dir, op, "PUBLISHED_NOT_DURABLE");
    let verified;
    try { verified = await verify(); } catch (error) {
      const classified = recordError(error, op);
      throw new LedgerError(classified.code, classified.message, { ...(classified.detail ?? {}), outcome: "PUBLISHED_UNVERIFIED", step: "verify", fs_code: classified.detail?.fs_code ?? fsCode(error) ?? null });
    }
    return { exists: false, durability: { file_sync: "OK", dir_sync: dir_sync === "OK" && parentSync === "OK" ? "OK" : "UNSUPPORTED" }, verified };
  } finally {
    try { await io.rm(temp, { force: true }); } catch { /* Cleanup never replaces the publication result. */ }
  }
}

export function isValidUtcTimestamp(s) {
  if (typeof s !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(s);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}

export function nowUtc() { return new Date().toISOString(); }

// PKG-5 Phase C (D2): the one clock a real dispatch may use. AWOS trusts the local system clock (no remote time attestation); this only refuses an
// obviously wrong clock. Injectable clocks (opts.now) remain for unit tests and for simulation; the CLI never passes one to a real deliver.
export const TRUSTED_CLOCK_MIN_UTC = "2026-01-01T00:00:00.000Z";
export const TRUSTED_CLOCK_MAX_UTC = "2100-01-01T00:00:00.000Z";
export function trustedSystemNowUtc(clock = () => new Date()) {
  const d = clock();
  const t = d instanceof Date ? d.getTime() : NaN;
  if (!Number.isFinite(t) || t < Date.parse(TRUSTED_CLOCK_MIN_UTC) || t >= Date.parse(TRUSTED_CLOCK_MAX_UTC)) fail("CLOCK_UNTRUSTED", "the system clock is outside the trusted range; a real dispatch needs a plausible system time");
  return d.toISOString();
}

export function canonicalJson(value) {
  const active = new Set();
  function encode(item, depth) {
    if (depth > 64) fail("BAD_VALUE", "Canonical JSON nesting exceeds 64 levels");
    if (item === null || typeof item === "string" || typeof item === "boolean") return JSON.stringify(item);
    if (typeof item === "number") {
      if (!Number.isFinite(item)) fail("BAD_VALUE", "Non-finite numbers are not valid canonical JSON values");
      return JSON.stringify(item);
    }
    if (typeof item !== "object") fail("BAD_VALUE", `Unsupported canonical JSON value: ${typeof item}`);
    if (active.has(item)) fail("BAD_VALUE", "Circular structures are not valid canonical JSON values");
    active.add(item);
    try {
      if (Array.isArray(item)) {
        const own = Reflect.ownKeys(item);
        if (own.length !== item.length + 1 || own.some((key) => typeof key !== "string" || (key !== "length" && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length)))) fail("BAD_VALUE", "Arrays must have only dense index properties");
        const parts = [];
        for (let i = 0; i < item.length; i += 1) {
          const d = Object.getOwnPropertyDescriptor(item, String(i));
          if (!d || !d.enumerable || !hasOwn(d, "value")) fail("BAD_VALUE", "Array elements must be enumerable data properties");
          parts.push(encode(d.value, depth + 1));
        }
        return `[${parts.join(",")}]`;
      }
      if (!isPlainObject(item)) fail("BAD_VALUE", "Only plain objects are valid canonical JSON values");
      const keys = Reflect.ownKeys(item);
      if (keys.some((key) => typeof key !== "string")) fail("BAD_VALUE", "Symbol keys are not valid canonical JSON values");
      const pairs = keys.sort().map((key) => {
        const d = Object.getOwnPropertyDescriptor(item, key);
        if (!d || !d.enumerable || !hasOwn(d, "value")) fail("BAD_VALUE", "Object properties must be enumerable data properties");
        return `${JSON.stringify(key)}:${encode(d.value, depth + 1)}`;
      });
      return `{${pairs.join(",")}}`;
    } catch (error) {
      if (error instanceof LedgerError) throw error;
      fail("BAD_VALUE", "Invalid canonical JSON value");
    } finally {
      active.delete(item);
    }
  }
  return encode(value, 0);
}

export function sha256Hex(text) {
  if (typeof text !== "string") fail("BAD_VALUE", "text must be a string");
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function payloadSha256(payload) {
  if (typeof payload === "string" && payload.length > 0) return sha256Hex(payload);
  try {
    if (isPlainObject(payload)) return sha256Hex(canonicalJson(payload));
  } catch (error) {
    if (error instanceof LedgerError) throw error;
    fail("BAD_PAYLOAD", "payload must be a non-empty string or plain object");
  }
  fail("BAD_PAYLOAD", "payload must be a non-empty string or plain object");
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function taskSpecFrom(spec) {
  const result = {
    task_id: spec.task_id,
    authorization_id: spec.authorization_id,
    target: {
      provider_instance: spec.target?.provider_instance,
      model: spec.target?.model,
      reasoning_effort: spec.target?.reasoning_effort,
    },
    runtime_mode: spec.runtime_mode,
    allowed_paths: [...spec.allowed_paths].sort(),
    retry_limit: spec.retry_limit,
    soft_timeout_minutes: spec.soft_timeout_minutes,
    acceptance: [...spec.acceptance],
    stop_conditions: [...spec.stop_conditions],
  };
  if (hasOwn(spec, "authorization_valid_until_utc")) result.authorization_valid_until_utc = spec.authorization_valid_until_utc;
  if (hasOwn(spec, "max_dispatches")) result.max_dispatches = spec.max_dispatches;
  return result;
}

export function taskSpecSha256(spec) {
  try { return sha256Hex(canonicalJson(taskSpecFrom(spec))); }
  catch (error) {
    if (error instanceof LedgerError) throw error;
    fail("BAD_VALUE", "Invalid task specification");
  }
}

function invalid(field, detail) {
  const safeFields = new Set(["input", "task_id", "attempt", "authorization_id", "target", "target.provider_instance", "target.model", "target.reasoning_effort", "runtime_mode", "allowed_paths", "retry_limit", "soft_timeout_minutes", "acceptance", "stop_conditions", "payload", "created_utc", "authorization_valid_until_utc", "max_dispatches", "record", "version", "opts", "opts.now", "opts.fs", "evidence", "expectedVersion", "at"]);
  fail("INVALID_INPUT", `${safeFields.has(field) ? field : "input"}: ${detail}`);
}

function strictField(field, value) {
  try { canonicalJson(value); }
  catch { invalid(field, "must contain only strict JSON data"); }
}

function validateInput(input) {
  if (!isPlainObject(input)) invalid("input", "must be a plain object");
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string") invalid("input", "symbol key is unsupported");
    const d = Object.getOwnPropertyDescriptor(input, key);
    if (!d?.enumerable || !hasOwn(d, "value")) invalid(key, "must be an enumerable data property");
    if (d.value !== undefined || !["created_utc", "authorization_valid_until_utc", "max_dispatches"].includes(key)) strictField(key, d.value);
  }
  if (typeof input.task_id !== "string" || input.task_id.length > 100 || !/^AWOS-[A-Za-z0-9._-]+$/.test(input.task_id) || input.task_id.includes("..") || input.task_id.endsWith(".")) invalid("task_id", "invalid task identifier");
  if (!Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > 9) invalid("attempt", "must be an integer from 1 to 9");
  if (typeof input.authorization_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,99}$/.test(input.authorization_id) || input.authorization_id.includes("..")) invalid("authorization_id", "invalid authorization identifier");
  if (!isPlainObject(input.target)) invalid("target", "must be a plain object");
  for (const key of ["provider_instance", "model", "reasoning_effort"]) {
    const value = input.target[key];
    if (typeof value !== "string" || value.trim().length === 0 || /[\u0000-\u001f\u007f]/.test(value)) invalid(`target.${key}`, "must be a non-empty string without control characters");
  }
  if (!RUNTIME_MODES.includes(input.runtime_mode)) invalid("runtime_mode", "unsupported runtime mode");
  if (!Array.isArray(input.allowed_paths) || input.allowed_paths.length < 1 || input.allowed_paths.length > 50) invalid("allowed_paths", "must contain 1 to 50 paths");
  const seenPaths = new Set();
  for (const item of input.allowed_paths) {
    if (typeof item !== "string" || item.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(item)) invalid("allowed_paths", "path has invalid characters or length");
    if (item.startsWith("/") || item.endsWith("/") || item.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) invalid("allowed_paths", "path must be a normalized relative POSIX path");
    if ([".git", "node_modules"].includes(item.split("/")[0])) invalid("allowed_paths", "path uses a forbidden first segment");
    if (seenPaths.has(item)) invalid("allowed_paths", "paths must be unique");
    seenPaths.add(item);
  }
  if (input.retry_limit !== 0 && input.retry_limit !== 1) invalid("retry_limit", "must be 0 or 1");
  if (!Number.isInteger(input.soft_timeout_minutes) || input.soft_timeout_minutes < 1 || input.soft_timeout_minutes > 120) invalid("soft_timeout_minutes", "must be an integer from 1 to 120");
  for (const field of ["acceptance", "stop_conditions"]) {
    if (!Array.isArray(input[field]) || input[field].length === 0 || input[field].some((item) => typeof item !== "string" || item.trim().length === 0)) invalid(field, "must be a non-empty array of non-empty strings");
  }
  if (typeof input.payload !== "string" && !isPlainObject(input.payload)) invalid("payload", "must be a non-empty string or plain object");
  let payload_sha256;
  try { payload_sha256 = payloadSha256(input.payload); }
  catch (error) { invalid("payload", error.message); }
  const created_utc = input.created_utc === undefined ? nowUtc() : input.created_utc;
  if (!isValidUtcTimestamp(created_utc)) invalid("created_utc", "must be a strict UTC timestamp");
  if (input.authorization_valid_until_utc !== undefined && !isValidUtcTimestamp(input.authorization_valid_until_utc)) invalid("authorization_valid_until_utc", "must be a strict UTC timestamp");
  if (input.max_dispatches !== undefined && (!Number.isInteger(input.max_dispatches) || input.max_dispatches < 1 || input.max_dispatches > 3)) invalid("max_dispatches", "must be an integer from 1 to 3");
  return { payload_sha256, created_utc };
}

export function createTaskRecord(input) {
  try { return createTaskRecordInner(input); } catch (error) { throw recordError(error); }
}

function createTaskRecordInner(input) {
  const { payload_sha256, created_utc } = validateInput(input);
  const record = {
    schema: "awos-task-record-v1",
    task_id: input.task_id,
    attempt: input.attempt,
    authorization_id: input.authorization_id,
    target: { provider_instance: input.target.provider_instance, model: input.target.model, reasoning_effort: input.target.reasoning_effort },
    runtime_mode: input.runtime_mode,
    allowed_paths: [...input.allowed_paths],
    retry_limit: input.retry_limit,
    soft_timeout_minutes: input.soft_timeout_minutes,
    acceptance: [...input.acceptance],
    stop_conditions: [...input.stop_conditions],
    payload_sha256,
    task_spec_sha256: "",
    status: "READY",
    dispatch_count: 0,
    history: [],
    created_utc,
    version: 1,
  };
  if (input.authorization_valid_until_utc !== undefined) record.authorization_valid_until_utc = input.authorization_valid_until_utc;
  if (input.max_dispatches !== undefined) record.max_dispatches = input.max_dispatches;
  record.task_spec_sha256 = taskSpecSha256(record);
  return record;
}

function validateRecord(record) {
  if (!isPlainObject(record) || record.schema !== "awos-task-record-v1") fail("INVALID_INPUT", "record schema is invalid");
  strictField("record", record);
  if (typeof record.payload_sha256 !== "string" || !HASH_RE.test(record.payload_sha256) || typeof record.task_spec_sha256 !== "string" || !HASH_RE.test(record.task_spec_sha256)) fail("HASH_MISMATCH", "record hashes are invalid");
  const { payload_sha256 } = validateInput({ ...record, payload: "record-validation-payload" });
  if (payload_sha256 !== sha256Hex("record-validation-payload")) fail("INVALID_INPUT", "record payload validation failed");
  const specHash = taskSpecSha256(record);
  if (specHash !== record.task_spec_sha256) fail("HASH_MISMATCH", "task_spec_sha256 does not match record");
  if (!HASH_RE.test(record.payload_sha256)) fail("HASH_MISMATCH", "payload_sha256 is invalid");
  if (!STATES.includes(record.status) || !Number.isInteger(record.dispatch_count) || record.dispatch_count < 0 || !Array.isArray(record.history)) fail("INVALID_INPUT", "record state fields are invalid");
  if (record.version !== undefined && (!Number.isInteger(record.version) || record.version < 1)) invalid("version", "must be an integer at least 1");
  return specHash;
}

function recordPath(baseDir, task_id, attempt) {
  return path.join(baseDir, task_id, attempt === 1 ? "task.json" : `task.attempt-${attempt}.json`);
}

export async function writeTaskRecord(baseDir, record, opts = {}) {
  try { return await writeTaskRecordInner(baseDir, record, opts); } catch (error) { throw recordError(error, "writeTaskRecord"); }
}

async function writeTaskRecordInner(baseDir, record, opts) {
  if (typeof baseDir !== "string" || !path.isAbsolute(baseDir)) fail("INVALID_INPUT", "baseDir must be an absolute path string");
  const io = fsFor(opts);
  validateRecord(record);
  const finalPath = recordPath(baseDir, record.task_id, record.attempt);
  const before = await readTaskRecord(baseDir, record.task_id, record.attempt, opts);
  if (before) {
    if (before.task_spec_sha256 === record.task_spec_sha256 && before.payload_sha256 === record.payload_sha256 && before.authorization_id === record.authorization_id && before.attempt === record.attempt) {
      await assertHistoryIntact(baseDir, before); // PKG-5 Round 2 (D8): a repeat create is "the same record" only if its history structure is also intact
      return { result: "DUPLICATE_SAME", path: finalPath };
    }
    fail("CONFLICT", "a different task record already exists");
  }
  // PKG-5 Phase C (D6): a replacement attempt may not bypass an unresolved earlier attempt or the cumulative dispatch cap (one shared check, also used at migrate, check-dispatch, preflight and deliver).
  if (record.attempt > 1) await assertReplacementEligible(baseDir, record, opts);
  // PKG-5 Round 2 (D8): refuse BEFORE publishing when the history path is blocked (a file, a link, existing entries, a foreign marker): then nothing is published and NOT_PUBLISHED is true.
  await precheckHistory(baseDir, record);
  const dir = path.dirname(finalPath);
  const tempPath = path.join(dir, `.task-${randomUUID()}.tmp`);
  const published = await atomicPublish(io, dir, tempPath, finalPath, `${JSON.stringify(record, null, 2)}\n`, "writeTaskRecord", async () => {
    const loaded = await readTaskRecord(baseDir, record.task_id, record.attempt, opts);
    if (!loaded || !equalJson(loaded, record)) fail("CORRUPT", "published record verification failed");
  });
  if (!published.exists) {
    // PKG-5 Phase C (D4): normal creation establishes the complete history structure (transitions directory + marker) right after the record is published, so a
    // later missing directory is detectable. This runs on the real filesystem (not the injected one) and after the record's own durability steps, so those steps are
    // unchanged. If the process stops between the two, the record has no marker and no directory: it is a legacy-shaped record that is read-only and NOT dispatchable
    // (HISTORY_UNVERIFIED) until migrated with explicit confirmation. That is the conservative failure.
    try { await initHistory(opts.historyFs === undefined ? fs : fsFor({ fs: opts.historyFs }), baseDir, record, "created"); } // opts.historyFs: fault-injection seam for history initialization (tests only)
    catch (error) {
      // PKG-5 Round 2 (D8): the record IS published; say so. The task is not usable (no marker/directory pair): check-dispatch refuses it, and a repeat create reports the incomplete history instead of success.
      const e = recordError(error, "initHistory");
      throw new LedgerError(e.code, `the task record was published but its history initialization failed (${e.message}); the task is not dispatchable. Do not rebuild the history by hand: confirm that nothing was dispatched and run migrate-history, or create a new task id`, { ...(e.detail ?? {}), outcome: "PUBLISHED_HISTORY_INCOMPLETE" });
    }
    return { result: "CREATED", path: finalPath, durability: published.durability };
  }
  const existing = await readTaskRecord(baseDir, record.task_id, record.attempt, opts);
  if (!existing) fail("CONFLICT", "existing task record is missing");
  if (existing.task_spec_sha256 === record.task_spec_sha256 && existing.payload_sha256 === record.payload_sha256 && existing.authorization_id === record.authorization_id && existing.attempt === record.attempt) { await assertHistoryIntact(baseDir, existing); return { result: "DUPLICATE_SAME", path: finalPath }; }
  fail("CONFLICT", "a different task record already exists");
}

// ---- PKG-5 Round 3 (D9): delivery confirmation ----
// A reservation (the DELIVERING transition) is only "validly established" once deliver has ALSO completed its last validity checkpoint and written this confirmation, bound to the
// DELIVERING entry (tip hash, authorization hashes, effective expiry, preflight hash). `ledger recheck` verifies this file and refuses without it, so a reservation whose delivery
// ended UNCERTAIN, expired, or failed can never be turned into a dispatchable one by recheck. It never creates or changes a reservation, never changes a count, and it is
// permanent history evidence: a later create for the same task id and attempt is refused while it exists (see precheckHistory).
export function deliveryConfirmPath(baseDir, task_id, attempt) {
  return path.join(baseDir, task_id, attempt === 1 ? "task.delivery-confirmed.json" : `task.attempt-${attempt}.delivery-confirmed.json`);
}
export async function confirmDelivery(baseDir, task_id, attempt, expectedVersion, proof, opts = {}) {
  try {
    const io = fsFor(opts);
    const state = await loadState(baseDir, task_id, attempt, opts);
    const entry = state.history.at(-1);
    if (state.history_unverified === true || state.status !== "DELIVERING" || state.version !== expectedVersion || !entry || entry.to !== "DELIVERING") fail("CONFLICT", "a delivery can be confirmed only for the current DELIVERING reservation");
    const ev = entry.evidence ?? {};
    const body = { schema: "awos-delivery-confirmed-v1", task_id, attempt, version: state.version, tip_sha256: state.tip_sha256, router_authorization_sha256: ev.router_authorization_sha256, child_authorization_sha256: ev.child_authorization_sha256, effective_valid_until_utc: ev.effective_valid_until_utc, preflight_sha256: proof?.preflight_sha256, confirmed_utc: nowUtc() };
    for (const key of ["router_authorization_sha256", "child_authorization_sha256", "preflight_sha256", "tip_sha256"]) if (!HASH_RE.test(body[key] ?? "")) fail("INVALID_INPUT", `delivery confirmation needs ${key}`);
    const final = deliveryConfirmPath(baseDir, task_id, attempt), dir = path.dirname(final);
    const published = await atomicPublish(io, dir, path.join(dir, `.confirm-${randomUUID()}.tmp`), final, `${JSON.stringify(body, null, 2)}\n`, "confirmDelivery", async () => true);
    if (published.exists) fail("CONFLICT", "a delivery confirmation already exists for this task id and attempt");
    return { result: "CONFIRMED", path: final };
  } catch (error) { throw recordError(error, "confirmDelivery"); }
}
// Read-only. ok:true only when the confirmation exists, is well-formed, and matches the CURRENT DELIVERING reservation exactly. ok:true is DIAGNOSTIC evidence, never a dispatch qualification.
export async function verifyDeliveryConfirmation(baseDir, task_id, attempt, state, opts = {}, proof = undefined) {
  const io = fsFor(opts);
  const refuse = (reason) => ({ ok: false, reason });
  let text;
  try { text = await io.readFile(deliveryConfirmPath(baseDir, task_id, attempt), "utf8"); }
  catch (error) { return refuse(fsCode(error) === "ENOENT" ? "no delivery confirmation exists: the delivery did not complete cleanly (or predates confirmations), so the reservation cannot be rechecked" : "the delivery confirmation cannot be read"); }
  let c;
  try { c = JSON.parse(text); } catch { return refuse("the delivery confirmation is not valid JSON"); }
  const entry = state?.history?.at(-1), ev = entry?.evidence ?? {};
  if (!isPlainObject(c) || c.schema !== "awos-delivery-confirmed-v1" || c.task_id !== task_id || c.attempt !== attempt) return refuse("the delivery confirmation does not belong to this task and attempt");
  if (!entry || entry.to !== "DELIVERING" || state.status !== "DELIVERING" || c.version !== state.version || c.tip_sha256 !== state.tip_sha256) return refuse("the delivery confirmation does not match the current reservation (version or tip hash)");
  if (c.router_authorization_sha256 !== ev.router_authorization_sha256 || c.child_authorization_sha256 !== ev.child_authorization_sha256 || c.effective_valid_until_utc !== ev.effective_valid_until_utc || !HASH_RE.test(c.preflight_sha256 ?? "")) return refuse("the delivery confirmation does not match the reservation's bound authorizations");
  // PKG-5 Round 4: the optional live preflight hash is compared with the confirmation's binding. Absent means NOT_VERIFIED (never implied verified). This is a diagnostic input only; it never
  // grants dispatch qualification, and no state transition relies on it.
  if (proof?.preflight_sha256 === undefined) return { ok: true, confirmation: c, preflight_binding: "NOT_VERIFIED" };
  if (proof.preflight_sha256 !== c.preflight_sha256) return { ok: false, reason: "the supplied preflight record does not match the preflight hash bound by the delivery confirmation", preflight_binding: "MISMATCH" };
  return { ok: true, confirmation: c, preflight_binding: "MATCH" };
}

// ---- PKG-5 Phase C (D4): history structure marker ----
// A record created by this version has a marker file next to task.json and a transitions directory. If the marker exists the directory is REQUIRED:
// a missing directory is CORRUPT, never "an untouched base record". A legacy record (no marker, no directory) cannot be told from a deleted history, so it
// is read-only and NOT dispatchable (HISTORY_UNVERIFIED) until the Owner-visible migrateHistory step. Not defended: malicious replacement of the whole
// history, rollback to an early backup, forgery by a user with local write access (LEDGER_TAMPER_RESISTANCE = NOT_GUARANTEED).
function historyMarkerPath(baseDir, task_id, attempt) {
  return path.join(baseDir, task_id, attempt === 1 ? "task.history-init.json" : `task.attempt-${attempt}.history-init.json`);
}
const lstatOrNull = async (file) => { try { return await fs.lstat(file); } catch (error) { if (fsCode(error) === "ENOENT") return null; throw error; } };
const historyBlocked = (message) => new LedgerError("HISTORY_BLOCKED", message);
// PKG-5 Round 2 (D8): marker FIRST, then the directory. A stop in between leaves "marker without directory", which is CORRUPT and loudly non-dispatchable (never a silently usable
// record). Nothing here deletes or rewrites existing history, and nothing rebuilds a directory for a record that might already have been executed (that would reopen D4).
async function initHistory(io, baseDir, record, reason) {
  const marker = historyMarkerPath(baseDir, record.task_id, record.attempt), mdir = path.dirname(marker);
  const body = { schema: "awos-history-init-v1", task_id: record.task_id, attempt: record.attempt, task_spec_sha256: record.task_spec_sha256, reason, at: nowUtc() };
  const published = await atomicPublish(io, mdir, path.join(mdir, `.history-${randomUUID()}.tmp`), marker, `${JSON.stringify(body, null, 2)}\n`, "initHistory", async () => true);
  if (published.exists) await historyMarkerPresent(io, baseDir, record.task_id, record.attempt, record); // an existing marker must belong to this record
  const dir = transitionsDir(baseDir, record.task_id, record.attempt);
  try { await io.mkdir(dir, { recursive: true }); } catch (error) { throw ioStep(error, "initHistory", "mkdir", "PUBLISHED_HISTORY_INCOMPLETE"); }
  const st = await lstatOrNull(dir);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) throw historyBlocked("the transition history path is not a directory");
}
// Before anything is published: the history path must be absent or an EMPTY real directory, and any marker must already belong to this record.
async function precheckHistory(baseDir, record) {
  const dir = transitionsDir(baseDir, record.task_id, record.attempt), marker = historyMarkerPath(baseDir, record.task_id, record.attempt);
  try {
    const st = await lstatOrNull(dir);
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) throw historyBlocked("the transition history path exists and is not a directory; nothing was published");
      if ((await fs.readdir(dir)).length > 0) throw historyBlocked("the transition history directory already contains entries; refusing to create a task record over existing history; nothing was published");
    }
    // PKG-5 Round 3 (D12): this runs only when NO task record exists. A marker (or a delivery confirmation) for this task id + attempt without its record is surviving history
    // evidence of an earlier task, never a brand-new one: it is refused whether or not its content matches the new record (previously a matching marker was "reused", which let a
    // STOPPED_UNCERTAIN task be re-created as READY with its consumed count reset to 0). Nothing is deleted or rewritten; the operator reconciles it or uses a new task id.
    for (const evidence of [marker, deliveryConfirmPath(baseDir, record.task_id, record.attempt)]) {
      if (await lstatOrNull(evidence) !== null) throw historyBlocked(`history evidence for this task id and attempt already exists (${path.basename(evidence)}) but its task record is missing; this is not a new task; nothing was published. Reconcile it or create a new task id`);
    }
  } catch (error) {
    if (error instanceof LedgerError) throw error;
    throw ioStep(error, "precheckHistory", "lstat", "NOT_PUBLISHED");
  }
}
// Integrity of an EXISTING record's history structure, used by a repeat create: complete = marker + directory, or a legacy record whose directory exists.
async function assertHistoryIntact(baseDir, rec) {
  // A record published within the last few seconds may still be being created by a concurrent identical writer (single-writer is the rule, but identical concurrent creates are tolerated):
  // re-check briefly before declaring its history incomplete. An older record with an incomplete structure is reported at once. This never repairs anything.
  const recStat = await lstatOrNull(recordPath(baseDir, rec.task_id, rec.attempt));
  const young = recStat !== null && Date.now() - recStat.mtimeMs < 3000;
  for (let tries = 0; ; tries += 1) {
    try { await assertHistoryIntactOnce(baseDir, rec); return; }
    catch (error) { if (!(young && tries < 100 && error instanceof LedgerError && (error.code === "HISTORY_UNVERIFIED" || (error.code === "CORRUPT" && /directory is missing/.test(error.message))))) throw error; }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}
async function assertHistoryIntactOnce(baseDir, rec) {
  const marked = await historyMarkerPresent(fs, baseDir, rec.task_id, rec.attempt, rec);
  const st = await lstatOrNull(transitionsDir(baseDir, rec.task_id, rec.attempt));
  const dirOk = st !== null && st.isDirectory() && !st.isSymbolicLink();
  if (st !== null && !dirOk) throw historyBlocked("the transition history path exists and is not a directory");
  if (marked && !dirOk) fail("CORRUPT", "required transition history directory is missing");
  if (!marked && !dirOk) fail("HISTORY_UNVERIFIED", "the task record exists but its history structure is incomplete (no marker, no directory); it is not dispatchable. If you are sure nothing was dispatched run migrate-history with the explicit confirmation, otherwise create a new task id");
}
async function historyMarkerPresent(io, baseDir, task_id, attempt, base) {
  let text;
  try { text = await io.readFile(historyMarkerPath(baseDir, task_id, attempt), "utf8"); }
  catch (error) { if (fsCode(error) === "ENOENT") return false; throw error; }
  let marker;
  try { marker = JSON.parse(text); } catch { fail("CORRUPT", "history marker is not valid JSON"); }
  if (!isPlainObject(marker) || marker.schema !== "awos-history-init-v1" || marker.task_id !== task_id || marker.attempt !== attempt || marker.task_spec_sha256 !== base.task_spec_sha256) fail("CORRUPT", "history marker does not match the task record");
  return true;
}
// Explicit, confirmed migration of a genuinely old-version record. The operator asserts no earlier dispatch happened; this is recorded, never inferred. PKG-5 Round 4 (R3-2): the assertion can
// never override surviving dispatch evidence: loadState (called first) refuses with HISTORY_BLOCKED while a delivery confirmation survives without a reservation. Migration is not a tool to
// reset a task, clear quota or clear an uncertain state.
export async function migrateHistory(baseDir, task_id, attempt = 1, opts = {}) {
  try {
    const io = fsFor(opts);
    if (opts.confirmedNoPriorDispatch !== true) fail("INVALID_INPUT", "migration needs an explicit confirmation that no dispatch happened before");
    const state = await loadState(baseDir, task_id, attempt, opts);
    if (state.history_unverified !== true) return { result: "NOT_NEEDED", status: state.status, version: state.version };
    if (state.status !== "READY" || state.dispatch_count !== 0) fail("CONFLICT", "only a READY record with no dispatch can be migrated");
    await assertReplacementEligible(baseDir, state, opts); // D6: migration must not turn an ineligible replacement into a dispatchable one
    await initHistory(io, baseDir, state, "legacy-migration-confirmed-no-prior-dispatch");
    const after = await loadState(baseDir, task_id, attempt, opts);
    return { result: "MIGRATED", status: after.status, version: after.version };
  } catch (error) { throw recordError(error, "migrateHistory"); }
}

// ---- PKG-5 Phase C (D6) / Round 2: replacement attempts - ONE shared eligibility check ----
// Used by create, migrate-history, check-dispatch, deliver (persistTransition) and flow preflight, so their meaning cannot drift. An attempt N>1 may proceed only when
// every earlier attempt exists, has verifiable history, is REJECTED or CANCELLED (a never-dispatched READY attempt must be WITHDRAWN first), carries a different
// authorization id, and the cumulative dispatches stay within the per-task cap. Reading an illegal attempt (status) stays allowed; it is never given execution qualification.
const MAX_TASK_DISPATCHES = 3;
export async function replacementEligibility(baseDir, rec, opts = {}) {
  if (!isPlainObject(rec) || !Number.isInteger(rec.attempt) || rec.attempt <= 1) return { ok: true };
  let cumulative = 0;
  for (let a = 1; a < rec.attempt; a += 1) {
    const earlier = await readTaskRecord(baseDir, rec.task_id, a, opts);
    if (!earlier) return { ok: false, code: "INVALID_INPUT", reason: `attempt ${rec.attempt} needs attempts 1..${rec.attempt - 1} to exist; attempt ${a} is missing` };
    if (earlier.authorization_id === rec.authorization_id) return { ok: false, code: "CONFLICT", reason: `attempt ${rec.attempt} reuses the authorization id of attempt ${a}; a replacement attempt needs its own execution authorization` };
    let state;
    try { state = await loadState(baseDir, rec.task_id, a, opts); }
    catch (error) { return { ok: false, code: error instanceof LedgerError && RECORD_CODES.has(error.code) ? error.code : "CORRUPT", reason: `attempt ${a} cannot be verified (${error.message}); reconcile it first` }; }
    if (state.history_unverified === true) return { ok: false, code: "HISTORY_UNVERIFIED", reason: `attempt ${a} has unverifiable history; reconcile it, or create a new independent task with an explicit link, before replacing it` };
    if (state.status !== "REJECTED" && state.status !== "CANCELLED") return { ok: false, code: "CONFLICT", reason: `attempt ${rec.attempt} cannot proceed while attempt ${a} is ${state.status}; only REJECTED or CANCELLED attempts can be replaced${state.status === "READY" ? " (withdraw a never-dispatched READY attempt first)" : ""}` };
    cumulative += state.dispatch_count;
  }
  if (cumulative + (rec.max_dispatches ?? 1) > MAX_TASK_DISPATCHES) return { ok: false, code: "DISPATCH_LIMIT", reason: `cumulative dispatches across attempts would exceed ${MAX_TASK_DISPATCHES}` };
  return { ok: true };
}
async function assertReplacementEligible(baseDir, rec, opts) {
  const el = await replacementEligibility(baseDir, rec, opts);
  if (!el.ok) throw new LedgerError(el.code, el.reason);
}

export async function readTaskRecord(baseDir, task_id, attempt = 1, opts = {}) {
  try { return await readTaskRecordInner(baseDir, task_id, attempt, opts); } catch (error) { throw recordError(error, "readTaskRecord"); }
}

async function readTaskRecordInner(baseDir, task_id, attempt = 1, opts = {}) {
  if (typeof baseDir !== "string" || !path.isAbsolute(baseDir)) fail("INVALID_INPUT", "baseDir must be an absolute path string");
  const io = fsFor(opts);
  if (typeof task_id !== "string" || !/^AWOS-[A-Za-z0-9._-]+$/.test(task_id) || task_id.includes("..") || task_id.endsWith(".")) fail("INVALID_INPUT", "task_id is invalid");
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 9) fail("INVALID_INPUT", "attempt is invalid");
  try {
    const text = await io.readFile(recordPath(baseDir, task_id, attempt), "utf8");
    let record;
    try { record = JSON.parse(text); } catch { fail("CORRUPT", "task record is not valid JSON"); }
    try { validateRecord(record); } catch { fail("CORRUPT", "task record shape or hash is invalid"); }
    return record;
  } catch (error) {
    if (fsCode(error) === "ENOENT") return null;
    throw error;
  }
}

const LEGAL = new Set([
  "READY->DELIVERING", "READY->CANCELLED", // PKG-5 Round 2 (D6): READY->CANCELLED is the lawful, explicit "withdraw" of a never-dispatched attempt (history-verified, count 0 only)
  "DELIVERING->DISPATCHED", "DELIVERING->STOPPED_UNCERTAIN",
  "DISPATCHED->RECEIPT_RECORDED", "DISPATCHED->STOPPED_UNCERTAIN", "DISPATCHED->CANCEL_REQUESTED",
  "CANCEL_REQUESTED->CANCELLED", "CANCEL_REQUESTED->STOPPED_UNCERTAIN", "CANCEL_REQUESTED->RECEIPT_RECORDED",
  "STOPPED_UNCERTAIN->RECEIPT_RECORDED", "RECEIPT_RECORDED->ACCEPTED", "RECEIPT_RECORDED->REJECTED",
]);

export function transition(record, next, evidence = {}) {
  try { return transitionInner(record, next, evidence); }
  catch (error) {
    if (error instanceof LedgerError && error.code === "ILLEGAL_TRANSITION" && error.detail?.category === "TRANSITION") throw error;
    transitionFail("ILLEGAL_TRANSITION", safeRecordState(record), safeState(next), null, "NOT_STRICT_JSON");
  }
}

function safeState(value) { return typeof value === "string" && STATES.includes(value) ? value : "UNKNOWN"; }
function safeRecordState(record) { try { return safeState(record?.status); } catch { return "UNKNOWN"; } }
function transitionFail(code, from, to, field, reason) {
  const source = safeState(from), target = safeState(to);
  const safeField = field === null ? null : /^[a-z0-9_]+$/.test(field) && field.length <= 40 ? field : "unknown";
  const message = safeField === null ? `${source}->${target}: ${reason}` : `${target}: evidence.${safeField} ${reason}`;
  throw new LedgerError(code, message, { category: "TRANSITION", from: source, to: target, field: safeField, reason });
}

function transitionInner(record, next, evidence, legacyRead = false) {
  const from = safeState(record?.status), to = safeState(next);
  if (!isPlainObject(record) || !STATES.includes(record.status) || !STATES.includes(next) || !LEGAL.has(`${record.status}->${next}`)) transitionFail("ILLEGAL_TRANSITION", from, to, null, "ILLEGAL_PAIR");
  if (record.status === "READY" && next === "DELIVERING" && record.dispatch_count >= 1) transitionFail("ILLEGAL_TRANSITION", from, to, null, "DISPATCH_LIMIT");
  if (!isPlainObject(evidence)) transitionFail("ILLEGAL_TRANSITION", from, to, "unknown", "NOT_STRICT_JSON");
  try { canonicalJson(evidence); } catch { transitionFail("ILLEGAL_TRANSITION", from, to, "unknown", "NOT_STRICT_JSON"); }
  // Lead review (P3-M1): extra evidence fields stay accepted, as before; the order froze existing behaviour (section 2, 5.2).
  if (hasOwn(evidence, "at") && !isValidUtcTimestamp(evidence.at)) transitionFail("ILLEGAL_TRANSITION", from, to, "at", "BAD_FORMAT");
  if (next === "DISPATCHED" && (typeof evidence.run_id !== "string" || evidence.run_id.trim().length === 0)) transitionFail("ILLEGAL_TRANSITION", from, to, "run_id", hasOwn(evidence, "run_id") ? "BAD_FORMAT" : "MISSING");
  if (next === "RECEIPT_RECORDED" && (typeof evidence.receipt_sha256 !== "string" || !HASH_RE.test(evidence.receipt_sha256))) transitionFail("ILLEGAL_TRANSITION", from, to, "receipt_sha256", hasOwn(evidence, "receipt_sha256") ? "BAD_FORMAT" : "MISSING");
  if (record.status === "READY" && next === "CANCELLED" && (evidence.withdrawn !== true || typeof evidence.reason !== "string" || evidence.reason.trim().length === 0)) transitionFail("ILLEGAL_TRANSITION", from, to, "withdrawn", hasOwn(evidence, "withdrawn") ? "BAD_FORMAT" : "MISSING");
  if (record.status === "CANCEL_REQUESTED" && next === "CANCELLED" && evidence.cancel_confirmed !== true) transitionFail("ILLEGAL_TRANSITION", from, to, "cancel_confirmed", hasOwn(evidence, "cancel_confirmed") ? "BAD_FORMAT" : "MISSING");
  if (record.status === "STOPPED_UNCERTAIN" && next === "RECEIPT_RECORDED" && evidence.reconciled !== true) transitionFail("ILLEGAL_TRANSITION", from, to, "reconciled", hasOwn(evidence, "reconciled") ? "BAD_FORMAT" : "MISSING");
  const entry = { from, to: next, evidence: { ...evidence }, at: evidence.at ?? nowUtc() };
  return {
    ...record,
    target: record.target ? { ...record.target } : record.target,
    allowed_paths: Array.isArray(record.allowed_paths) ? [...record.allowed_paths] : record.allowed_paths,
    acceptance: Array.isArray(record.acceptance) ? [...record.acceptance] : record.acceptance,
    stop_conditions: Array.isArray(record.stop_conditions) ? [...record.stop_conditions] : record.stop_conditions,
    dispatch_count: record.dispatch_count + (next === "DELIVERING" ? 1 : 0),
    history: [...record.history.map((item) => ({ ...item, evidence: item.evidence ? { ...item.evidence } : item.evidence })), entry],
    status: next,
  };
}

function transitionsDir(baseDir, task_id, attempt) {
  return path.join(baseDir, task_id, attempt === 1 ? "task.transitions" : `task.attempt-${attempt}.transitions`);
}

function entryName(version) { return `${String(version).padStart(6, "0")}.json`; }
function equalJson(a, b) { return canonicalJson(a) === canonicalJson(b); }
function validOptions(opts) {
  if (!isPlainObject(opts)) invalid("opts", "must be a plain object");
  if (hasOwn(opts, "now") && !isValidUtcTimestamp(opts.now)) invalid("opts.now", "must be a strict UTC timestamp");
  return opts.now ?? nowUtc();
}
function validateEvidence(next, evidence, at, from = "UNKNOWN", legacyRead = false) {
  const bad = (field, reason) => transitionFail("INVALID_INPUT", from, next, field, reason);
  if (!isPlainObject(evidence)) bad("unknown", "NOT_STRICT_JSON");
  let encoded;
  try { encoded = canonicalJson(evidence); } catch { bad("unknown", "NOT_STRICT_JSON"); }
  if (Buffer.byteLength(encoded, "utf8") > 8192) bad("unknown", "BAD_FORMAT");
  if (hasOwn(evidence, "at") && !isValidUtcTimestamp(evidence.at)) bad("at", "BAD_FORMAT");
  if (!isValidUtcTimestamp(at) || at !== (evidence.at ?? at)) bad("at", "CONFLICT");
  const nonEmpty = (field) => typeof evidence[field] === "string" && evidence[field].trim().length > 0 && evidence[field].length <= 500;
  if (next === "DISPATCHED") for (const field of ["run_id", "host_task_id", "child_thread_id"]) if (!nonEmpty(field)) bad(field, hasOwn(evidence, field) ? "BAD_FORMAT" : "MISSING");
  if (next === "RECEIPT_RECORDED" && !HASH_RE.test(evidence.receipt_sha256 ?? "")) bad("receipt_sha256", hasOwn(evidence, "receipt_sha256") ? "BAD_FORMAT" : "MISSING");
  if ((next === "ACCEPTED" || next === "REJECTED") && !HASH_RE.test(evidence.review_sha256 ?? "")) bad("review_sha256", hasOwn(evidence, "review_sha256") ? "BAD_FORMAT" : "MISSING");
  if (next === "STOPPED_UNCERTAIN" && !nonEmpty("reason")) bad("reason", hasOwn(evidence, "reason") ? "BAD_FORMAT" : "MISSING");
  if (next === "CANCELLED" && from === "READY") { if (evidence.withdrawn !== true) bad("withdrawn", hasOwn(evidence, "withdrawn") ? "BAD_FORMAT" : "MISSING"); if (!nonEmpty("reason")) bad("reason", hasOwn(evidence, "reason") ? "BAD_FORMAT" : "MISSING"); }
  else if (next === "CANCELLED" && evidence.cancel_confirmed !== true) bad("cancel_confirmed", hasOwn(evidence, "cancel_confirmed") ? "BAD_FORMAT" : "MISSING");
}

function initialTip(base) { return sha256Hex(canonicalJson({ task_spec_sha256: base.task_spec_sha256, payload_sha256: base.payload_sha256 })); }

export async function loadState(baseDir, task_id, attempt = 1, opts = {}) {
  try { return await loadStateInner(baseDir, task_id, attempt, opts); } catch (error) { throw recordError(error, "loadState"); }
}

// PKG-5 Round 4 (R3-2): a delivery confirmation is written only after its DELIVERING reservation was persisted. A confirmation that survives while the replayed history holds NO reservation
// is evidence that dispatch history was removed. It is never read as "nothing was dispatched": the task is HISTORY_BLOCKED, so neither status-based eligibility nor migrate-history
// (whose operator flag cannot override surviving evidence) can reset the consumed reservation. Nothing is deleted or rewritten. Not a tamper-resistance system (see KNOWN_LIMITS).
async function assertNoOrphanConfirmation(io, baseDir, task_id, attempt) {
  if (await lstatOrNull(deliveryConfirmPath(baseDir, task_id, attempt)) !== null) throw historyBlocked(`a delivery confirmation (${path.basename(deliveryConfirmPath(baseDir, task_id, attempt))}) survives but this task's history shows no reservation: dispatch history was removed; the task is not dispatchable and migrate-history cannot reset it. Reconcile it or create a new task id`);
}
async function loadStateInner(baseDir, task_id, attempt, opts) {
  const io = fsFor(opts);
  const base = await readTaskRecord(baseDir, task_id, attempt, opts);
  if (!base) fail("NOT_FOUND", "task record not found");
  if (base.task_id !== task_id || base.attempt !== attempt || base.status !== "READY" || base.dispatch_count !== 0 || base.history.length !== 0 || (base.version ?? 1) !== 1) fail("CORRUPT", "base record identity or initial state is invalid");
  const state = { ...base, status: "READY", dispatch_count: 0, history: [], version: 1, tip_sha256: initialTip(base) };
  const dir = transitionsDir(baseDir, task_id, attempt);
  const marked = await historyMarkerPresent(io, baseDir, task_id, attempt, base);
  let names;
  try { names = await io.readdir(dir); }
  catch (error) {
    if (fsCode(error) !== "ENOENT") throw error;
    if (marked) fail("CORRUPT", "required transition history directory is missing"); // D4: never reset to READY
    await assertNoOrphanConfirmation(io, baseDir, task_id, attempt);
    return { ...state, history_unverified: true }; // legacy record, history cannot be confirmed: readable, not dispatchable
  }
  const entries = names.filter((name) => !/^\.entry-.*\.tmp$/.test(name)).sort();
  for (const name of entries) if (!/^\d{6}\.json$/.test(name)) fail("CORRUPT", "unexpected transition file");
  for (const name of entries) {
    const expected = state.version + 1;
    if (name !== entryName(expected)) fail("CORRUPT", "transition version gap or duplicate");
    let entry, sourceText;
    try { sourceText = await io.readFile(path.join(dir, name), "utf8"); }
    catch (error) { throw error; }
    try { entry = JSON.parse(sourceText); } catch { fail("CORRUPT", "transition file is invalid JSON"); }
    try {
      if (sourceText !== `${JSON.stringify(entry, null, 2)}\n`) fail("CORRUPT", "transition file bytes differ from the published format");
      const required = ["schema", "task_id", "attempt", "version", "prev_version", "from", "to", "evidence", "at", "task_spec_sha256", "prev_sha256", "entry_sha256"];
      if (!isPlainObject(entry) || !equalJson(Reflect.ownKeys(entry).sort(), required.sort())) fail("CORRUPT", "transition entry fields are invalid");
      strictField("entry", entry);
      if (entry.schema !== "awos-transition-v1" || entry.task_id !== task_id || entry.attempt !== attempt || entry.version !== expected || entry.prev_version !== state.version || entry.from !== state.status || entry.task_spec_sha256 !== base.task_spec_sha256 || entry.prev_sha256 !== state.tip_sha256) fail("CORRUPT", "transition chain mismatch");
      if (!isValidUtcTimestamp(entry.at)) fail("CORRUPT", "transition timestamp is invalid");
      const { entry_sha256, ...unsigned } = entry;
      if (!HASH_RE.test(entry_sha256) || sha256Hex(canonicalJson(unsigned)) !== entry_sha256) fail("CORRUPT", "transition hash mismatch");
      validateEvidence(entry.to, entry.evidence, entry.at, entry.from, true);
      transitionInner(state, entry.to, entry.evidence, true);
    } catch { fail("CORRUPT", "transition failed verification"); }
    state.history.push({ from: entry.from, to: entry.to, evidence: entry.evidence, at: entry.at });
    state.status = entry.to;
    state.version = entry.version;
    state.tip_sha256 = entry.entry_sha256;
    if (entry.to === "DELIVERING") state.dispatch_count += 1;
  }
  if (state.dispatch_count === 0) await assertNoOrphanConfirmation(io, baseDir, task_id, attempt);
  return state;
}

function conflictFor(state, next, evidence) {
  if (next === "RECEIPT_RECORDED") {
    const prior = state.history.find((h) => h.to === "RECEIPT_RECORDED");
    if (prior && prior.evidence.receipt_sha256 !== evidence?.receipt_sha256) transitionFail("RECEIPT_CONFLICT", state.status, next, "receipt_sha256", "CONFLICT");
  }
  if (next === "ACCEPTED" || next === "REJECTED") {
    const prior = state.history.find((h) => h.to === "ACCEPTED" || h.to === "REJECTED");
    if (prior && (prior.to !== next || prior.evidence.review_sha256 !== evidence?.review_sha256)) transitionFail("VERDICT_CONFLICT", state.status, next, "review_sha256", "CONFLICT");
  }
}

export async function persistTransition(baseDir, task_id, attempt, expectedVersion, next, evidence = {}, opts = {}) {
  try { return await persistTransitionInner(baseDir, task_id, attempt, expectedVersion, next, evidence, opts); } catch (error) { throw recordError(error, "persistTransition"); }
}

async function persistTransitionInner(baseDir, task_id, attempt, expectedVersion, next, evidence, opts) {
  const io = fsFor(opts);
  const state = await loadState(baseDir, task_id, attempt, opts);
  if (state.history_unverified === true) fail("HISTORY_UNVERIFIED", "the transition history of this legacy record cannot be confirmed; it is not dispatchable until migrated with explicit confirmation");
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) invalid("expectedVersion", "must be a positive integer");
  if (state.version === expectedVersion + 1 && state.history.at(-1)?.to === next) {
    let sameEvidence;
    try { sameEvidence = equalJson(state.history.at(-1).evidence, evidence); }
    catch { invalid("evidence", "must contain only strict JSON data"); }
    if (sameEvidence) return { result: "DUPLICATE_SAME", version: state.version, record: state };
  }
  conflictFor(state, next, evidence);
  if (state.version !== expectedVersion) fail("VERSION_CONFLICT", "transition version conflict");
  if (!STATES.includes(next) || !LEGAL.has(`${state.status}->${next}`)) transitionFail("ILLEGAL_TRANSITION", state.status, next, null, "ILLEGAL_PAIR");
  const at = isPlainObject(evidence) && hasOwn(evidence, "at") ? evidence.at : validOptions(opts);
  if (next === "DELIVERING") {
    if (taskSpecSha256(state) !== state.task_spec_sha256) fail("HASH_MISMATCH", "task specification hash mismatch");
    await assertReplacementEligible(baseDir, state, opts); // D6: the same shared check at the reservation point, for every caller
    const now = validOptions(opts);
    const validity = authorizationValidity(state, now); // PKG-4: mandatory finite validity; legacy records without it stay readable but cannot be delivered
    if (validity === "AUTH_INVALID") fail("AUTH_INVALID", "authorization has no valid finite expiry");
    if (validity === "AUTH_EXPIRED") fail("AUTH_EXPIRED", "authorization has expired");
    if (state.dispatch_count >= (state.max_dispatches ?? 1)) fail("DISPATCH_LIMIT", "maximum dispatches reached");
  }
  validateEvidence(next, evidence, at, state.status);
  transition(state, next, evidence);
  const entry = { schema: "awos-transition-v1", task_id, attempt, version: state.version + 1, prev_version: state.version, from: state.status, to: next, evidence, at, task_spec_sha256: state.task_spec_sha256, prev_sha256: state.tip_sha256 };
  entry.entry_sha256 = sha256Hex(canonicalJson(entry));
  const dir = transitionsDir(baseDir, task_id, attempt);
  const temp = path.join(dir, `.entry-${randomUUID()}.tmp`);
  const final = path.join(dir, entryName(entry.version));
  const published = await atomicPublish(io, dir, temp, final, `${JSON.stringify(entry, null, 2)}\n`, "persistTransition", async () => {
    const checked = await loadState(baseDir, task_id, attempt, opts);
    if (checked.version !== entry.version || checked.tip_sha256 !== entry.entry_sha256) fail("CORRUPT", "published transition verification failed");
    return checked;
  });
  if (published.exists) {
    const winner = await loadState(baseDir, task_id, attempt, opts);
    if (winner.version === expectedVersion + 1 && winner.history.at(-1)?.to === next && equalJson(winner.history.at(-1).evidence, evidence)) return { result: "DUPLICATE_SAME", version: winner.version, record: winner };
    fail("VERSION_CONFLICT", "another writer published this version");
  }
  const record = published.verified;
  return { result: "PERSISTED", version: record.version, record, durability: published.durability };
}

function authorizationValidity(state, now) {
  const until = state.authorization_valid_until_utc;
  if (typeof until !== "string" || !isValidUtcTimestamp(until)) return "AUTH_INVALID";
  return Date.parse(now) >= Date.parse(until) ? "AUTH_EXPIRED" : null;
}

export async function checkDispatchAllowed(baseDir, task_id, attempt = 1, opts = {}) {
  try {
    const state = await loadState(baseDir, task_id, attempt, opts);
    const now = validOptions(opts);
    let code = "READY", detail;
    if (state.status === "STOPPED_UNCERTAIN" || state.status === "DELIVERING") code = "UNCERTAIN";
    else if (state.history_unverified === true) code = "HISTORY_UNVERIFIED";
    else if (state.status === "READY" && state.attempt > 1 && (detail = await replacementEligibility(baseDir, state, opts)).ok === false) code = "REPLACEMENT_BLOCKED"; // D6: no execution qualification for an ineligible replacement
    else if (state.status !== "READY" || state.dispatch_count >= (state.max_dispatches ?? 1)) code = "ALREADY_DISPATCHED";
    else if (taskSpecSha256(state) !== state.task_spec_sha256) code = "HASH_MISMATCH";
    else if (authorizationValidity(state, now) !== null) code = authorizationValidity(state, now);
    return { ok: code === "READY", code, reason: code === "READY" ? "dispatch allowed" : code === "REPLACEMENT_BLOCKED" ? detail.reason : code.toLowerCase().replaceAll("_", " "), version: state.version, status: state.status, redispatch_allowed: code === "READY" && state.dispatch_count === 0 };
  } catch (error) {
    if (error instanceof LedgerError && ["CORRUPT", "NOT_FOUND", "IO_ERROR"].includes(error.code)) return { ok: false, code: error.code, reason: error.code === "IO_ERROR" ? `filesystem error ${error.detail.fs_code}` : error.message, version: null, status: null, redispatch_allowed: false };
    throw recordError(error, "checkDispatchAllowed");
  }
}

export async function recoverTask(baseDir, task_id, attempt = 1, opts = {}) {
  try {
    let state = await loadState(baseDir, task_id, attempt, opts);
    if (state.status === "DELIVERING") {
      const result = await persistTransition(baseDir, task_id, attempt, state.version, "STOPPED_UNCERTAIN", { reason: "recovered after interruption: dispatch state unknown", recovered: true }, opts);
      state = result.record;
    }
    const actions = { READY: "READY_TO_DELIVER", DISPATCHED: "AWAIT_RECEIPT", RECEIPT_RECORDED: "AWAIT_VERDICT", CANCEL_REQUESTED: "AWAIT_CANCEL_CONFIRMATION", STOPPED_UNCERTAIN: "RECONCILE_MANUALLY", ACCEPTED: "NONE", REJECTED: "NONE", CANCELLED: "NONE" };
    const allowed = state.status === "READY" ? await checkDispatchAllowed(baseDir, task_id, attempt, opts) : { ok: false, code: null, redispatch_allowed: false };
    // PKG-5 Phase C (A1): READY_TO_DELIVER is shown only when dispatch is actually allowed; otherwise the blocking code is named instead of a misleading prompt.
    const action = state.status === "READY" && !allowed.ok ? "READY_NOT_DISPATCHABLE" : actions[state.status];
    return { status: state.status, version: state.version, action, redispatch_allowed: allowed.redispatch_allowed, ...(action === "READY_NOT_DISPATCHABLE" ? { blocked_by: allowed.code } : {}) };
  } catch (error) { throw recordError(error, "recoverTask"); }
}
