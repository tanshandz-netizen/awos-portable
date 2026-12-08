import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AcceptCheckError, parseGitStatus, checkWorktree, checkImports, checkForbiddenApis, checkAll } from '../../core/v22-accept-check.mjs';

const err = (fn, code) => assert.throws(fn, e => e instanceof AcceptCheckError && e.code === code);
const file = (text, path = 'src/a.mjs') => ({ path, text });

for (const [name, text, want] of [
  ['modified',' M src/a.mjs',[{status:' M',path:'src/a.mjs'}]],
  ['added','A  src/a.mjs',[{status:'A ',path:'src/a.mjs'}]],
  ['untracked','?? src/a.mjs',[{status:'??',path:'src/a.mjs'}]],
  ['deleted',' D src/a.mjs',[{status:' D',path:'src/a.mjs'}]],
  ['renamed','R  old/a.mjs -> src/a.mjs',[{status:'R ',path:'src/a.mjs',from:'old/a.mjs'}]],
  ['ignored','!! cache/a',[{status:'!!',path:'cache/a'}]],
  ['empty','',[]],['trailing newline',' M a\n',[{status:' M',path:'a'}]]
]) test(`status ${name}`, () => assert.deepEqual(parseGitStatus(text), want));
for (const [name,text,code] of [['bad line','M x','BAD_STATUS_LINE'],['quoted',' M "x"','BAD_STATUS_LINE'],['backslash',' M a\\b','BAD_STATUS_LINE'],['bad path',' M ../x','BAD_PATH']]) test(`reject status ${name}`,()=>err(()=>parseGitStatus(text),code));
test('NUL is invalid status input',()=>err(()=>parseGitStatus(' M a\0b'),'INVALID_INPUT'));

test('file and directory allow matching',()=>assert(checkWorktree(parseGitStatus('?? src/a.mjs\n?? src/deep/b.mjs'),['src/']).ok));
test('directory prefix does not match a longer sibling',()=>assert.equal(checkWorktree(parseGitStatus('?? srcx/a'),['src/']).out_of_scope[0].path,'srcx/a'));
test('file allow match is exact',()=>assert(checkWorktree(parseGitStatus('?? a'),['a']).ok));
test('path matching is case sensitive',()=>assert.equal(checkWorktree(parseGitStatus('?? Src/a'),['src/']).ok,false));
test('outside path reason',()=>assert.deepEqual(checkWorktree(parseGitStatus('?? other/a'),['src/']).out_of_scope,[{path:'other/a',status:'??',reason:'OUTSIDE_ALLOWED_PATHS'}]));
test('rename source reason',()=>assert.deepEqual(checkWorktree(parseGitStatus('R  old/a -> src/a'),['src/']).out_of_scope,[{path:'old/a',status:'R ',reason:'RENAME_SOURCE_OUTSIDE_ALLOWED_PATHS'}]));
test('tracked changes excludes untracked and ignored',()=>assert.deepEqual(checkWorktree(parseGitStatus(' M src/a\n?? src/b\n!! src/c'),['src/']).tracked_changes,[{path:'src/a',status:' M'}]));
test('case-only collision reported',()=>assert.deepEqual(checkWorktree(parseGitStatus('?? src/A'),['src/a']).case_collisions,[['src/A','src/a']]));
test('invalid duplicate allow paths',()=>err(()=>checkWorktree([],['a','a']),'INVALID_INPUT'));

for (const [name,source,expected] of [
  ['static import',"import x from 'pkg';",['pkg']],['side effect',"import 'pkg';",['pkg']],['export from',"export { x } from 'pkg';",['pkg']],
  ['multiline',"import { x }\nfrom 'pkg';",['pkg']],['dynamic literal',"import('pkg');",['pkg']],['dynamic nonliteral','import(target);',[null]],['require',"require('pkg');",['pkg']],['backtick require','require(`pkg`);',['pkg']]
]) test(`import detection ${name}`,()=>assert.deepEqual(checkImports([file(source)]).violations.map(x=>x.specifier),expected));
test('node imports allowed and bare fs rejected',()=>assert.deepEqual(checkImports([file("import fs from 'node:fs';\nimport x from 'fs';")]).violations.map(x=>x.specifier),['fs']));
test('relative allowlist honoured',()=>assert(checkImports([file("import x from './x.mjs';")],{allow_relative:['./x.mjs']}).ok));
test('line comments ignored',()=>assert(checkImports([file("// import x from 'pkg';")]).ok));
test('block comments spanning lines ignored',()=>assert(checkImports([file("/* import x from 'pkg';\nrequire('bad'); */")]).ok));
test('trailing comments ignored',()=>assert(checkImports([file("const x = 1; // require('pkg')")]).ok));
test('import violation sorted by path and line',()=>assert.deepEqual(checkImports([file("require('z');\nimport 'a';",'z.mjs'),file("import 'b';",'a.mjs')]).violations.map(x=>[x.path,x.line]),[['a.mjs',1],['z.mjs',1],['z.mjs',2]]));

for (const [category, code] of [
  ['fs',"readFileSync('x')"],['fs',"import 'node:fs/promises'"],['network',"fetch('x')"],['network','new WebSocket(x)'],['network',"import 'node:http'"],
  ['process',"import 'node:child_process'"],['env','process.env.X'],['clock','Date.now()'],['clock','new Date()'],['clock','performance.now()'],['clock','process.hrtime()'],['random','Math.random()'],['random','randomUUID()'],['random','randomBytes(2)']
]) test(`forbidden API ${category} ${code}`,()=>assert.equal(checkForbiddenApis([file(code)]).violations[0]?.category,category));
test('forbidden API comments ignored and line sorted',()=>assert.deepEqual(checkForbiddenApis([file('// Date.now()\nprocess.env.X\nMath.random()')]).violations.map(x=>x.line),[2,3]));
test('checkAll combines worktree, import and API results',()=>{
  const result=checkAll({status_text:'?? src/a.mjs\n M outside',allowed_paths:['src/'],files:[file("import 'pkg';\nDate.now()")],pure_paths:['src/a.mjs']});
  assert.equal(result.ok,false); assert.equal(result.out_of_scope[0].reason,'OUTSIDE_ALLOWED_PATHS'); assert.equal(result.import_violations.length,1); assert.equal(result.api_violations[0].category,'clock');
});
test('checkAll rejects missing pure path',()=>err(()=>checkAll({status_text:'',allowed_paths:['a'],files:[file('x')],pure_paths:['missing']}),'INVALID_INPUT'));
test('input arrays may be deeply frozen',()=>{
  const input=Object.freeze({status_text:'?? src/a.mjs',allowed_paths:Object.freeze(['src/']),files:Object.freeze([Object.freeze(file("import 'node:fs';"))]),pure_paths:Object.freeze(['src/a.mjs'])});
  assert.equal(checkAll(input).api_violations.length,1);
});
test('deterministic outputs',()=>{const args=[file("import 'pkg';\nDate.now()")];assert.deepEqual(checkImports(args),checkImports(args));assert.deepEqual(checkForbiddenApis(args),checkForbiddenApis(args));});
test('source is import-free and avoids literal purity tokens',async()=>{
  const source=await readFile(new URL('../../core/v22-accept-check.mjs',import.meta.url),'utf8');
  assert.equal(/\bimport\s+(?:[^('"`]|$)/m.test(source),false);
  for(const token of ['node:fs','node:http','process.env','Date.now','new Date','Math.random','child_process','readFileSync','writeFileSync','XMLHttpRequest','WebSocket','randomUUID','randomBytes']) assert.equal(source.includes(token),false,token);
});
