# 正则引擎选择建议

## 默认：浏览器原生 JavaScript RegExp

适合常见正则表达式、交互式调试和普通文本。原生实现通常有很好的 JIT 优化；当前项目将它放在 Worker 中，避免普通匹配循环占用 UI 线程；编辑表达式时复用 Worker 内缓存的文本，仅在测试文本变化时重新发送文本。

它仍然是回溯引擎。对于 `(a+)+$` 一类存在灾难性回溯风险的模式，Worker 超时终止只能保护页面不被长期阻塞，无法提供线性时间保证。

## 大文本 / 不可信正则：RE2 或 RE2-WASM

RE2 使用受限语法换取可预测的线性时间匹配；它不支持反向引用和前瞻断言等需要回溯的功能。`google/re2-wasm` 提供了浏览器 WASM 绑定；`@adguard/re2-wasm` 在此基础上增加可配置的最大内存限制。适合大文本扫描、用户输入正则或需要限制 ReDoS 风险的场景。

参考：
- <https://github.com/google/re2-wasm>
- <https://www.npmjs.com/package/@adguard/re2-wasm>

项目提供 `js/engines/re2-wasm-adapter.example.js`。把库打包为本地 Worker bundle 并暴露 `self.RE2` 后，在 `localEngines[].scripts` 中先加载 bundle、再加载 adapter 即可；引擎配置增加 `flavor: 're2'` 可在切换引擎时自动选择对应语法配置。

注意：项目中内置的 `re2` flavor 只是语法子集配置，不会自动调用 RE2-WASM；必须把真实适配器加入 `localEngines`。

## PCRE2 语法：PCRE2-WASM

当需要递归、子程序、PCRE 特定语法时可接入 PCRE2-WASM。不同项目封装 API 不一样，通常需要异步初始化，并且编译对象可能占用显式 WASM 内存。适配器应在 `initialize()` 初始化运行时、`dispose()` 释放编译实例。

参考：<https://github.com/Q-org/pcre2-wasm>

## Python / Java / .NET / Go / Rust

若只为常见模式提供编辑便利，可以用 `RegexrFlavors` 做有限语法转换。但字符类、Unicode、边界、断言、量词和替换语义仍可能不一致。

若必须保证行为一致，应使用对应语言运行时执行，前端通过统一 JSON API 接入；不要把一份 JavaScript RegExp 伪装成所有语言的正则引擎。
