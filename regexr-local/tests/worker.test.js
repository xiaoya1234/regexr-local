const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function createWorkerHarness() {
  const messages = [];
  const self = {
    postMessage(message) { messages.push(message); }
  };
  const context = {
    self,
    performance: { now: () => Date.now() },
    importScripts(source) {
      if (source === './regex-flavors.js') {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/regex-flavors.js'), 'utf8'), context);
        return;
      }
      if (source === './test-engine.js') {
        vm.runInContext(`
          self.testEngineInitialized = 0;
          self.RegexrWorkerEngines.register({
            id: 'test-engine',
            async initialize() { self.testEngineInitialized++; },
            compile(pattern, flags, forceGlobal) {
              const actualFlags = forceGlobal && !flags.includes('g') ? flags + 'g' : flags;
              return new RegExp(pattern, actualFlags);
            },
            exec(regex, text) { return regex.exec(text); },
            getLastIndex(regex) { return regex.lastIndex; },
            setLastIndex(regex, index) { regex.lastIndex = index; },
            advanceStringIndex(text, index, unicode) { return index + (unicode && text.codePointAt(index) > 0xFFFF ? 2 : 1); },
            dispose() { self.testEngineDisposed = (self.testEngineDisposed || 0) + 1; }
          });
        `, context);
        return;
      }
      throw new Error('Unexpected importScripts path: ' + source);
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/regex-worker.js'), 'utf8'), context);

  async function waitFor(type, id) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const found = messages.find((message) => message.type === type && message.id === id);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    throw new Error('Worker message timeout: ' + type + ' #' + id);
  }

  function send(data) {
    self.onmessage({ data });
  }

  return { self, context, messages, send, waitFor };
}

test('worker performs match, on-demand detail, and extractive replacement', async () => {
  const worker = createWorkerHarness();
  worker.send({
    type: 'run', id: 1, hasText: true,
    text: 'before #6F9955 middle #F2F3F4 after',
    pattern: '#([0-9A-Fa-f]{6})', flags: 'g', flavor: 'javascript', engineId: 'native-js',
    maxStored: 100, maxIterations: 1000, timeBudget: 2000
  });
  const result = await worker.waitFor('result', 1);
  assert.equal(result.count, 2);
  assert.equal(result.buffer.byteLength, result.stored * 2 * Uint32Array.BYTES_PER_ELEMENT);
  const indices = new Uint32Array(result.buffer, 0, result.stored * 2);
  assert.equal(indices[0], 7);

  worker.send({ type: 'detail', id: 2, index: 7 });
  const detail = await worker.waitFor('detail', 2);
  assert.equal(detail.found, true);
  assert.deepEqual(Array.from(detail.captures), ['6F9955']);

  worker.send({
    type: 'replace', id: 3,
    replacement: '<color name="palette_$&">$1</color>\\n',
    maxIterations: 1000, maxOutputLength: 10000, timeBudget: 2000
  });
  const replace = await worker.waitFor('replace', 3);
  assert.equal(replace.result, '<color name="palette_#6F9955">6F9955</color>\n<color name="palette_#F2F3F4">F2F3F4</color>\n');
});

test('worker lazily loads a pluggable engine and initializes it once', async () => {
  const worker = createWorkerHarness();
  const baseRequest = {
    type: 'run', hasText: true, text: 'a1 a2', pattern: 'a\\d', flags: 'g', flavor: 'javascript',
    engineId: 'test-engine', engineScripts: ['./test-engine.js'], maxStored: 20, maxIterations: 100,
    timeBudget: 2000
  };
  worker.send({ ...baseRequest, id: 10 });
  const first = await worker.waitFor('result', 10);
  assert.equal(first.count, 2);
  assert.equal(worker.self.testEngineInitialized, 1);

  worker.send({ ...baseRequest, id: 11, hasText: false, engineScripts: [] });
  const second = await worker.waitFor('result', 11);
  assert.equal(second.count, 2);
  assert.equal(worker.self.testEngineInitialized, 1);
});
