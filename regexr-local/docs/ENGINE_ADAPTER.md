# 执行引擎接入契约

UI 不依赖具体正则引擎。所有本地 JS/WASM 引擎都在 Dedicated Worker 中通过适配器注册。

## 注册接口

```js
self.RegexrWorkerEngines.register({
  id: 'custom-engine',
  async initialize() {
    // 可在这里 await WASM runtime 初始化；每个 Worker 实例只调用一次。
  },
  compile(pattern, flags, forceGlobal, flavor) {
    // 返回编译实例；允许返回 Promise。
  },
  exec(compiled, text) {
    // 必须同步返回 JS RegExp 风格的 match array，或 null。
    // match[0] 是完整匹配，match[1..n] 是捕获组。
    // 另外提供 match.index 和可选 match.groups。
  },
  getLastIndex(compiled) { /* 下次扫描位置 */ },
  setLastIndex(compiled, offset) { /* 设置下次扫描位置 */ },
  advanceStringIndex(text, offset, unicode) { /* 空匹配推进 */ },
  dispose(compiled) { /* 可选：释放 WASM 编译实例 */ }
});
```

执行约束：

- `initialize()`、`compile()` 可以异步；`exec()` 必须同步，避免每条匹配都创建 Promise。
- 匹配索引必须转换为 UTF-16 code unit，和 textarea / JavaScript selection API 对齐。
- 引擎必须维护 `lastIndex` 语义；空字符串匹配时由 Worker 调用 `advanceStringIndex()`，防止死循环。
- `exec()` 结果要提供 `match[0]`、`match.length`、`match.index`；命名组放在 `match.groups`。
- WASM 资源在 `dispose()` 释放。详情使用当前运行的编译实例；替换使用独立实例，并在完成后释放。
- 引擎本身若不支持 `g`，把 `g` 当作工具层“扫描全部”开关，不要传给底层编译器。
- `localEngines[]` 可设置 `flavor: 'python'` 等默认语法配置；切换到该引擎时会自动切换语法配置。

## 加载方式

1. 把第三方库的 Worker bundle 和自己的适配器放在项目本地。
2. 在 `js/config.js` 的 `localEngines` 添加引擎条目，并把库脚本放在 `scripts` 前面、适配器脚本放在后面。
3. `scripts` 会以相对项目根目录的 URL 配置，在首次选择该引擎时解析成绝对 URL 并通过 `importScripts()` 懒加载；同一个 Worker 内只加载一次。
4. 页面下拉框根据 `localEngines` 自动添加选项；切换引擎无需修改 UI 代码。

示例适配器模板：`js/engines/regexp-compatible-adapter.example.js`。

## 语法配置扩展

`REGEXR_CONFIG.syntaxScripts` 中的脚本会分别在主线程和 Worker 加载。脚本可调用 `RegexrFlavors.register(id, profile)` 注册下拉选项。主线程负责显示，Worker 负责实际转换。只支持转换时，必须在 label/hint 中写清楚，不可宣称完整语言兼容。
