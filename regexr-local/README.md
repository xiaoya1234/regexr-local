# RegExr 中文版 · 本地 HTML / 可插拔正则引擎

基于 `skys215/regexr-cn` 的 GPL-3.0 源码改造，尽量保留原版布局与编辑体验。项目不需要 npm、数据库或后端即可运行；本地匹配完全离线。

## 运行

```bash
python -m http.server 8080
```

访问 `http://127.0.0.1:8080`。需要通过 HTTP 运行，以便浏览器加载 Dedicated Worker 和本地引擎插件。

## 推荐的执行结构

界面只依赖一个稳定的引擎适配接口，不绑定任何特定正则运行时：

```text
UI
 ├─ Local Worker
 │   ├─ native-js       浏览器原生 RegExp（默认）
 │   ├─ re2-wasm        可选：线性时间、安全优先
 │   ├─ pcre2-wasm      可选：PCRE2 语法
 │   └─ custom engine   自定义 JS / WASM 引擎
 └─ Remote JSON API    可选：服务端 Python / Java / Go / .NET 等
```

- **默认引擎**：`native-js`，编译与匹配在独立 Worker 中完成，通常是本地短中型文本的最快路径。
- **安全/大文本优先**：可接入真正的 RE2-WASM。RE2 使用非回溯执行模型，提供线性时间保证，但不支持反向引用和部分断言语法。当前仓库的 `re2` 语法配置只是转换/校验示例，并不代表已经接入 RE2 引擎。
- **PCRE2 规则**：可接入 PCRE2-WASM；它适合需要 PCRE2 语法的场景。WASM 初始化放在 Worker 的 `initialize()`，实例需通过 `dispose()` 释放。
- **语言原生兼容**：如果必须与 Python `re`、Java `Pattern`、.NET Regex 等结果严格一致，使用对应运行时的远程服务端 API；不能靠给 JS RegExp 添加几个语法替换就实现完整一致。

语法配置（flavor）和执行引擎（engine）是两个独立维度。内置 Python、Java、.NET、PCRE2、RE2 配置仅转换常见语法子集，最终是否真实兼容取决于选中的执行引擎。

## 大文本性能设计

- 匹配、捕获详情和替换均在 Dedicated Worker 执行；UI 线程只负责输入、结果和有限 DOM 渲染。
- 修改表达式/标识时复用 Worker 缓存的文本，不重复复制整份大文本；只有文本内容变化才重新传输。
- 匹配与替换串行执行，UI 侧合并高频输入，只保留最新一次待执行请求，避免 Worker 任务堆积。
- 本地替换会校验表达式、标识、引擎和文本版本，防止对旧匹配结果执行替换。
- 结果仅保存 `Uint32Array` 的匹配起点和长度；数组按需扩容，回传前裁切到实际使用长度，再以 transferable `ArrayBuffer` 零拷贝转移，避免 UI 线程保留扩容后的空余容量。
- 捕获组按需查询，不为所有结果保存捕获字符串；详情复用当前编译实例。
- 结果列表最多渲染 100 项，匹配索引默认最多存储 100,000 项。
- 大文本或高密度命中自动关闭逐项 HTML 高亮，避免 DOM 数量爆炸。
- 可配置文本、匹配次数、输出长度和超时上限。
- 默认 JS 引擎仍使用回溯正则；Worker 超时可以终止卡住的任务，但不能把指数级回溯变成线性算法。

这些是保护阈值，不代表所有设备都能稳定处理同样规模的数据。超大文件场景最好增加分块读取/流式扫描的文件输入层；当前页面仍以 textarea 完整文本为输入。

## 添加本地 JS / WASM 引擎

编辑 `js/config.js` 的 `localEngines`：

```js
{
  id: 're2-wasm',
  label: 'RE2 · 线性时间',
  scripts: [
    './vendor/re2/re2.bundle.js',
    './js/engines/re2-wasm-adapter.example.js'
  ],
  flags: ['g', 'i', 'm', 's', 'u'],
  maxTextLength: 20000000,
  flavor: 're2',
  hint: 'RE2 WASM · 线性时间匹配'
}
```

然后在 `js/engines/re2-adapter.js` 中调用 `RegexrWorkerEngines.register(adapter)`。项目提供 `js/engines/regexp-compatible-adapter.example.js` 作为适配模板，`docs/ENGINE_ADAPTER.md` 说明接口。

接入 `@adguard/re2-wasm` 等 ESM/WASM 包时，可在开发阶段建立入口：`import { RE2 } from '@adguard/re2-wasm'; self.RE2 = RE2;`，再通过 `npx esbuild re2-entry.js --bundle --format=iife --platform=browser --outfile=vendor/re2/re2.bundle.js` 输出 Worker 可加载的本地 bundle；把 WASM 资源一并放入项目。运行时无需联网，也不要把 CDN 地址作为离线项目的默认依赖。

## 添加语法配置

把自定义配置脚本加入 `REGEXR_CONFIG.syntaxScripts`，例如：

```js
syntaxScripts: ['./js/flavors/custom-flavor.js']
```

脚本在主线程和 Worker 中都会加载。通过 `RegexrFlavors.register(id, profile)` 注册；示例见 `js/flavors/custom-flavor.example.js`。语法转换应明确标注支持范围，不要声称与某种语言完全一致。

## 远程 JSON API

在 `js/config.js` 中设置：

```js
remote: {
  url: 'http://127.0.0.1:8787/regex',
  label: '我的正则服务',
  engineId: 'python-re',
  timeoutMs: 15000,
  maxTextLength: 2000000,
  offsetUnit: 'utf16',
  flags: ['g', 'i', 'm', 's'],
  headers: { Authorization: 'Bearer YOUR_TOKEN' },
  credentials: 'same-origin'
}
```

请求统一使用 POST JSON。匹配请求：

```json
{
  "mode": "match",
  "engine": "python-re",
  "flavor": "python",
  "pattern": "(?P<word>\\w+)",
  "flags": "gi",
  "text": "hello world"
}
```

匹配响应：

```json
{
  "ok": true,
  "timeMs": 1.4,
  "offsetUnit": "utf16",
  "matches": [
    { "index": 0, "length": 5, "groups": ["hello"] }
  ]
}
```

替换请求在同一接口使用 `mode: "replace"`，并附加 `replacement` 字段；响应可返回 `{ "result": "...", "count": 2, "timeMs": 1.2 }`。替换功能为提取式：仅拼接匹配项模板结果，不自动保留未匹配原文。

`offsetUnit` 可以是 `utf16` 或 `codePoint`；服务端和前端必须约定一致。远程模式会上传测试文本，跨域时服务端需正确配置 CORS。不要把长期有效的私密 API Key 直接写进会分发给用户的 `config.js`；需要鉴权时优先使用自己的服务端代理。

## 主要目录

```text
regexr-local/
├── index.html
├── css/app.css
├── js/
│   ├── app.js
│   ├── config.js
│   ├── regex-api.js
│   ├── regex-flavors.js
│   ├── regex-worker.js
│   ├── engines/                 # 可插拔执行引擎适配器
│   └── flavors/                 # 可插拔语法配置
├── docs/
├── tests/
└── LICENSE
```

## 许可证

项目基于 RegExr / regexr-cn 修改，遵循 GPL-3.0。分发时请保留 `LICENSE` 和原作者声明。第三方引擎和 WASM 文件应分别保留其原许可证。
