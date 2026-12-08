const CODES = [
  'PLAN_NOT_OK','JUDGEMENT_NOT_BEFORE_ROUTER','ROUTER_NOT_OK','ROUTER_TARGET_MISMATCH','RUNTIME_MODE_INVALID',
  'AUTH_TASK_ID_MISMATCH','AUTH_PARENT_LINK','AUTH_CREATES_OWNER_AUTHORITY','AUTH_HASH_MISMATCH','ORDER_HASH_MISMATCH',
  'AUTH_SCOPE_MISMATCH','LEDGER_STATE_UNEXPECTED','SLOT_CAPACITY','BASIS_MISSING','BASIS_TASK_MISMATCH',
  'BASIS_NOT_BEFORE_DISPATCH','BASIS_NOT_FROM_SPEC','BASIS_EMPTY','BASIS_HASH_DRIFT','BASIS_CORRECTION_INVALID','BASIS_USES_WORKER_HELPERS'
];
export const CHECK_CODES = Object.freeze(CODES);
// P5-A-R1 (V1C-F01): one shared definition of the check set and of the severity of every check, used by the producers and the verifier.
// M2-T02: version 3 adds the mandatory Provider instance consistency check (31 checks). Version 2 records are history only and never deliver.
export const CHECK_SET_VERSION = 3;
export const CONSISTENCY_CODES = Object.freeze(['PARENT_CHILD_NOT_LISTED','DISPATCH_ATTEMPTS_EXCEEDED','ORDER_HEADER_MISMATCH','SOFT_LIMIT_MISMATCH','READ_SCOPE_MISMATCH','WRITE_PATH_MISMATCH','ORDER_PATH_OUTSIDE_SCOPE','PROJECT_DIR_MISMATCH','BASIS_SPEC_HASH_MISMATCH']);
export const PROVIDER_PREFLIGHT_CODE = 'PROVIDER_INSTANCE_MISMATCH';
export const ALL_CHECK_CODES = Object.freeze([...CODES, ...CONSISTENCY_CODES, PROVIDER_PREFLIGHT_CODE]);
export const CHECK_SEVERITY = Object.freeze(Object.fromEntries(ALL_CHECK_CODES.map(c => [c, c === 'BASIS_USES_WORKER_HELPERS' ? 'WARN' : 'BLOCK'])));
export class FlowError extends Error {
  constructor(message = 'Invalid input') { super(message); this.name = 'FlowError'; this.code = 'INVALID_INPUT'; }
}

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function shape(v, keys) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) throw new FlowError();
  const actual = Object.keys(v);
  if (actual.length !== keys.length || keys.some(k => !own(v, k))) throw new FlowError();
}
function str(v) { if (typeof v !== 'string') throw new FlowError(); }
function bool(v) { if (typeof v !== 'boolean') throw new FlowError(); }
function integer(v, min) { if (!Number.isInteger(v) || v < min) throw new FlowError(); }
// M2-T01: one strict UTC rule for producer and verifier. This module may not import (pure, no ambient capabilities), so the rule is the same
// predicate as isValidUtcTimestamp in v22-ledger.mjs (that module's imports are restricted to built-in modules); a test compares the two on a wide matrix.
export function isStrictUtcTimestamp(s) {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(s);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}
function timestamp(v) { str(v); if (!isStrictUtcTimestamp(v)) throw new FlowError(); }
function hex(v) { str(v); if (!/^[0-9a-f]{64}$/.test(v)) throw new FlowError(); }
function strings(v, min, max) { if (!Array.isArray(v) || v.length < min || v.length > max) throw new FlowError(); v.forEach(str); }
function validate(d) {
  shape(d, ['as_of_utc','task_id','plan','judgement','router','task_record','order_sha256','authorization','basis','slots','ledger']);
  timestamp(d.as_of_utc); str(d.task_id); if (!/^AWOS-[A-Za-z0-9._-]+$/.test(d.task_id)) throw new FlowError();
  shape(d.plan,['ok','package_id','mode','task_id']); bool(d.plan.ok); str(d.plan.package_id); if (!['worker','direct'].includes(d.plan.mode)) throw new FlowError(); if (d.plan.task_id !== null) str(d.plan.task_id);
  shape(d.judgement,['task_id','recorded_utc','recorded_before_router_run']); str(d.judgement.task_id); timestamp(d.judgement.recorded_utc); bool(d.judgement.recorded_before_router_run);
  shape(d.router,['ok','task_id','run_utc','primary']); bool(d.router.ok); str(d.router.task_id); timestamp(d.router.run_utc); shape(d.router.primary,['model','effort','runtime_mode']); str(d.router.primary.model); str(d.router.primary.effort); str(d.router.primary.runtime_mode);
  shape(d.task_record,['task_id','authorization_id','target','runtime_mode','allowed_paths','task_spec_sha256','payload_sha256','status','version','created_utc']);
  str(d.task_record.task_id); str(d.task_record.authorization_id); shape(d.task_record.target,['provider_instance','model','reasoning_effort']); str(d.task_record.target.provider_instance); str(d.task_record.target.model); str(d.task_record.target.reasoning_effort); str(d.task_record.runtime_mode); strings(d.task_record.allowed_paths,1,50); hex(d.task_record.task_spec_sha256); hex(d.task_record.payload_sha256); str(d.task_record.status); integer(d.task_record.version,1); timestamp(d.task_record.created_utc);
  hex(d.order_sha256); shape(d.authorization,['parent','child']); shape(d.authorization.parent,['authorization_id','task_id']); str(d.authorization.parent.authorization_id); str(d.authorization.parent.task_id); shape(d.authorization.child,['task_id','authorization_id','parent_authorization_id','creates_new_owner_authority','task_spec_sha256','payload_sha256','scope']);
  const a=d.authorization.child; str(a.task_id); str(a.authorization_id); str(a.parent_authorization_id); bool(a.creates_new_owner_authority); hex(a.task_spec_sha256); hex(a.payload_sha256); shape(a.scope,['model','reasoning_effort','runtime_mode','write_paths']); str(a.scope.model); str(a.scope.reasoning_effort); str(a.scope.runtime_mode); strings(a.scope.write_paths,1,50);
  if (d.basis !== null) { shape(d.basis,['task_id','kind','created_utc','expectations_derived_from','uses_worker_helpers','items','corrections']); str(d.basis.task_id); if (!['CODE_HIDDEN_TESTS','CHECKLIST'].includes(d.basis.kind)) throw new FlowError(); timestamp(d.basis.created_utc); str(d.basis.expectations_derived_from); bool(d.basis.uses_worker_helpers); if (!Array.isArray(d.basis.items)||d.basis.items.length>30) throw new FlowError(); d.basis.items.forEach(x=>{shape(x,['path','sha256','current_sha256']);str(x.path);hex(x.sha256);hex(x.current_sha256);}); if (!Array.isArray(d.basis.corrections)||d.basis.corrections.length>50) throw new FlowError(); d.basis.corrections.forEach(x=>{shape(x,['utc','path','old_sha256','new_sha256','reason','attribution']);timestamp(x.utc);str(x.path);hex(x.old_sha256);hex(x.new_sha256);str(x.reason);str(x.attribution);}); }
  shape(d.slots,['capacity','occupied_by_others']); integer(d.slots.capacity,1); integer(d.slots.occupied_by_others,0); shape(d.ledger,['deliver_utc']); if (d.ledger.deliver_utc !== null) timestamp(d.ledger.deliver_utc);
}
function timeKey(v) { const m=v.match(/^(.*?)(?:\.(\d{1,3}))?Z$/); return `${m[1]}.${(m[2]||'').padEnd(3,'0')}Z`; }
export function checkPreflight(dossier) {
  validate(dossier);
  const d=dossier, r=d.task_record, a=d.authorization.child, p=d.basis, codes=[], skipped=new Set();
  const add=(code,detail)=>codes.push({code,severity:CHECK_SEVERITY[code],detail});
  const sorted=x=>[...x].sort();
  if (!d.plan.ok||d.plan.mode!=='worker'||d.plan.task_id!==d.task_id) add(CODES[0],'Plan is not a matching worker plan.');
  if (d.judgement.task_id!==d.task_id||!d.judgement.recorded_before_router_run||timeKey(d.judgement.recorded_utc)>timeKey(d.router.run_utc)) add(CODES[1],'Judgement is not recorded before routing.');
  if (!d.router.ok||d.router.task_id!==d.task_id) add(CODES[2],'Router result is not successful for this task.');
  if (r.target.model!==d.router.primary.model||r.target.reasoning_effort!==d.router.primary.effort) add(CODES[3],'Task target differs from router target.');
  if (!['approval-required','auto-accept-edits'].includes(r.runtime_mode)||r.runtime_mode!==d.router.primary.runtime_mode||r.runtime_mode!==a.scope.runtime_mode) add(CODES[4],'Runtime mode is invalid or inconsistent.');
  if (a.task_id!==d.task_id||r.task_id!==d.task_id||r.authorization_id!==a.authorization_id) add(CODES[5],'Task and child authorization ids differ.');
  if (a.parent_authorization_id!==d.authorization.parent.authorization_id) add(CODES[6],'Child authorization parent link differs.');
  if (a.creates_new_owner_authority!==false) add(CODES[7],'Child authorization creates Owner authority.');
  if (a.task_spec_sha256!==r.task_spec_sha256||a.payload_sha256!==r.payload_sha256) add(CODES[8],'Authorization hashes differ from task record.');
  if (d.order_sha256!==r.payload_sha256) add(CODES[9],'Order hash differs from task payload.');
  if (a.scope.model!==r.target.model||a.scope.reasoning_effort!==r.target.reasoning_effort||JSON.stringify(sorted(a.scope.write_paths))!==JSON.stringify(sorted(r.allowed_paths))) add(CODES[10],'Authorization scope differs from task record.');
  if ((d.ledger.deliver_utc===null&&r.status!=='READY')||(d.ledger.deliver_utc!==null&&r.status!=='DELIVERING')) add(CODES[11],'Ledger and task status differ.');
  if (d.slots.occupied_by_others+1>d.slots.capacity) add(CODES[12],'Worker slot capacity is exceeded.');
  if (p===null) { add(CODES[13],'Independent acceptance basis is missing.'); CODES.slice(14).forEach(c=>skipped.add(c)); }
  else {
    if (p.task_id!==d.task_id) add(CODES[14],'Acceptance basis task id differs.');
    if ((d.ledger.deliver_utc!==null&&timeKey(p.created_utc)>=timeKey(d.ledger.deliver_utc))||(d.ledger.deliver_utc===null&&timeKey(p.created_utc)>timeKey(d.as_of_utc))) add(CODES[15],'Acceptance basis was not created before dispatch.');
    if (p.expectations_derived_from!=='TASK_ORDER') add(CODES[16],'Acceptance expectations are not from task order.');
    if (!p.items.length) add(CODES[17],'Acceptance basis has no items.');
    const drift=p.items.filter(i=>i.current_sha256!==i.sha256&&!p.corrections.some(c=>c.path===i.path&&c.new_sha256===i.current_sha256)).map(i=>i.path).sort();
    if (drift.length) add(CODES[18],`Acceptance basis hash drift: ${drift.join(',')}`);
    const paths=new Set(p.items.map(i=>i.path)), allowed=new Set(['IMPLEMENTATION_DEFECT','TEST_FIXTURE_DEFECT','SPEC_AMBIGUITY','ENVIRONMENT','LEAD_EXPECTATION_ERROR']);
    if (p.corrections.some(c=>c.reason.trim().length<10||!allowed.has(c.attribution)||!paths.has(c.path)||c.old_sha256===c.new_sha256)) add(CODES[19],'Acceptance basis correction is invalid.');
    if (p.uses_worker_helpers) add(CODES[20],'Acceptance basis uses worker helpers.');
  }
  const passed=CODES.filter(c=>!skipped.has(c)&&!codes.some(f=>f.code===c));
  return {ok:!codes.some(f=>f.severity==='BLOCK'),findings:codes,passed};
}

// ---- P5-A-R1: deterministic cross-record consistency checks (formerly the Lead scripts path-check and cross-check) ----
function strArray(v, max = 200) { if (!Array.isArray(v) || v.length > max) throw new FlowError(); v.forEach(str); }
function validateConsistency(d) {
  // PKG-5 Round 2 (D6): an optional `attempt` makes the order header check exact ('(attempt N)'); without it the legacy prefix check applies (the flow CLI always supplies it).
  const hasAttempt = d && typeof d === 'object' && own(d, 'attempt');
  shape(d, ['task_id','order_text','parent','child','task_record','basis', ...(hasAttempt ? ['attempt'] : [])]);
  if (hasAttempt) integer(d.attempt, 1);
  str(d.task_id); str(d.order_text); if (d.order_text.length > 200000) throw new FlowError();
  shape(d.parent, ['authorization_id','children','dispatch_accounting']); str(d.parent.authorization_id);
  if (!d.parent.children || typeof d.parent.children !== 'object' || Array.isArray(d.parent.children) || Object.getPrototypeOf(d.parent.children) !== Object.prototype) throw new FlowError();
  Object.values(d.parent.children).forEach(str);
  shape(d.parent.dispatch_accounting, ['authorized_objectives','authorized_dispatch_attempts','actual_dispatch_attempts']);
  integer(d.parent.dispatch_accounting.authorized_objectives, 0); integer(d.parent.dispatch_accounting.authorized_dispatch_attempts, 0); integer(d.parent.dispatch_accounting.actual_dispatch_attempts, 0);
  shape(d.child, ['task_id','authorization_id','parent_authorization_id','scope']); str(d.child.task_id); str(d.child.authorization_id); str(d.child.parent_authorization_id);
  shape(d.child.scope, ['model','reasoning_effort','runtime_mode','soft_timeout_minutes','project_dir','work_read_scope','write_paths','read_allowlist']);
  str(d.child.scope.model); str(d.child.scope.reasoning_effort); str(d.child.scope.runtime_mode); integer(d.child.scope.soft_timeout_minutes, 1); str(d.child.scope.project_dir);
  strArray(d.child.scope.work_read_scope); strArray(d.child.scope.write_paths); strArray(d.child.scope.read_allowlist);
  shape(d.task_record, ['task_id','target','runtime_mode','allowed_paths','soft_timeout_minutes','payload_sha256']); str(d.task_record.task_id);
  shape(d.task_record.target, ['model','reasoning_effort']); str(d.task_record.target.model); str(d.task_record.target.reasoning_effort); str(d.task_record.runtime_mode);
  strArray(d.task_record.allowed_paths); integer(d.task_record.soft_timeout_minutes, 1); hex(d.task_record.payload_sha256);
  if (d.basis !== null) { shape(d.basis, ['spec_sha256']); hex(d.basis.spec_sha256); }
}
// PKG-5 Round 3 (D10): the canonical order header is the single line that starts at column 0 with `Task id: `. Exactly one such line must exist; it may be preceded only by blank lines
// and at most one Markdown title line (`# ...`). Returns null for anything else (zero or several header lines, text before the header, malformed attempt label).
export function parseOrderHeader(text) {
  if (typeof text !== 'string') return null;
  const lines = text.split('\n');
  const at = lines.map((l, i) => (l.startsWith('Task id: ') ? i : -1)).filter(i => i >= 0);
  if (at.length !== 1) return null;
  const before = lines.slice(0, at[0]).filter(l => l.trim() !== '');
  if (before.length > 1 || (before.length === 1 && !before[0].startsWith('# '))) return null;
  const m = /^Task id: (\S+) \(attempt ([1-9][0-9]{0,8})\)\. Own authorization id: ([^\s,]+),/.exec(lines[at[0]]);
  return m === null ? null : { task_id: m[1], attempt: Number(m[2]), authorization_id: m[3], line: lines[at[0]] };
}
// PKG-5 Round 4 (R3-3): the parent authorization named in the header must be the EXACT id, not a prefix of a longer token. The id is the whitespace-delimited token after
// "parent authorization "; at most one trailing sentence punctuation mark (. , ;) is dropped. Returns null when the phrase is missing or occurs other than once.
export function headerParentAuthorization(line) {
  if (typeof line !== 'string') return null;
  const found = [...line.matchAll(/(?:^|[\s,])parent authorization (\S+)/g)];
  if (found.length !== 1) return null;
  return found[0][1].replace(/[.,;]$/, '');
}
const sameSet = (a, b) => a.length === new Set(a).size && b.length === new Set(b).size && a.length === b.length && a.every(x => b.includes(x));
export function checkConsistency(input) {
  validateConsistency(input);
  const d = input, p = d.parent, c = d.child, s = c.scope, t = d.task_record, text = d.order_text, findings = [], skipped = new Set();
  const add = (code, detail) => findings.push({ code, severity: CHECK_SEVERITY[code], detail });
  const [C1,C2,C3,C4,C5,C6,C7,C8,C9] = CONSISTENCY_CODES;
  if (p.children[d.task_id] !== c.authorization_id || c.parent_authorization_id !== p.authorization_id || c.task_id !== d.task_id || t.task_id !== d.task_id) add(C1, 'Parent record does not list this task with this authorization id, or ids differ.');
  const acc = p.dispatch_accounting;
  if (!(acc.authorized_objectives >= 1 && acc.actual_dispatch_attempts + 1 <= acc.authorized_dispatch_attempts)) add(C2, 'Authorized dispatch attempts are used up or no objective is authorized.');
  // PKG-5 Round 3 (D10): the header is parsed as ONE canonical line, never searched for in the whole file (a quoted line later in the order cannot satisfy the check).
  const header = parseOrderHeader(text);
  const workerLine = text.split('\n').find(l => l.startsWith('Worker: ')) ?? '';
  if (header === null || header.task_id !== d.task_id || (own(d, 'attempt') && header.attempt !== d.attempt) || header.authorization_id !== c.authorization_id || headerParentAuthorization(header.line) !== p.authorization_id || !workerLine.includes(`${t.target.model}, reasoning ${t.target.reasoning_effort}, runtimeMode ${t.runtime_mode}`) || s.model !== t.target.model || s.reasoning_effort !== t.target.reasoning_effort || s.runtime_mode !== t.runtime_mode) add(C3, 'Order header differs from the task record or the authorization.');
  if (t.soft_timeout_minutes !== s.soft_timeout_minutes || !text.includes(`Soft time limit: ${t.soft_timeout_minutes} minutes`)) add(C4, 'Soft time limit differs between task record, authorization and order.');
  const lines = text.split('\n'), READ = 'You may read, read-only: ';
  const readLine = lines.find(l => l.startsWith(READ));
  if (readLine === undefined || s.work_read_scope.length !== 1 || s.work_read_scope[0] !== readLine.slice(READ.length)) add(C5, 'Authorization work read scope differs from the order read line.');
  const wi = lines.findIndex(l => l.startsWith('## 1. Allowed writes'));
  const listed = []; if (wi >= 0) for (let i = wi + 1; i < lines.length && lines[i].startsWith('- '); i++) listed.push(lines[i].slice(2).trimEnd());
  if (wi < 0 || !sameSet(listed, t.allowed_paths) || !sameSet(listed, s.write_paths)) add(C6, 'Write paths differ between order, task record and authorization.');
  const bi = lines.findIndex(l => l.startsWith('## 1.'));
  const items = new Set(); for (const raw of (s.work_read_scope[0] ?? '').split(',')) { const w = raw.trim().split(/\s+/)[0] ?? ''; const x = w.endsWith('.') ? w.slice(0, -1) : w; if (x) items.add(x); }
  for (const x of [...s.write_paths, ...s.read_allowlist]) items.add(x);
  const outside = new Set();
  if (bi >= 0) for (const sentence of lines.slice(bi).join('\n').split(/\n|(?<=[.;])\s+/)) {
    if (/\b(do not|don't|never|must not)\b/i.test(sentence)) continue;
    for (const tok of sentence.match(/(?:state\/communication|\.awos-pilot)\/[A-Za-z0-9._\/-]*[A-Za-z0-9_]/g) ?? []) if (![...items].some(i => tok.startsWith(i) || i.startsWith(tok + '/') || i === tok)) outside.add(tok);
  }
  if (outside.size) add(C7, `Order paths outside the read and write scope: ${[...outside].sort().join(',')}`);
  const pm = lines.map(l => l.match(/^Issued by .* for the project (.+)$/)).find(Boolean);
  const proj = pm ? (pm[1].endsWith('.') ? pm[1].slice(0, -1) : pm[1]) : null;
  if (proj === null || proj !== s.project_dir) add(C8, 'Order project directory differs from the authorization.');
  if (d.basis === null) skipped.add(C9); else if (d.basis.spec_sha256 !== t.payload_sha256) add(C9, 'Acceptance basis spec hash differs from the order hash.');
  const passed = CONSISTENCY_CODES.filter(x => !skipped.has(x) && !findings.some(f => f.code === x));
  return { ok: !findings.some(f => f.severity === 'BLOCK'), findings, passed };
}
export function combineResults(a, b) {
  for (const r of [a, b]) if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.ok !== 'boolean' || !Array.isArray(r.findings) || !Array.isArray(r.passed)) throw new FlowError();
  return { ok: a.ok && b.ok, findings: [...a.findings, ...b.findings], passed: [...a.passed, ...b.passed] };
}

// ---- preflight record (the thing `deliver --preflight` verifies) ----
// Pure helpers, no I/O, no clock: the caller supplies "now". The record is Lead-produced evidence, not a host-level lock.
// PKG-5 Phase C (D1): a v2 record also binds the router authorization content, the child authorization content and the effective (earliest) expiry. The pure helpers
// still build and verify the original v1 shape when no binding is supplied (unchanged unit contract); the delivery gate (`ledger deliver`) ALWAYS supplies the expected
// bindings, so on the production path a v1 record, a missing binding or a changed authorization is refused and the preflight must be re-run.
export const PREFLIGHT_RECORD_SCHEMA = 'awos-preflight-run-v1';
export const PREFLIGHT_RECORD_SCHEMA_V2 = 'awos-preflight-run-v2';
export const PREFLIGHT_MAX_AGE_SECONDS = 1800;
const RECORD_KEYS = ['schema','check_set_version','task_id','attempt','as_of_utc','ledger_version','task_spec_sha256','payload_sha256','result'];
const BINDING_KEYS = ['router_authorization_sha256','child_authorization_sha256','effective_valid_until_utc'];
const RECORD_KEYS_V2 = [...RECORD_KEYS.slice(0, 8), ...BINDING_KEYS, 'result'];
// PKG-4 (item 9): the instant a preflight record taken at as_of_utc stops being deliverable. Pure; the 1800 s limit is unchanged. Used only for operator prompts, never to relax the limit.
export function preflightValidUntilUtc(asOfUtc) {
  timestamp(asOfUtc);
  // Pure integer calendar arithmetic (this module may not construct clock objects); sub-second input is truncated, which can only make the shown instant earlier, never later.
  const total = Math.floor(Date.parse(asOfUtc) / 1000) + PREFLIGHT_MAX_AGE_SECONDS, days = Math.floor(total / 86400), sec = total - days * 86400;
  const z = days + 719468, era = Math.floor(z / 146097), doe = z - era * 146097, yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)), mp = Math.floor((5 * doy + 2) / 153), d = doy - Math.floor((153 * mp + 2) / 5) + 1, m = mp < 10 ? mp + 3 : mp - 9, y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  const p2 = n => String(n).padStart(2, '0');
  return `${String(y).padStart(4, '0')}-${p2(m)}-${p2(d)}T${p2(Math.floor(sec / 3600))}:${p2(Math.floor((sec % 3600) / 60))}:${p2(sec % 60)}Z`;
}
// ---- PKG-5 Phase C (D1): effective authorization expiry ----
// The router authorization and the ledger task authorization each carry a validity. The effective limit is the EARLIEST of them: a later ledger
// expiry never extends an expired (or shorter) router authorization. Pure; the caller supplies "now". The router accepts only 0 or exactly 3 fractional
// digits while the ledger and this module accept 1-3, so each source is judged with its own syntax (documented in FORMATS.md).
export function isRouterUtcTimestamp(s) { return isStrictUtcTimestamp(s) && !/\.\d{1,2}Z$/.test(s); }
export function effectiveAuthorizationExpiry(input) {
  const router = input?.router_valid_until_utc, ledger = input?.ledger_valid_until_utc;
  if (!isRouterUtcTimestamp(router)) return { ok: false, code: 'AUTH_INVALID', source: 'router', message: 'router authorization has no valid finite expiry' };
  if (!isStrictUtcTimestamp(ledger)) return { ok: false, code: 'AUTH_INVALID', source: 'ledger', message: 'ledger task authorization has no valid finite expiry' };
  const routerFirst = Date.parse(router) <= Date.parse(ledger);
  return { ok: true, effective_valid_until_utc: routerFirst ? router : ledger, limited_by: routerFirst ? 'router' : 'ledger' };
}
// Exactly-at-expiry is expired.
export function authorizationExpired(effectiveUtc, nowUtc) {
  if (!isStrictUtcTimestamp(effectiveUtc) || !isStrictUtcTimestamp(nowUtc)) return true;
  return Date.parse(nowUtc) >= Date.parse(effectiveUtc);
}
export function buildPreflightRecord(result, context) {
  const bound = context && typeof context === 'object' && BINDING_KEYS.some(k => own(context, k));
  shape(context, ['task_id','attempt','as_of_utc','ledger_version','task_spec_sha256','payload_sha256', ...(bound ? BINDING_KEYS : [])]);
  if (bound) { hex(context.router_authorization_sha256); hex(context.child_authorization_sha256); timestamp(context.effective_valid_until_utc); }
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean' || !Array.isArray(result.findings) || !Array.isArray(result.passed)) throw new FlowError();
  timestamp(context.as_of_utc); integer(context.attempt, 1); integer(context.ledger_version, 1); hex(context.task_spec_sha256); hex(context.payload_sha256); str(context.task_id);
  return { schema: bound ? PREFLIGHT_RECORD_SCHEMA_V2 : PREFLIGHT_RECORD_SCHEMA, check_set_version: CHECK_SET_VERSION, task_id: context.task_id, attempt: context.attempt, as_of_utc: context.as_of_utc, ledger_version: context.ledger_version,
    task_spec_sha256: context.task_spec_sha256, payload_sha256: context.payload_sha256, ...(bound ? { router_authorization_sha256: context.router_authorization_sha256, child_authorization_sha256: context.child_authorization_sha256, effective_valid_until_utc: context.effective_valid_until_utc } : {}), result: { ok: result.ok, findings: result.findings, passed: result.passed } };
}
export function verifyPreflightRecord(record, expected) {
  const reasons = [];
  const bad = reason => { if (!reasons.includes(reason)) reasons.push(reason); };
  if (!record || typeof record !== 'object' || Array.isArray(record)) return { ok: false, reasons: ['NOT_AN_OBJECT'] };
  const keys = Object.keys(record);
  const requireBindings = BINDING_KEYS.some(k => own(expected, k)); // the delivery gate always supplies them
  const wantKeys = requireBindings ? RECORD_KEYS_V2 : RECORD_KEYS;
  if (keys.length !== wantKeys.length || wantKeys.some(k => !own(record, k))) bad('BAD_KEYS');
  if (record.schema !== (requireBindings ? PREFLIGHT_RECORD_SCHEMA_V2 : PREFLIGHT_RECORD_SCHEMA)) bad('BAD_SCHEMA');
  if (record.check_set_version !== CHECK_SET_VERSION) bad('CHECK_SET_VERSION_MISMATCH');
  if (record.task_id !== expected.task_id) bad('TASK_ID_MISMATCH');
  if (record.attempt !== expected.attempt) bad('ATTEMPT_MISMATCH');
  if (record.ledger_version !== expected.ledger_version) bad('LEDGER_VERSION_MISMATCH');
  if (record.task_spec_sha256 !== expected.task_spec_sha256) bad('TASK_SPEC_HASH_MISMATCH');
  if (record.payload_sha256 !== expected.payload_sha256) bad('PAYLOAD_HASH_MISMATCH');
  // PKG-5 Phase C (D1): the caller recomputes all three bindings from the CURRENT authorization files and the CURRENT ledger record at delivery time.
  const hexOk = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  if (requireBindings && (!hexOk(expected.router_authorization_sha256) || !hexOk(expected.child_authorization_sha256) || !isStrictUtcTimestamp(expected.effective_valid_until_utc))) bad('AUTHORIZATION_BINDING_MISSING');
  else if (requireBindings) {
    if (record.router_authorization_sha256 !== expected.router_authorization_sha256) bad('ROUTER_AUTHORIZATION_CHANGED');
    if (record.child_authorization_sha256 !== expected.child_authorization_sha256) bad('CHILD_AUTHORIZATION_CHANGED');
    if (record.effective_valid_until_utc !== expected.effective_valid_until_utc) bad('EFFECTIVE_EXPIRY_CHANGED');
    if (isStrictUtcTimestamp(expected.now) && authorizationExpired(expected.effective_valid_until_utc, expected.now)) bad('AUTHORIZATION_EXPIRED');
  }
  // M2-T01 order: 1-2 record format and real calendar time, 3 reference clock legal and finite (else reject, no age comparison), 4 age, 5 validity 0..max inclusive.
  const stamp = isStrictUtcTimestamp(record.as_of_utc) ? Date.parse(record.as_of_utc) : NaN;
  const now = isStrictUtcTimestamp(expected.now) ? Date.parse(expected.now) : NaN;
  // M3-T01: the age limit is validated here, not trusted from the caller. Omitted/undefined = 1800 default; otherwise a finite number 0..1800 (a caller may only shorten it).
  let maxAge = PREFLIGHT_MAX_AGE_SECONDS;
  if (expected.max_age_seconds !== undefined) {
    const m = expected.max_age_seconds;
    if (typeof m === 'number' && Number.isFinite(m) && m >= 0 && m <= PREFLIGHT_MAX_AGE_SECONDS) maxAge = m;
    else { bad('BAD_MAX_AGE'); maxAge = 0; }
  }
  if (!Number.isFinite(stamp)) bad('BAD_TIMESTAMP');
  if (!Number.isFinite(now)) bad('BAD_REFERENCE_CLOCK');
  if (Number.isFinite(stamp) && Number.isFinite(now)) {
    if (stamp > now) bad('FROM_THE_FUTURE');
    else if ((now - stamp) / 1000 > maxAge) bad('STALE'); // M4-T01: integer-ms age -> seconds, compared directly with the caller's seconds limit (no multiplication of the limit, no tolerance)
  }
  const res = record.result;
  if (!res || typeof res !== 'object' || Array.isArray(res) || typeof res.ok !== 'boolean' || !Array.isArray(res.findings) || !Array.isArray(res.passed)) { bad('RESULT_NOT_OK'); return { ok: false, reasons }; }
  const known = new Set(ALL_CHECK_CODES);
  const passed = res.passed;
  if (passed.some(c => typeof c !== 'string' || !known.has(c)) || new Set(passed).size !== passed.length) bad('PASSED_INVALID');
  const codes = [];
  for (const f of res.findings) {
    if (!f || typeof f !== 'object' || Array.isArray(f) || Object.keys(f).length !== 3 || !own(f, 'code') || !own(f, 'severity') || !own(f, 'detail') || typeof f.code !== 'string' || !known.has(f.code) || f.severity !== CHECK_SEVERITY[f.code] || typeof f.detail !== 'string' || codes.includes(f.code)) { bad('FINDING_INVALID'); continue; }
    codes.push(f.code);
  }
  if (codes.some(c => passed.includes(c))) bad('OUTCOME_CONFLICT');
  if (!ALL_CHECK_CODES.every(c => passed.includes(c) || codes.includes(c))) bad('CHECKS_NOT_ALL_RUN');
  const blocking = res.findings.some(f => f && f.severity !== 'WARN');
  if (blocking) bad('BLOCKING_FINDING');
  if (res.ok !== true || blocking) bad('RESULT_NOT_OK');
  return { ok: reasons.length === 0, reasons };
}

// ---- M1-T03: structured provider-instance consistency (task record vs router decision vs router authorization) ----
// Pure and name-agnostic: provider instance ids are compared as opaque strings, never against a hard-coded provider list.
// Deliberately NOT part of the 30-code preflight check set (no CHECK_SET_VERSION change); run it before a real dispatch.
// Owner-release truth for a provider is still judged from the Owner authorization records, not here.
export const PROVIDER_CHECK_CODES = Object.freeze(['PROVIDER_ID_INVALID', 'PROVIDER_ROUTER_MISMATCH', 'PROVIDER_NOT_AUTHORIZED']);
export function checkProviderConsistency(input) {
  shape(input, ['task_provider_instance', 'router_provider', 'authorized_providers']);
  strArray(input.authorized_providers, 50);
  const findings = [], add = (code, detail) => findings.push({ code, severity: 'BLOCK', detail });
  const valid = v => typeof v === 'string' && v.trim() === v && v.length > 0;
  const task = input.task_provider_instance, router = input.router_provider;
  if (!valid(task) || !valid(router) || !input.authorized_providers.every(valid)) add('PROVIDER_ID_INVALID', 'A provider instance id is empty, not a string, or has surrounding whitespace.');
  else {
    if (task !== router) add('PROVIDER_ROUTER_MISMATCH', 'Task record provider instance differs from the router decision primary provider.');
    if (!input.authorized_providers.includes(task)) add('PROVIDER_NOT_AUTHORIZED', 'Task record provider instance is not in the authorized provider list.');
  }
  return { ok: findings.length === 0, findings };
}

// ---- M2-T02: the same comparison as a mandatory preflight check (check set version 3, code PROVIDER_INSTANCE_MISMATCH, BLOCK) ----
// Compares the structured ids in task_record.target.provider_instance, the router's primary-route provider and the authorization's allowed list.
// Record consistency only: it does not prove Owner authorization authenticity or which Provider actually ran; the host providerInstanceId is verified separately before a real dispatch.
export function checkProviderInstance(input) {
  const inner = checkProviderConsistency(input);
  if (inner.ok) return { ok: true, findings: [], passed: [PROVIDER_PREFLIGHT_CODE] };
  return { ok: false, findings: [{ code: PROVIDER_PREFLIGHT_CODE, severity: CHECK_SEVERITY[PROVIDER_PREFLIGHT_CODE], detail: `Provider instance records are inconsistent: ${inner.findings.map(f => f.code).join(',')}` }], passed: [] };
}
