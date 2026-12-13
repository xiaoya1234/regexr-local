const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const context = { self: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/regex-flavors.js'), 'utf8'), context);
const flavors = context.self.RegexrFlavors;

test('Python named group and backreference are translated', () => {
  const result = flavors.prepare('(?P<word>\\w+)-(?P=word)', 'g', 'python');
  assert.equal(result.pattern, '(?<word>\\w+)-\\k<word>');
  assert.doesNotThrow(() => new RegExp(result.pattern, result.flags));
});

test('.NET named capture and backreference are translated', () => {
  const result = flavors.prepare("(?'word'\\w+)\\k'word'", 'g', 'dotnet');
  assert.equal(result.pattern, '(?<word>\\w+)\\k<word>');
  assert.doesNotThrow(() => new RegExp(result.pattern, result.flags));
});

test('Java and PCRE2 quoted literals are escaped', () => {
  assert.equal(flavors.prepare('\\Qfoo.bar\\E', 'g', 'java').pattern, 'foo\\.bar');
  assert.equal(flavors.prepare('\\Qfoo.bar\\E', 'g', 'pcre2').pattern, 'foo\\.bar');
});

test('extended mode removes comments and insignificant whitespace', () => {
  assert.equal(flavors.prepare('a # comment\n b', 'gx', 'python').pattern, 'ab');
});

test('PCRE2 vertical line break escape is mapped', () => {
  assert.equal(flavors.prepare('a\\Rb', 'g', 'pcre2').pattern, 'a(?:\\r\\n|[\\n\\v\\f\\r\\u0085\\u2028\\u2029])b');
});

test('RE2 rejects look-around and backreferences', () => {
  assert.throws(() => flavors.prepare('(?<=a)b', 'g', 're2'), /RE2 不支持/);
  assert.throws(() => flavors.prepare('(a)\\1', 'g', 're2'), /RE2 不支持/);
});

test('PCRE2 ungreedy mode leaves group modifiers intact', () => {
  const result = flavors.prepare('(?:a+)(b{2})', 'gU', 'pcre2');
  assert.equal(result.pattern, '(?:a+?)(b{2}?)');
});

test('RE2 syntax profile transforms absolute anchors without rejecting its own transform', () => {
  const prepared = flavors.prepare('\\Aabc\\z', 'g', 're2');
  assert.match(prepared.pattern, /\(\?<!/);
  assert.match(prepared.pattern, /\(\?!/);
});
