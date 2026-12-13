/*
 * Engine configuration. Add a local engine by adding its adapter script and ID.
 * All local engines execute inside the dedicated Worker.
 */
window.REGEXR_CONFIG = Object.assign({
  defaultLocalEngineId: 'native-js',
  syntaxScripts: [],                 // Optional scripts that register RegexrFlavors profiles
  localEngines: [
    {
      id: 'native-js',
      label: 'JavaScript · 原生 RegExp',
      flavor: 'javascript',           // Optional: automatically select a syntax profile
      scripts: [],
      flags: ['g', 'i', 'm', 's', 'u', 'y', 'x', 'U'],
      maxTextLength: 20000000,
      hint: '浏览器原生 RegExp，在独立 Worker 中执行。'
    }
    // Example: enable a real WASM engine after adding its adapter files:
    // {
    //   id: 're2-wasm',
    //   label: 'RE2 · 线性时间',
    //   scripts: ['./vendor/re2/re2.bundle.js', './js/engines/re2-adapter.js'],
    //   flags: ['g', 'i', 'm', 's', 'u'],
    //   maxTextLength: 20000000,
    //   hint: 'RE2 WASM：不支持反向引用和部分断言，但匹配时间有线性上界。'
    // }
  ],
  remote: {
    url: '',                         // Example: 'http://127.0.0.1:8787/regex'
    label: '远程 API',
    engineId: 'default',
    timeoutMs: 15000,
    maxTextLength: 2000000,
    offsetUnit: 'utf16',             // 'utf16' or 'codePoint'
    flags: ['g', 'i', 'm', 's'],
    headers: {},
    credentials: 'same-origin'
  }
}, window.REGEXR_CONFIG || {});
