/*
 * Adapter for a local bundle that exposes @adguard/re2-wasm as self.RE2.
 * Put the bundled RE2 script before this adapter in localEngines[].scripts.
 * The example is not enabled by default and must be tested against the exact
 * library version/bundle that you ship.
 */
(function () {
  'use strict';

  self.RegexrWorkerEngines.register({
    id: 're2-wasm',

    compile(pattern, flags, forceGlobal) {
      if (typeof self.RE2 !== 'function') {
        throw new Error('未找到 self.RE2；请先加载 RE2-WASM bundle');
      }
      let actualFlags = String(flags || '').replace(/[xU]/g, '');
      if (!actualFlags.includes('u')) actualFlags += 'u';
      if (forceGlobal && !actualFlags.includes('g')) actualFlags += 'g';
      return new self.RE2(pattern, actualFlags);
    },

    exec(compiled, text) { return compiled.exec(text); },
    getLastIndex(compiled) { return compiled.lastIndex; },
    setLastIndex(compiled, index) { compiled.lastIndex = index; },

    advanceStringIndex(text, index, unicode) {
      if (!unicode || index + 1 >= text.length) return index + 1;
      const first = text.charCodeAt(index);
      if (first < 0xD800 || first > 0xDBFF) return index + 1;
      const second = text.charCodeAt(index + 1);
      return second >= 0xDC00 && second <= 0xDFFF ? index + 2 : index + 1;
    }
  });
})();
