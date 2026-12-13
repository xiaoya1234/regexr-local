/*
 * Adapter template for a RegExp-compatible engine exposed as self.CustomRegex.
 * Load the engine's classic Worker bundle before this file in localEngines[].scripts.
 * This template is intentionally not enabled by default.
 */
(function () {
  'use strict';

  const Engine = self.CustomRegex;
  if (typeof Engine !== 'function') {
    throw new Error('请先加载引擎脚本，并把构造器暴露为 self.CustomRegex');
  }

  self.RegexrWorkerEngines.register({
    id: 'custom-regex',

    async initialize() {
      if (typeof Engine.initialize === 'function') await Engine.initialize();
    },

    compile(pattern, flags, forceGlobal) {
      let actualFlags = String(flags || '');
      if (forceGlobal && !actualFlags.includes('g')) actualFlags += 'g';
      return new Engine(pattern, actualFlags);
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
    },

    dispose(compiled) {
      if (compiled && typeof compiled.dispose === 'function') compiled.dispose();
    }
  });
})();
