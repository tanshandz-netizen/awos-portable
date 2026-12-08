/*
 * Text-level acceptance lint, not a JavaScript parser. Comment handling is
 * line-wise and string literals are not tracked, so code-like text in strings
 * can be reported and comment delimiters inside strings can affect scanning.
 */
export class AcceptCheckError extends Error {
  constructor(code, message) { super(message); this.name = 'AcceptCheckError'; this.code = code; }
}

const invalid = message => { throw new AcceptCheckError('INVALID_INPUT', message); };
const validPath = (path, directory = false) => {
  if (typeof path !== 'string' || !path.length || path.length > 200 || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false;
  const value = directory && path.endsWith('/') ? path.slice(0, -1) : path;
  return value.length > 0 && value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
};
const pathAllowed = (path, allowed) => allowed.some(item => item.endsWith('/') ? path.startsWith(item) : path === item);
const checkFiles = files => {
  if (!Array.isArray(files) || files.length < 1 || files.length > 50) invalid('files must contain 1..50 entries');
  for (const file of files) if (!file || typeof file !== 'object' || !validPath(file.path) || typeof file.text !== 'string') invalid('invalid file');
};
const codeLines = text => {
  const lines = text.split('\n'), output = [];
  let block = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]; let code = '', quote = '';
    if (!block && /^\s*\/\//.test(line)) { output.push({ line: i + 1, code: '' }); continue; }
    for (let j = 0; j < line.length; j++) {
      const c = line[j], n = line[j + 1];
      if (block) { if (c === '*' && n === '/') { block = false; j++; } continue; }
      if (quote) { code += c; if (c === '\\') { if (j + 1 < line.length) code += line[++j]; } else if (c === quote) quote = ''; continue; }
      if (c === '/' && n === '*') { block = true; j++; continue; }
      if (c === '/' && n === '/') break;
      if (c === '"' || c === "'" || c === '`') quote = c;
      code += c;
    }
    output.push({ line: i + 1, code });
  }
  return output;
};
const sortViolations = list => list.sort((a,b) => a.path.localeCompare(b.path) || a.line - b.line);

export function parseGitStatus(text) {
  if (typeof text !== 'string' || text.includes('\0')) throw new AcceptCheckError('INVALID_INPUT', 'status must be text without NUL');
  const result = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const match = /^([ MADRCU?!][ MADRCU?!]) (.+)$/.exec(line);
    if (!match || match[2].startsWith('"')) throw new AcceptCheckError('BAD_STATUS_LINE', `Invalid status line: ${line}`);
    const status = match[1], rename = status[0] === 'R' || status[0] === 'C';
    let path = match[2], from;
    if (rename) {
      const pair = /^(.+) -> (.+)$/.exec(path);
      if (!pair) throw new AcceptCheckError('BAD_STATUS_LINE', `Invalid rename line: ${line}`);
      from = pair[1]; path = pair[2];
      if (!validPath(from)) throw new AcceptCheckError('BAD_PATH', `Invalid path: ${from}`);
    } else if (path.includes(' -> ')) throw new AcceptCheckError('BAD_STATUS_LINE', `Unexpected rename syntax: ${line}`);
    if (path.includes('\\') || path.includes('\0')) throw new AcceptCheckError('BAD_STATUS_LINE', `Unsupported path: ${path}`);
    if (!validPath(path)) throw new AcceptCheckError('BAD_PATH', `Invalid path: ${path}`);
    result.push(rename ? { status, path, from } : { status, path });
  }
  return result;
}

export function checkWorktree(entries, allowedPaths) {
  if (!Array.isArray(entries) || !Array.isArray(allowedPaths) || allowedPaths.length < 1 || allowedPaths.length > 50 || allowedPaths.some(x => !validPath(x, true)) || new Set(allowedPaths).size !== allowedPaths.length) invalid('invalid worktree inputs');
  const out = [], tracked = [], collisionSet = new Set([...entries.flatMap(x => [x?.path, x?.from]), ...allowedPaths.filter(x => !x.endsWith('/'))].filter(x => typeof x === 'string'));
  const folded = new Map();
  for (const path of collisionSet) { const key = path.toLowerCase(); if (!folded.has(key)) folded.set(key, []); folded.get(key).push(path); }
  const collisions = [...folded.values()].filter(xs => xs.length > 1).map(xs => xs.sort()).sort((a,b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  for (const entry of entries) {
    if (!entry || typeof entry.status !== 'string' || entry.status.length !== 2 || !validPath(entry.path) || ((entry.status[0] === 'R' || entry.status[0] === 'C') && !validPath(entry.from))) invalid('invalid status entry');
    if (!pathAllowed(entry.path, allowedPaths)) out.push({ path: entry.path, status: entry.status, reason: 'OUTSIDE_ALLOWED_PATHS' });
    if (entry.from !== undefined && !pathAllowed(entry.from, allowedPaths)) out.push({ path: entry.from, status: entry.status, reason: 'RENAME_SOURCE_OUTSIDE_ALLOWED_PATHS' });
    if (entry.status !== '??' && entry.status !== '!!') tracked.push({ path: entry.path, status: entry.status });
  }
  out.sort((a,b) => a.path.localeCompare(b.path)); tracked.sort((a,b) => a.path.localeCompare(b.path));
  return { ok: !out.length && !tracked.length && !collisions.length, out_of_scope: out, tracked_changes: tracked, case_collisions: collisions };
}

export function checkImports(files, options = {}) {
  checkFiles(files);
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalid('invalid options');
  const allow = options.allow_relative ?? [];
  if (!Array.isArray(allow) || allow.some(x => typeof x !== 'string')) invalid('invalid allow_relative');
  const violations = [];
  for (const file of files) {
    const lines = codeLines(file.text); let pending = false;
    for (const { line, code } of lines) {
      const combined = pending ? `${pending}\n${code}` : code;
      const imports = [...combined.matchAll(/\b(?:import|export)\s+(?:[^;]*?\s+from\s*)?["']([^"']+)["']/g)];
      for (const m of imports) if (!m[1].startsWith('node:') && !allow.includes(m[1])) violations.push({ path:file.path,line,specifier:m[1],reason:'NON_NODE_IMPORT' });
      const dynamic = [...code.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)];
      for (const m of dynamic) {
        const literal = /^(?:["'`])([^"'`]+)(?:["'`])$/.exec(m[1].trim());
        violations.push({ path:file.path,line,specifier:literal?.[1] ?? null,reason:'DYNAMIC_IMPORT' });
      }
      const requires = [...code.matchAll(/\brequire\s*\(\s*(["'`])([^"'`]+)\1\s*\)/g)];
      for (const m of requires) violations.push({ path:file.path,line,specifier:m[2],reason:'REQUIRE' });
      pending = /\b(?:import|export)\b/.test(combined) && !/["'`;]/.test(combined) ? combined : false; // LEAD_CORRECTED (P3-T4-R1): keep a multi-line statement open until its specifier or a semicolon
    }
  }
  sortViolations(violations); return { ok: violations.length === 0, violations };
}

export function checkForbiddenApis(files) {
  checkFiles(files);
  const violations = [];
  const patterns = [
    ['fs', new RegExp('\\bnode:' + 'fs(?:/promises)?\\b|\\breadFile' + 'Sync\\b|\\bwriteFile' + 'Sync\\b')],
    ['network', new RegExp('\\bnode:(?:http|https|http2|net|tls|dgram|dns)\\b|\\bfetch\\s*\\(|\\bXMLHttp' + 'Request\\b|\\bWeb' + 'Socket\\b')],
    ['process', new RegExp('\\bnode:child_' + 'process\\b|\\bchild_' + 'process\\b')],
    ['env', new RegExp('\\bprocess\\.' + 'env\\b')],
    ['clock', new RegExp('\\bDate\\s*\\.\\s*' + 'now\\b|\\bnew\\s+' + 'Date\\b|\\bperformance\\s*\\.\\s*now\\b|\\bprocess\\.hr' + 'time\\b')],
    ['random', new RegExp('\\bMath\\s*\\.\\s*' + 'random\\b|\\brandom' + 'UUID\\b|\\brandom' + 'Bytes\\b')]
  ];
  for (const file of files) for (const { line, code } of codeLines(file.text)) for (const [category, pattern] of patterns) {
    const match = pattern.exec(code);
    if (match) violations.push({ path:file.path,line,api:match[0],category,reason:`FORBIDDEN_${category.toUpperCase()}_API` });
  }
  violations.sort((a,b) => a.path.localeCompare(b.path) || a.line - b.line || a.api.localeCompare(b.api));
  return { ok: violations.length === 0, violations };
}

export function checkAll(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('invalid input');
  const entries = parseGitStatus(input.status_text);
  const worktree = checkWorktree(entries, input.allowed_paths);
  const imports = checkImports(input.files, { allow_relative: input.allow_relative ?? [] });
  const pure = input.pure_paths ?? [];
  if (!Array.isArray(pure) || pure.some(p => !input.files.some(f => f.path === p))) invalid('pure_paths must name supplied files');
  const api = pure.length ? checkForbiddenApis(input.files.filter(f => pure.includes(f.path))) : { ok:true, violations:[] };
  return { ok:worktree.ok && imports.ok && api.ok, out_of_scope:worktree.out_of_scope, tracked_changes:worktree.tracked_changes, case_collisions:worktree.case_collisions, import_violations:imports.violations, api_violations:api.violations };
}
