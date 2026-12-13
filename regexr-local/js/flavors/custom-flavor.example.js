/*
 * Syntax profile extension template. Add this file to REGEXR_CONFIG.syntaxScripts.
 * Register a conversion into a real engine syntax, or leave the pattern unchanged
 * when the selected local/remote engine natively understands the syntax.
 */
(function () {
  'use strict';

  RegexrFlavors.register('custom-flavor', {
    label: '自定义语法',
    flags: ['g', 'i', 'm', 's', 'u'],
    prepare(pattern, flags) {
      return {
        pattern: String(pattern),
        flags: flags.filter((flag) => flag !== 'g').join('')
      };
    }
  });
})();
