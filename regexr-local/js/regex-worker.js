/*
 * Dedicated matching Worker with a small, pluggable engine contract.
 * Engine scripts are loaded lazily from REGEXR_CONFIG.localEngines[].scripts.
 */
importScripts('./regex-flavors.js');

const workerEngineMap = new Map();
const loadedEngineScripts = new Set();
const initializedEngines = new Set();

self.RegexrWorkerEngines = Object.freeze({
  register(adapter) {
    if (!adapter || !/^[a-z][a-z0-9_-]*$/i.test(adapter.id) ||
        typeof adapter.compile !== 'function' || typeof adapter.exec !== 'function' ||
        typeof adapter.getLastIndex !== 'function' || typeof adapter.setLastIndex !== 'function' ||
        typeof adapter.advanceStringIndex !== 'function') {
      throw new TypeError('引擎适配器需要 id、compile、exec、getLastIndex、setLastIndex、advanceStringIndex');
    }
    workerEngineMap.set(adapter.id, adapter);
  },
  get(id) {
    const adapter = workerEngineMap.get(id);
    if (!adapter) throw new Error('未注册的 Worker 正则引擎：' + id);
    return adapter;
  },
  list() { return [...workerEngineMap.keys()]; }
});

self.RegexrWorkerEngines.register({
  id: 'native-js',
  compile(pattern, flags, forceGlobal, flavor) {
    const prepared = self.RegexrFlavors.prepare(pattern, flags, flavor);
    let actualFlags = prepared.flags;
    if (forceGlobal && !actualFlags.includes('g')) actualFlags += 'g';
    return new RegExp(prepared.pattern, actualFlags);
  },
  exec(regex, text) { return regex.exec(text); },
  getLastIndex(regex) { return regex.lastIndex; },
  setLastIndex(regex, index) { regex.lastIndex = index; },
  advanceStringIndex(text, index, unicode) {
    if (!unicode || index + 1 >= text.length) return index + 1;
    const first = text.charCodeAt(index);
    if (first < 0xD800 || first > 0xDBFF) return index + 1;
    const second = text.charCodeAt(index + 1);
    return second >= 0xDC00 && second <= 0xDFFF ? index + 2 : index + 1;
  }
});

let savedText = '';
let savedLineCount = 0;
let savedPattern = '';
let savedFlags = '';
let savedFlavor = 'javascript';
let savedEngineId = 'native-js';

function dispose(adapter, compiled) {
  if (adapter && compiled != null && typeof adapter.dispose === 'function') {
    try { adapter.dispose(compiled); } catch (_) { /* release is best-effort */ }
  }
}

async function loadEngine(engineId, scripts, syntaxScripts) {
  for (const source of Array.isArray(syntaxScripts) ? syntaxScripts : []) {
    const path = String(source || '').trim();
    if (!path || loadedEngineScripts.has('syntax:' + path)) continue;
    importScripts(path);
    loadedEngineScripts.add('syntax:' + path);
  }
  for (const source of Array.isArray(scripts) ? scripts : []) {
    const path = String(source || '').trim();
    if (!path || loadedEngineScripts.has(path)) continue;
    importScripts(path);
    loadedEngineScripts.add(path);
  }

  const adapter = self.RegexrWorkerEngines.get(engineId || 'native-js');
  if (!initializedEngines.has(adapter.id)) {
    if (typeof adapter.initialize === 'function') await adapter.initialize();
    initializedEngines.add(adapter.id);
  }
  return adapter;
}

async function compile(adapter, pattern, flags, forceGlobal, flavor) {
  const compiled = await adapter.compile(pattern, flags, forceGlobal, flavor);
  if (compiled == null) throw new Error('正则引擎未返回编译实例');
  return compiled;
}

function exec(adapter, compiled, text) {
  const match = adapter.exec(compiled, text);
  if (match && typeof match.then === 'function') {
    throw new Error('引擎 exec() 必须同步返回匹配结果；异步初始化请放在 initialize() 中。');
  }
  return match;
}

function getError(error) {
  return { name: error && error.name || 'Error', message: error && error.message || String(error) };
}

async function runMatch(message) {
  const id = message.id;
  const startedAt = performance.now();
  let adapter = null;
  let compiled = null;
  let keepCompiled = false;

  try {
    if (message.hasText) {
      savedText = message.text || '';
      savedLineCount = savedText.length ? 1 : 0;
      for (let i = 0; i < savedText.length; i++) {
        if (savedText.charCodeAt(i) === 10) savedLineCount++;
      }
    }

    const text = savedText;
    const pattern = message.pattern || '';
    const flags = message.flags || '';
    const flavor = message.flavor || 'javascript';
    const engineId = message.engineId || 'native-js';
    adapter = await loadEngine(engineId, message.engineScripts, message.syntaxScripts);
    compiled = await compile(adapter, pattern, flags, true, flavor);

    const maxStored = Math.max(0, Number(message.maxStored) || 100000);
    const maxIterations = Math.max(1, Number(message.maxIterations) || 2000000);
    const timeBudget = Math.max(250, Number(message.timeBudget) || 9000);
    let indices = new Uint32Array(Math.min(maxStored, 512) * 2);
    const wasGlobal = flags.includes('g');
    const unicode = flags.includes('u');
    let stored = 0;
    let count = 0;
    let iterations = 0;
    let truncated = false;
    let match;

    while ((match = exec(adapter, compiled, text)) !== null) {
      count++;
      iterations++;

      if (stored < maxStored) {
        if (stored >= indices.length / 2) {
          const nextPairs = Math.min(maxStored, Math.max(1, indices.length / 2) * 2);
          const next = new Uint32Array(nextPairs * 2);
          next.set(indices);
          indices = next;
        }
        const offset = stored * 2;
        indices[offset] = match.index;
        indices[offset + 1] = match[0].length;
        stored++;
      }

      if (!wasGlobal) break;
      if (match[0].length === 0) {
        adapter.setLastIndex(compiled, adapter.advanceStringIndex(text, adapter.getLastIndex(compiled), unicode));
      }
      if (iterations >= maxIterations) {
        truncated = true;
        break;
      }
      if (iterations % 50000 === 0) {
        self.postMessage({ type: 'progress', id, count, stored, elapsed: performance.now() - startedAt });
        if (performance.now() - startedAt > timeBudget) {
          truncated = true;
          break;
        }
      }
    }

    if (iterations >= maxIterations) truncated = true;

    // Keep the latest compiled instance for efficient detail lookups.
    dispose(savedAdapter, savedCompiled);
    savedAdapter = adapter;
    savedCompiled = compiled;
    savedPattern = pattern;
    savedFlags = flags;
    savedFlavor = flavor;
    savedEngineId = engineId;
    keepCompiled = true;

    const elapsed = performance.now() - startedAt;
    // Transfer only the used range; otherwise the geometric growth buffer can
    // retain up to nearly 2x unused index memory on the UI thread.
    const usedIndices = stored === indices.length / 2
      ? indices
      : indices.subarray(0, stored * 2).slice();
    const resultBuffer = usedIndices.buffer;
    self.postMessage({
      type: 'result', id, count, stored, truncated, elapsed, lineCount: savedLineCount,
      buffer: resultBuffer
    }, [resultBuffer]);
  } catch (error) {
    self.postMessage({ type: 'result', id, error: getError(error) });
  } finally {
    if (!keepCompiled) dispose(adapter, compiled);
  }
}

let savedAdapter = null;
let savedCompiled = null;

async function runDetail(message) {
  try {
    const adapter = savedAdapter;
    const compiled = savedCompiled;
    if (!adapter || !compiled) throw new Error('当前没有可查询的已编译表达式');
    adapter.setLastIndex(compiled, message.index);
    const match = exec(adapter, compiled, savedText);
    if (!match || match.index !== message.index) {
      self.postMessage({ type: 'detail', id: message.id, index: message.index, found: false });
      return;
    }

    const captures = [];
    for (let i = 1; i < match.length; i++) {
      const value = match[i] == null ? null : String(match[i]);
      captures.push(value && value.length > 5000 ? value.slice(0, 5000) + '…（已截断）' : value);
    }
    const named = {};
    if (match.groups) {
      for (const key of Object.keys(match.groups)) {
        const value = match.groups[key] == null ? null : String(match.groups[key]);
        named[key] = value && value.length > 5000 ? value.slice(0, 5000) + '…（已截断）' : value;
      }
    }
    self.postMessage({ type: 'detail', id: message.id, index: message.index, found: true, captures, named });
  } catch (error) {
    self.postMessage({ type: 'detail', id: message.id, index: message.index, found: false, error: error.message });
  }
}

async function runReplace(message) {
  const startedAt = performance.now();
  let adapter = null;
  let compiled = null;
  try {
    adapter = await loadEngine(savedEngineId, []);
    compiled = await compile(adapter, savedPattern, savedFlags, true, savedFlavor);

    // Extractive replacement: unmatched source text is never appended.
    const global = savedFlags.includes('g');
    const unicode = savedFlags.includes('u');
    const replacementTemplate = decodeReplacementEscapes(message.replacement || '');
    let replacementTokens = null;
    const chunks = [];
    let chunk = '';
    let outputLength = 0;
    let count = 0;
    const maxOutputLength = Math.max(1, Number(message.maxOutputLength) || 50000000);
    const maxIterations = Math.max(1, Number(message.maxIterations) || 2000000);
    const timeBudget = Math.max(250, Number(message.timeBudget) || 9000);

    function append(value) {
      if (!value) return;
      if (outputLength + value.length > maxOutputLength) {
        throw new Error('替换结果超过 ' + maxOutputLength.toLocaleString() + ' 字符安全上限，请缩小匹配范围或简化模板。');
      }
      outputLength += value.length;
      chunk += value;
      if (chunk.length >= 8192) {
        chunks.push(chunk);
        chunk = '';
      }
    }

    let match;
    while ((match = exec(adapter, compiled, savedText)) !== null) {
      if (count >= maxIterations) {
        throw new Error('匹配数量超过安全处理上限 ' + maxIterations.toLocaleString() + ' 项，结果未生成。');
      }
      if (replacementTokens === null) {
        replacementTokens = compileReplacement(replacementTemplate, match.length - 1, !!match.groups);
      }
      append(expandReplacement(replacementTokens, match));
      count++;

      if (!global) break;
      if (match[0].length === 0) {
        adapter.setLastIndex(compiled, adapter.advanceStringIndex(savedText, adapter.getLastIndex(compiled), unicode));
      }
      if (count % 10000 === 0 && performance.now() - startedAt > timeBudget) {
        throw new Error('替换超时，结果未生成。请缩小文本范围或检查正则表达式。');
      }
    }

    if (chunk) chunks.push(chunk);
    self.postMessage({
      type: 'replace', id: message.id, result: chunks.join(''), count,
      elapsed: performance.now() - startedAt
    });
  } catch (error) {
    self.postMessage({ type: 'replace', id: message.id, error: error.message || String(error) });
  } finally {
    dispose(adapter, compiled);
  }
}

function decodeReplacementEscapes(value) {
  let result = '';
  for (let i = 0; i < value.length; i++) {
    const current = value[i];
    if (current !== '\\' || i + 1 >= value.length) {
      result += current;
      continue;
    }
    const next = value[++i];
    if (next === 'n') result += '\n';
    else if (next === 'r') result += '\r';
    else if (next === 't') result += '\t';
    else if (next === '\\') result += '\\';
    else result += '\\' + next;
  }
  return result;
}

function compileReplacement(template, captureCount, hasNamedGroups) {
  const tokens = [];
  let literal = '';
  const flush = () => {
    if (literal) { tokens.push({ type: 'text', value: literal }); literal = ''; }
  };

  for (let i = 0; i < template.length; i++) {
    if (template[i] !== '$' || i + 1 >= template.length) { literal += template[i]; continue; }
    const next = template[i + 1];
    if (next === '$') { literal += '$'; i++; }
    else if (next === '&') {
      flush(); tokens.push({ type: 'match' }); i++;
    } else if (next === '<' && hasNamedGroups) {
      const end = template.indexOf('>', i + 2);
      if (end === -1) literal += '$';
      else { flush(); tokens.push({ type: 'named', name: template.slice(i + 2, end) }); i = end; }
    } else if (next >= '0' && next <= '9') {
      const first = next.charCodeAt(0) - 48;
      const secondChar = template[i + 2];
      const second = secondChar >= '0' && secondChar <= '9' ? first * 10 + secondChar.charCodeAt(0) - 48 : -1;
      if (second > 0 && second <= captureCount) { flush(); tokens.push({ type: 'capture', index: second }); i += 2; }
      else if (first > 0 && first <= captureCount) { flush(); tokens.push({ type: 'capture', index: first }); i++; }
      else literal += '$';
    } else literal += '$';
  }
  flush();
  return tokens;
}

function expandReplacement(tokens, match) {
  let output = '';
  const named = match.groups;
  for (const token of tokens) {
    switch (token.type) {
      case 'text': output += token.value; break;
      case 'match': output += match[0]; break;
      case 'capture': output += match[token.index] == null ? '' : match[token.index]; break;
      case 'named': output += named && Object.prototype.hasOwnProperty.call(named, token.name)
        ? (named[token.name] == null ? '' : named[token.name]) : '$<' + token.name + '>'; break;
    }
  }
  return output;
}

async function handleMessage(message) {
  if (!message) return;
  if (message.type === 'run') return runMatch(message);
  if (message.type === 'detail') return runDetail(message);
  if (message.type === 'replace') return runReplace(message);
}

let messageQueue = Promise.resolve();
self.onmessage = function (event) {
  messageQueue = messageQueue.then(() => handleMessage(event.data)).catch((error) => {
    self.postMessage({ type: 'worker-error', error: getError(error) });
  });
};
