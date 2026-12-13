const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/regex-api.js'), 'utf8'), { window });
const api = window.RegexrApi;

test('normalizes generic JSON match responses', () => {
  const result = api.normalizeResponse({
    ok: true,
    timeMs: 2.5,
    offsetUnit: 'utf16',
    matches: [{ index: 4, length: 3, groups: ['abc', { index: 4, length: 3 }] }]
  }, { mode: 'match' }, { offsetUnit: 'utf16' });
  assert.equal(result.time, 2.5);
  assert.equal(result.matches[0].index, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(result.matches[0].groups)), ['abc', { index: 4, length: 3 }]);
});

test('normalizes generic JSON extractive replacement responses', () => {
  const result = api.normalizeResponse({ ok: true, result: '<color>abc</color>\n', count: 1 }, { mode: 'replace' }, {});
  assert.equal(result.result, '<color>abc</color>\n');
  assert.equal(result.count, 1);
});
