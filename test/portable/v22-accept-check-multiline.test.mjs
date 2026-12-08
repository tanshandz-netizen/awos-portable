// Lead-authored regression test (P3-T4-R1): the order requires multi-line imports to be detected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkImports } from '../../core/v22-accept-check.mjs';

const found = (text, options = {}) => checkImports([{ path: 'p.mjs', text }], options).violations.map(v => [v.line, v.specifier, v.reason]);

test('multi-line import with the specifier on a later line is reported on that line', () => {
  assert.deepEqual(found('import {\n  q\n} from "lodash";'), [[3, 'lodash', 'NON_NODE_IMPORT']]);
});
test('multi-line node: import is allowed, a following bare import is reported', () => {
  assert.deepEqual(found('import {\n  a,\n  b\n} from "node:path";\nimport {\n x\n} from "evil";'), [[7, 'evil', 'NON_NODE_IMPORT']]);
});
test('multi-line export-from is reported', () => {
  assert.deepEqual(found('export {\n a\n} from "lodash";'), [[3, 'lodash', 'NON_NODE_IMPORT']]);
});
test('allow_relative is honoured for a multi-line import', () => {
  assert.deepEqual(found('import {\n q\n} from "./rel.mjs";', { allow_relative: ['./rel.mjs'] }), []);
});
test('an open export without a specifier does not swallow a later unrelated string', () => {
  assert.deepEqual(found('export {\n a\n};\nconst s = "x";'), []);
  assert.deepEqual(found('export { a };\nconst s = "x";'), []);
});
test('single-line forms still behave as before', () => {
  assert.deepEqual(found('import q from "lodash";\nimport w from "node:fs";'), [[1, 'lodash', 'NON_NODE_IMPORT']]);
});
