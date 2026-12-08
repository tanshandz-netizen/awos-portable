export class RouterError extends Error {
  constructor(code, message) { super(message); this.name = 'RouterError'; this.code = code; }
}

export const TIERS = Object.freeze({ luna: 1, sol: 2, astra: 3 });
export const EFFORT_LADDER = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
const ALL_EFFORTS = [...EFFORT_LADDER, 'ultra'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = field => { throw new RouterError('INVALID_INPUT', `Invalid ${field}`); };
const utc = value => {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{3}))?Z$/.exec(value);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const ms = m[7] === undefined ? 0 : Number(m[7]);
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return false;
  const monthDays = [31, 28 + Number(month === 2 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)), 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > monthDays[month - 1]) return false;
  const stamp = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  return Number.isFinite(stamp) && stamp === Date.parse(value);
};

export function parseModelId(id) {
  if (typeof id !== 'string') return null;
  const match = /^gpt-(\d+(?:\.\d+)?)-(luna|sol|astra|terra)$/.exec(id);
  if (!match) return null;
  const versionParts = match[1].split('.').map(Number);
  if (versionParts.length === 1) versionParts.push(0);
  return { family: match[2], version: match[1], versionParts };
}

export function compareVersions(a, b) {
  const x = Array.isArray(a) ? a : a.versionParts;
  const y = Array.isArray(b) ? b : b.versionParts;
  return (x[0] - y[0]) || ((x[1] ?? 0) - (y[1] ?? 0));
}

export function normalizeCatalog(host) {
  if (!isObject(host) || !Array.isArray(host.providers)) throw new RouterError('BAD_CATALOG', 'catalog.providers must be an array');
  const candidates = [], excluded = [];
  for (const provider of host.providers) {
    const id = provider?.providerInstanceId;
    if (provider?.canRunChildTask !== true || !Array.isArray(provider?.constraints) || provider.constraints.length) {
      excluded.push({ provider: id, model: '*', code: 'PROVIDER_DISABLED', detail: 'Provider cannot run a child task' });
      continue;
    }
    for (const model of provider.models ?? []) {
      const parsed = parseModelId(model.id);
      const option = ['reasoningEffort', 'effort', 'reasoning_effort'].map(key => model.options?.find(item => item.id === key)).find(Boolean);
      candidates.push({ provider: id, model: model.id, family: parsed?.family ?? null, version: parsed?.version ?? null, versionParts: parsed?.versionParts ?? null, efforts: Array.isArray(option?.values) ? [...option.values] : [], default_effort: option?.default ?? null });
    }
  }
  excluded.sort((a, b) => String(a.provider).localeCompare(String(b.provider)));
  return { candidates, excluded };
}

function validate(request, ctx) {
  if (!isObject(request)) fail('request');
  const keys = new Set(['task_id', 'difficulty', 'risk', 'size', 'dependencies', 'acceptance', 'needs_write', 'capabilities', 'require_fallback', 'prefer_newest', 'allow_ultra', 'prefer_model']);
  for (const key of Object.keys(request)) if (!keys.has(key)) fail(`request.${key}`);
  if (typeof request.task_id !== 'string' || !/^AWOS-[A-Za-z0-9._-]+$/.test(request.task_id)) fail('request.task_id');
  for (const [key, values] of Object.entries({ difficulty: ['routine', 'moderate', 'complex', 'hard'], risk: ['low', 'medium', 'high'], size: ['small', 'medium', 'large'], dependencies: ['none', 'some', 'many'], acceptance: ['mechanical', 'tests', 'judgment'] })) if (!values.includes(request[key])) fail(`request.${key}`);
  if (typeof request.needs_write !== 'boolean') fail('request.needs_write');
  for (const key of ['require_fallback', 'prefer_newest', 'allow_ultra']) if (key in request && typeof request[key] !== 'boolean') fail(`request.${key}`);
  if ('prefer_model' in request && typeof request.prefer_model !== 'string') fail('request.prefer_model');
  if ('capabilities' in request && (!Array.isArray(request.capabilities) || request.capabilities.some(x => typeof x !== 'string'))) fail('request.capabilities');
  if (!isObject(ctx)) fail('ctx');
  if (!isObject(ctx.catalog) || !Array.isArray(ctx.catalog.providers)) fail('ctx.catalog');
  if (!isObject(ctx.providers) || !isObject(ctx.providers.providers)) fail('ctx.providers');
  const auth = ctx.authorization;
  if (!isObject(auth)) fail('ctx.authorization');
  if (!Array.isArray(auth.providers) || auth.providers.some(x => typeof x !== 'string')) fail('ctx.authorization.providers');
  if (!Array.isArray(auth.models) || auth.models.some(x => typeof x !== 'string')) fail('ctx.authorization.models');
  if (Object.hasOwn(auth, 'max_effort') ? !ALL_EFFORTS.includes(auth.max_effort) : false) fail('ctx.authorization.max_effort'); // P4-B (R2-F09): a supplied value must be valid; only absence defaults
  if (!Array.isArray(auth.runtime_modes) || !auth.runtime_modes.length || auth.runtime_modes.some(x => !['approval-required', 'auto-accept-edits'].includes(x))) fail('ctx.authorization.runtime_modes');
  if (!Number.isInteger(auth.max_concurrency) || auth.max_concurrency < 1) fail('ctx.authorization.max_concurrency');
  if (!utc(auth.valid_until_utc)) fail('ctx.authorization.valid_until_utc'); // V2.3 PKG-4 (Owner policy 2026-12-08 00:53): validity is mandatory, finite and strictly formatted; missing/null/empty/malformed refuses dispatch
  if (!utc(ctx.now)) fail('ctx.now');
  if (!Number.isInteger(ctx.active_dispatches) || ctx.active_dispatches < 0) fail('ctx.active_dispatches');
  if (ctx.ledger_state !== null && (!isObject(ctx.ledger_state) || typeof ctx.ledger_state.status !== 'string' || !Number.isInteger(ctx.ledger_state.dispatch_count) || ctx.ledger_state.dispatch_count < 0)) fail('ctx.ledger_state');
}

export function route(request, ctx) {
  validate(request, ctx);
  const rejectGlobal = (code, reason) => ({ ok: false, code, reason, rejected: [] });
  const ledger = ctx.ledger_state;
  if (ledger && !(ledger.status === 'READY' && ledger.dispatch_count === 0)) return rejectGlobal(['STOPPED_UNCERTAIN', 'DELIVERING'].includes(ledger.status) ? 'UNCERTAIN' : 'ALREADY_DISPATCHED', 'Ledger does not permit dispatch');
  if (Date.parse(ctx.now) >= Date.parse(ctx.authorization.valid_until_utc)) return rejectGlobal('AUTH_EXPIRED', 'Authorization expired'); // PKG-4: exactly-at-expiry is expired (was '>')
  if (ctx.active_dispatches >= ctx.authorization.max_concurrency) return rejectGlobal('CONCURRENCY_FULL', 'Concurrency limit reached');

  const { candidates, excluded } = normalizeCatalog(ctx.catalog);
  const rejected = [...excluded];
  const auth = ctx.authorization, caps = request.capabilities ?? [];
  const baseTier = { routine: 1, moderate: 1, complex: 2, hard: 3 }[request.difficulty];
  const required = Math.min(3, baseTier + Number(request.risk === 'high'));
  const prefBase = { routine: 1, moderate: request.size !== 'small' && request.dependencies !== 'none' ? 2 : 1, complex: 2, hard: 3 }[request.difficulty];
  const preferred = Math.min(3, prefBase + Number(request.risk === 'high'));
  const desired = Math.max(0, { routine: 0, moderate: 1, complex: 2, hard: 3 }[request.difficulty] + Number(request.size === 'large') + Number(request.dependencies === 'many') + Number(request.risk === 'high') - Number(request.acceptance === 'mechanical' && ['routine', 'moderate'].includes(request.difficulty)));
  const cap = ALL_EFFORTS.indexOf(auth.max_effort ?? 'high');
  const limit = Math.min(desired, cap);
  const effortFor = candidate => [...candidate.efforts].filter(x => ALL_EFFORTS.includes(x) && ALL_EFFORTS.indexOf(x) <= limit && (x !== 'ultra' || request.allow_ultra === true && auth.max_effort === 'ultra')).sort((a, b) => ALL_EFFORTS.indexOf(b) - ALL_EFFORTS.indexOf(a))[0];
  const providerFor = id => Object.values(ctx.providers.providers).find(x => x?.provider_instance === id);
  const eligible = [];
  for (const candidate of candidates) {
    const record = providerFor(candidate.provider), history = record?.models?.[candidate.model]?.run_history;
    let code, detail;
    if (!auth.providers.includes(candidate.provider)) code = 'PROVIDER_NOT_AUTHORIZED';
    else if (!record) code = 'PROVIDER_UNRECORDED';
    else if (!['AVAILABLE', 'AVAILABLE_LIMITED', 'DEGRADED'].includes(record.availability)) code = 'PROVIDER_GATED';
    else if (!candidate.family) code = 'NOT_ROUTABLE';
    else if (!auth.models.includes(candidate.model) && !auth.models.includes(candidate.family)) code = 'MODEL_NOT_AUTHORIZED';
    else if (candidate.family === 'terra' ? !caps.length || record.models?.[candidate.model]?.vision_input !== 'VERIFIED' : caps.length > 0) code = 'CAPABILITY_UNVERIFIED';
    else if (candidate.family !== 'terra' && TIERS[candidate.family] < required) code = 'TIER_TOO_LOW';
    else if (!effortFor(candidate)) code = 'EFFORT_NONE';
    if (code) rejected.push({ provider: candidate.provider, model: candidate.model, code, detail: detail ?? code });
    else eligible.push({ ...candidate, effort: effortFor(candidate), run_history: typeof history === 'string' && history !== 'none' ? 'recorded' : 'none' });
  }
  rejected.sort((a, b) => String(a.provider).localeCompare(String(b.provider)) || String(a.model).localeCompare(String(b.model)));
  const no = (code, extra = {}) => ({ ok: false, code, ...extra, rejected });
  const rank = (a, b) => (request.prefer_newest ? 0 : Number(b.run_history === 'recorded') - Number(a.run_history === 'recorded')) || compareVersions(b.versionParts, a.versionParts) || a.model.localeCompare(b.model);
  const familyCandidates = family => eligible.filter(x => x.family === family).sort(rank);
  let primary, chosen = null, tierReason = 'PREFERRED';
  if (request.prefer_model) {
    primary = eligible.find(x => x.model === request.prefer_model);
    if (!primary || (caps.length && primary.family !== 'terra')) return no('PREFERRED_MODEL_INELIGIBLE');
    chosen = TIERS[primary.family] ?? null;
    tierReason = chosen === null || chosen === preferred ? 'PREFERRED' : chosen > preferred ? 'ESCALATED' : 'DOWNGRADED';
  } else if (caps.length) primary = familyCandidates('terra')[0];
  else {
    for (const tier of [preferred, ...Array.from({ length: 3 - preferred }, (_, i) => preferred + i + 1), ...Array.from({ length: preferred - required }, (_, i) => preferred - i - 1)]) {
      const family = Object.keys(TIERS).find(key => TIERS[key] === tier);
      primary = familyCandidates(family)[0];
      if (primary) { chosen = tier; tierReason = tier === preferred ? 'PREFERRED' : tier > preferred ? 'ESCALATED' : 'DOWNGRADED'; break; }
    }
  }
  if (!primary) return no('NO_ELIGIBLE_MODEL');
  const firstUse = item => item.run_history === 'none';
  const primaryResult = { provider: primary.provider, model: primary.model, family: primary.family, version: primary.version, effort: primary.effort, runtime_mode: request.needs_write && auth.runtime_modes.includes('auto-accept-edits') ? 'auto-accept-edits' : auth.runtime_modes.includes('approval-required') ? 'approval-required' : 'auto-accept-edits', run_history: primary.run_history, first_use: firstUse(primary) };
  const minFallback = Math.max(1, required - Number(request.difficulty === 'hard'));
  const remaining = eligible.filter(x => x !== primary && (primary.family === 'terra' ? x.family === 'terra' : x.family !== 'terra' && TIERS[x.family] >= minFallback));
  const ordered = remaining.sort((a, b) => {
    const order = item => item.family === primary.family ? 0 : TIERS[item.family] > TIERS[primary.family] ? TIERS[item.family] - TIERS[primary.family] : 3 + TIERS[primary.family] - TIERS[item.family];
    return order(a) - order(b) || rank(a, b);
  });
  const fallback = ordered[0];
  if (!fallback && request.require_fallback !== false) return no('NO_FALLBACK', { primary_candidate: primaryResult });
  const reasons = [tierReason, request.prefer_model ? 'PREFERRED_MODEL' : request.prefer_newest ? 'NEWEST_PREFERRED' : familyCandidates(primary.family).some(x => x.run_history === 'recorded') ? 'HISTORY_PREFERRED' : 'VERSION_TIEBREAK'];
  if (cap < desired) reasons.push('EFFORT_CAPPED');
  const warnings = [];
  if (firstUse(primary)) warnings.push('FIRST_USE');
  if (request.needs_write && primaryResult.runtime_mode === 'approval-required') warnings.push('WRITE_NEEDS_APPROVAL');
  if (!fallback) warnings.push('NO_FALLBACK');
  return { ok: true, decision: { task_id: request.task_id, primary: primaryResult, fallback: fallback ? { provider: fallback.provider, model: fallback.model, family: fallback.family, version: fallback.version, effort: fallback.effort, run_history: fallback.run_history, first_use: firstUse(fallback) } : null, tiers: { required_min: required, preferred, chosen: primary.family === 'terra' ? null : chosen }, reasons, warnings }, rejected };
}
