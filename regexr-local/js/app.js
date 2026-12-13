(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LIMITS = {
    maxTextLength: 20_000_000,
    maxStoredMatches: 100_000,
    maxIterations: 2_000_000,
    maxReplaceOutputLength: 50_000_000,
    resultRows: 100,
    highlightTextLength: 160_000,
    highlightMatches: 2_500
  };
  const STORAGE_KEY = 'regexr-local-state-v1';
  const SAVED_DB_NAME = 'regexr-local-library';
  const SAVED_DB_VERSION = 2;
  const SAVED_STORE_NAME = 'rules';
  const DEFAULT_TEXT = 'RegExr was created by gskinner.com and is proudly hosted by Media Temple.\n\nEdit the Expression & Text to see matches. Roll over matches or the expression for details.\n\nJavaScript and common regex syntax profiles are supported. Validate patterns with the live test text.\n\nThe side bar includes a Cheatsheet, full Reference, and Help.';
  const state = {
    flags: new Set(['g']),
    worker: null,
    workerUrl: null,
    workerBusy: false,
    workerAvailable: true,
    engine: 'local',
    localEngineId: 'native-js',
    flavor: 'javascript',
    textRevision: 0,
    workerTextRevision: -1,
    remoteRequest: null,
    pendingRun: null,
    runId: 0,
    debounceId: 0,
    timeoutId: 0,
    replaceTimeoutId: 0,
    remoteTimeoutId: 0,
    remoteReplaceTimeoutId: 0,
    remoteReplaceRequest: null,
    current: null,
    selectedIndex: -1,
    detailRequestId: 0,
    toastId: 0,
    replaceRequestId: 0,
    activeMatchSignature: '',
    activeSavedId: null,
    savedRules: [],
    savedDbPromise: null,
    sidebarMobile: false
  };

  const ui = {
    docName: $('docName'), pattern: $('patternInput'), text: $('textInput'),
    highlight: $('highlightLayer'), editorWrap: $('editorWrap'),
    patternError: $('patternError'), patternEditor: $('patternEditor'), patternHighlight: $('patternHighlight'), resultSummary: $('resultSummary'),
    textStats: $('textStats'), matchList: $('matchList'), matchesDescription: $('matchesDescription'),
    matchLimitNote: $('matchLimitNote'), workerStatus: $('workerStatus'),
    detailsEmpty: $('detailsEmpty'), detailsContent: $('detailsContent'),
    replaceInput: $('replaceInput'), replaceOutput: $('replaceOutput'), toast: $('toast'),
    engineSelect: $('engineSelect'), flavorSelect: $('flavorSelect'), expressionHint: $('expressionHint')
  };

  // The dedicated Worker is separate from UI code for simpler engine integration.

  function makeWorker() {
    if (!window.Worker) {
      state.workerAvailable = false;
      return null;
    }
    try {
      // A dedicated worker script keeps engine code separate from UI code and
      // allows optional WASM adapters to be imported without rebuilding a Blob.
      const worker = new Worker('./js/regex-worker.js');
      worker.onmessage = onWorkerMessage;
      worker.onerror = function (event) {
        setWorkerStatus('Worker 错误');
        showToast('匹配 Worker 执行失败：' + (event.message || '未知错误'));
        stopWorker();
      };
      state.worker = worker;
      state.workerAvailable = true;
      return worker;
    } catch (error) {
      state.workerAvailable = false;
      setWorkerStatus('Worker 不可用');
      showToast('无法创建 Worker，请通过本地 HTTP 服务运行项目。');
      return null;
    }
  }

  function stopWorker() {
    if (state.timeoutId) clearTimeout(state.timeoutId);
    if (state.replaceTimeoutId) clearTimeout(state.replaceTimeoutId);
    state.timeoutId = 0;
    state.replaceTimeoutId = 0;
    if (state.worker) state.worker.terminate();
    state.worker = null;
    state.workerTextRevision = -1;
    state.pendingRun = null;
    if (state.workerUrl) URL.revokeObjectURL(state.workerUrl);
    state.workerUrl = null;
    state.workerBusy = false;
  }

  function ensureWorker() {
    return state.worker || makeWorker();
  }

  function setWorkerStatus(message) {
    ui.workerStatus.textContent = message;
  }

  function showToast(message) {
    ui.toast.textContent = message;
    ui.toast.classList.add('show');
    clearTimeout(state.toastId);
    state.toastId = setTimeout(() => ui.toast.classList.remove('show'), 1900);
  }

  function localEngineConfigs() {
    const config = window.REGEXR_CONFIG || {};
    const engines = Array.isArray(config.localEngines) ? config.localEngines : [];
    return engines.length ? engines : [{
      id: config.localEngineId || 'native-js',
      label: 'JavaScript · 原生 RegExp',
      scripts: [],
      flags: ['g', 'i', 'm', 's', 'u', 'y']
    }];
  }

  function getLocalEngineConfig(id) {
    return localEngineConfigs().find((engine) => engine.id === id) || localEngineConfigs()[0];
  }

  function resolveScriptUrls(scripts) {
    return (Array.isArray(scripts) ? scripts : []).map((source) => new URL(String(source), document.baseURI).href);
  }

  function supportedFlags() {
    if (state.engine === 'remote') {
      const remote = (window.REGEXR_CONFIG && window.REGEXR_CONFIG.remote) || {};
      return Array.isArray(remote.flags) ? remote.flags : ['g', 'i', 'm', 's'];
    }
    const engine = getLocalEngineConfig(state.localEngineId);
    const profileFlags = window.RegexrFlavors.supportedFlags(state.flavor);
    if (!Array.isArray(engine.flags)) return profileFlags;
    const engineFlags = new Set(engine.flags);
    return profileFlags.filter((flag) => engineFlags.has(flag));
  }

  function applyEngineFlavor(engineId) {
    const engine = getLocalEngineConfig(engineId);
    const flavor = engine && engine.flavor;
    if (!flavor || !window.RegexrFlavors.get(flavor)) return;
    state.flavor = flavor;
    ui.flavorSelect.value = flavor;
    const supported = new Set(supportedFlags());
    state.flags = new Set([...state.flags].filter((flag) => supported.has(flag)));
    if (!state.flags.has('g')) state.flags.add('g');
  }

  function updateFlavorHint() {
    const profile = window.RegexrFlavors.get(state.flavor);
    if (state.engine === 'remote') {
      ui.expressionHint.textContent = '语法配置 ' + profile.label + ' 将随 JSON 请求发送，由远程 API 决定具体实现';
      return;
    }
    const engine = getLocalEngineConfig(state.localEngineId);
    if (engine && engine.hint) {
      ui.expressionHint.textContent = engine.hint;
    } else if (state.localEngineId === 'native-js') {
      ui.expressionHint.textContent = state.flavor === 'javascript'
        ? '浏览器原生 RegExp，在独立 Worker 中执行'
        : profile.label + '：仅转换常见语法子集，最终由 JavaScript RegExp 执行';
    } else {
      ui.expressionHint.textContent = (engine && engine.label || state.localEngineId) + ' · ' + profile.label;
    }
  }

  function readFlags() {
    return supportedFlags().filter((flag) => state.flags.has(flag)).join('');
  }

  function makeMatchSignature(engine, engineId, flavor, pattern, flags, textRevision) {
    return JSON.stringify([engine, engineId || '', flavor, pattern, flags, textRevision]);
  }

  function updateFlagUI() {
    const supported = new Set(supportedFlags());
    document.querySelectorAll('.flag').forEach((button) => {
      const enabled = supported.has(button.dataset.flag);
      button.hidden = !enabled;
      button.disabled = !enabled;
      button.classList.toggle('active', enabled && state.flags.has(button.dataset.flag));
      button.setAttribute('aria-pressed', enabled && state.flags.has(button.dataset.flag) ? 'true' : 'false');
    });
  }

  function formatNumber(value) {
    return Number(value || 0).toLocaleString('zh-CN');
  }

  function markTextChanged() {
    state.textRevision++;
  }

  function updateTextStats() {
    const length = ui.text.value.length;
    ui.textStats.textContent = formatNumber(length) + ' 字符';
    if (length > LIMITS.maxTextLength) {
      ui.textStats.textContent += ' · 超出本地模式限制';
    }
  }

  function scheduleRun(delay) {
    clearTimeout(state.debounceId);
    state.debounceId = setTimeout(runMatch, delay == null ? 220 : delay);
  }

  function runMatch() {
    clearTimeout(state.debounceId);
    const text = ui.text.value;
    const pattern = ui.pattern.value;
    const flags = readFlags();

    if (state.remoteReplaceRequest) {
      state.remoteReplaceRequest.controller.abort();
      state.remoteReplaceRequest = null;
      if (state.remoteReplaceTimeoutId) clearTimeout(state.remoteReplaceTimeoutId);
      state.remoteReplaceTimeoutId = 0;
    }

    if (state.remoteRequest) {
      state.remoteRequest.controller.abort();
      state.remoteRequest = null;
      if (state.remoteTimeoutId) clearTimeout(state.remoteTimeoutId);
      state.remoteTimeoutId = 0;
    }

    const selectedLocalEngine = getLocalEngineConfig(state.localEngineId);
    const localTextLimit = Math.min(LIMITS.maxTextLength, Number(selectedLocalEngine && selectedLocalEngine.maxTextLength) || LIMITS.maxTextLength);
    if (state.engine !== 'remote' && text.length > localTextLimit) {
      if (state.workerBusy) stopWorker();
      state.current = null;
      clearResults();
      ui.patternError.textContent = '';
      ui.resultSummary.textContent = '文本过大';
      ui.matchesDescription.textContent = '当前引擎文本上限为 ' + formatNumber(localTextLimit) + ' 字符';
      setWorkerStatus('等待缩小文本');
      return;
    }

    if (state.engine === 'remote') {
      if (state.workerBusy) stopWorker();
      runRemoteMatch(text, pattern, flags);
      return;
    }

    if (!state.workerAvailable) {
      ui.resultSummary.textContent = 'Worker 不可用';
      ui.matchesDescription.textContent = '请在支持 Web Worker 的现代浏览器中运行。';
      return;
    }

    // Do not kill a Worker just because the user is still editing the pattern.
    // Keep only the latest pending request and reuse the cached text once the
    // current synchronous RegExp scan finishes.
    if (state.workerBusy) {
      state.pendingRun = { text, pattern, flags, flavor: state.flavor, engineId: state.localEngineId, textRevision: state.textRevision };
      state.current = null;
      state.selectedIndex = -1;
      ui.resultSummary.textContent = '等待匹配…';
      ui.matchesDescription.textContent = '正在结束当前扫描，后续只执行最新表达式';
      ui.matchList.innerHTML = '<div class="empty-state">已合并后续输入，等待 Worker 完成当前扫描…</div>';
      ui.editorWrap.classList.remove('has-highlights');
      ui.highlight.textContent = '';
      setWorkerStatus('等待最新请求');
      return;
    }

    startLocalMatch({ text, pattern, flags, flavor: state.flavor, engineId: state.localEngineId, textRevision: state.textRevision });
  }

  function startLocalMatch(request) {
    const worker = ensureWorker();
    if (!worker) return;

    const { text, pattern, flags, flavor, engineId } = request;
    const signature = makeMatchSignature('local', engineId, flavor, pattern, flags, request.textRevision ?? state.textRevision);
    state.activeMatchSignature = signature;
    const engineConfig = getLocalEngineConfig(engineId || state.localEngineId);
    const id = ++state.runId;
    state.current = null;
    state.selectedIndex = -1;
    state.detailRequestId = 0;
    ui.patternError.textContent = '';
    ui.pattern.classList.remove('invalid');
    renderPatternHighlight();
    ui.resultSummary.textContent = '正在匹配…';
    ui.matchesDescription.textContent = '正在提交 ' + formatNumber(text.length) + ' 个字符到 Worker';
    ui.matchLimitNote.textContent = '';
    ui.matchList.innerHTML = '<div class="empty-state">正在执行匹配…</div>';
    ui.detailsEmpty.hidden = false;
    ui.detailsContent.hidden = true;
    ui.detailsEmpty.textContent = '选择一条匹配结果，查看匹配文本和捕获组。';
    setWorkerStatus('正在 Worker 中匹配…');
    state.workerBusy = true;

    const timeBudget = Math.min(9000, 2500 + Math.floor(text.length / 2_000_000) * 650);
    state.timeoutId = setTimeout(() => {
      if (state.runId !== id || !state.workerBusy) return;
      const pending = state.pendingRun;
      stopWorker();
      if (pending) {
        setWorkerStatus('重建 Worker 执行最新请求');
        startLocalMatch(pending);
        return;
      }
      ui.resultSummary.textContent = '匹配超时';
      ui.matchesDescription.textContent = '任务超过 ' + (timeBudget / 1000).toFixed(1) + ' 秒，已终止 Worker。检查是否存在灾难性回溯。';
      ui.matchList.innerHTML = '<div class="empty-state">匹配超时。可以缩小文本范围，或检查正则表达式中的嵌套量词。</div>';
      ui.editorWrap.classList.remove('has-highlights');
      ui.highlight.textContent = '';
      setWorkerStatus('已终止超时任务');
    }, timeBudget + 300);

    try {
      const hasText = state.workerTextRevision !== state.textRevision;
      const config = window.REGEXR_CONFIG || {};
      const message = {
        type: 'run', id, hasText, pattern, flags, flavor: flavor || state.flavor,
        engineId: String(engineId || state.localEngineId || config.defaultLocalEngineId || config.localEngineId || 'native-js'),
        engineScripts: resolveScriptUrls(engineConfig && engineConfig.scripts),
        syntaxScripts: resolveScriptUrls(config.syntaxScripts),
        maxStored: LIMITS.maxStoredMatches,
        maxIterations: LIMITS.maxIterations,
        timeBudget
      };
      if (hasText) message.text = text;
      worker.postMessage(message);
      if (hasText) state.workerTextRevision = state.textRevision;
    } catch (error) {
      stopWorker();
      ui.resultSummary.textContent = '任务提交失败';
      ui.matchesDescription.textContent = error.message || '无法将文本发送到 Worker';
      setWorkerStatus('提交失败');
    }
  }

  function runRemoteMatch(text, pattern, flags) {
    const config = window.REGEXR_CONFIG || {};
    const remote = config.remote || {};
    const apiUrl = String(remote.url || '').trim();
    const remoteLabel = String(remote.label || '远程 API');
    const requestFlavor = state.flavor;
    const requestTextRevision = state.textRevision;
    const maxTextLength = Number(remote.maxTextLength || 2000000);
    if (!apiUrl || !window.RegexrApi) {
      ui.resultSummary.textContent = '远程 API 未配置';
      ui.matchesDescription.textContent = '在 js/config.js 中设置 REGEXR_CONFIG.remote.url 后启用远程引擎。';
      setWorkerStatus('远程 API 未配置');
      return;
    }
    if (text.length > maxTextLength) {
      ui.resultSummary.textContent = '文本超过 API 上限';
      ui.matchesDescription.textContent = '远程 API 最多发送 ' + formatNumber(maxTextLength) + ' 个字符；大文本优先使用本地 Worker。';
      setWorkerStatus('远程请求未发送');
      return;
    }

    if (state.workerBusy) stopWorker();
    const id = ++state.runId;
    const controller = new AbortController();
    state.remoteRequest = { id, controller };
    state.current = null;
    state.selectedIndex = -1;
    state.detailRequestId = 0;
    ui.patternError.textContent = '';
    ui.pattern.classList.remove('invalid');
    renderPatternHighlight();
    ui.resultSummary.textContent = remoteLabel + ' 匹配中…';
    ui.matchesDescription.textContent = '正在向 API 发送 ' + formatNumber(text.length) + ' 个字符';
    ui.matchLimitNote.textContent = '';
    ui.matchList.innerHTML = '<div class="empty-state">远程引擎正在执行匹配…</div>';
    ui.detailsEmpty.hidden = false;
    ui.detailsContent.hidden = true;
    setWorkerStatus(remoteLabel + ' 请求中…');

    const timeout = Number(remote.timeoutMs || 15000);
    state.remoteTimeoutId = setTimeout(() => controller.abort(), timeout);
    const request = {
      engine: String(remote.engineId || 'default'),
      flavor: requestFlavor,
      pattern,
      flags,
      text,
      mode: 'match'
    };

    window.RegexrApi.solve(request, controller.signal).then((data) => {
      if (!state.remoteRequest || state.remoteRequest.id !== id) return;
      if (data && data.error) {
        throw new Error(data.error.message || data.error.name || '远程正则表达式执行失败');
      }
      const remoteMatches = Array.isArray(data && data.matches) ? data.matches : [];
      const stored = Math.min(remoteMatches.length, LIMITS.maxStoredMatches);
      const offsetUnit = data && data.offsetUnit || remote.offsetUnit || 'utf16';
      const indices = offsetUnit === 'codePoint'
        ? codePointMatchesToUtf16(text, remoteMatches, stored)
        : directMatchesToUtf16(remoteMatches, stored);
      state.current = {
        id,
        engine: 'remote',
        signature: makeMatchSignature('remote', remote.engineId || 'default', requestFlavor, pattern, flags, requestTextRevision),
        offsetUnit,
        count: remoteMatches.length,
        stored,
        indices,
        remoteMatches: remoteMatches.slice(0, stored),
        truncated: remoteMatches.length > stored,
        elapsed: Number(data && data.time) || 0,
        lineCount: null
      };
      state.remoteRequest = null;
      if (state.remoteTimeoutId) clearTimeout(state.remoteTimeoutId);
      state.remoteTimeoutId = 0;

      ui.textStats.textContent = formatNumber(text.length) + ' 字符';
      ui.resultSummary.textContent = formatNumber(remoteMatches.length) + ' 个匹配';
      ui.matchesDescription.textContent = remoteLabel + ' 在 ' + formatNumber(text.length) + ' 个字符中找到 ' + formatNumber(remoteMatches.length) + ' 项';
      const notes = [];
      if (remoteMatches.length > stored) notes.push('界面只保留前 ' + formatNumber(stored) + ' 项索引');
      if (text.length > LIMITS.highlightTextLength) notes.push('大文本模式：已关闭逐字高亮');
      else if (stored > LIMITS.highlightMatches) notes.push('匹配数量较多：已关闭逐字高亮');
      notes.push('远程服务执行匹配，测试文本会发送到配置的 API');
      ui.matchLimitNote.textContent = notes.join(' · ');
      setWorkerStatus(remoteLabel + ' 完成');
      renderMatchList();
      renderHighlights();
    }).catch((error) => {
      if (!state.remoteRequest || state.remoteRequest.id !== id) return;
      state.remoteRequest = null;
      if (state.remoteTimeoutId) clearTimeout(state.remoteTimeoutId);
      state.remoteTimeoutId = 0;
      const message = error && error.name === 'AbortError'
        ? '远程请求已取消或超时。'
        : (error && error.message || '远程 API 请求失败');
      state.current = null;
      ui.resultSummary.textContent = '远程请求失败';
      ui.matchesDescription.textContent = message;
      ui.matchList.innerHTML = '<div class="empty-state">' + escapeHtml(message) + '</div>';
      setWorkerStatus('远程 API 错误');
    });
  }

  function directMatchesToUtf16(matches, count) {
    const indices = new Uint32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const match = matches[i];
      indices[i * 2] = Math.max(0, Number(match.index ?? match.i) || 0);
      indices[i * 2 + 1] = Math.max(0, Number(match.length ?? match.l) || 0);
    }
    return indices;
  }

  // Remote APIs may report Unicode code-point offsets; textarea selection uses UTF-16 code units.
  function codePointMatchesToUtf16(text, matches, count) {
    const indices = new Uint32Array(count * 2);
    let codePointCursor = 0;
    let utf16Cursor = 0;

    function advanceTo(target) {
      target = Math.max(codePointCursor, target);
      while (codePointCursor < target && utf16Cursor < text.length) {
        const point = text.codePointAt(utf16Cursor);
        utf16Cursor += point > 0xFFFF ? 2 : 1;
        codePointCursor++;
      }
      return utf16Cursor;
    }

    for (let i = 0; i < count; i++) {
      const match = matches[i];
      const startCp = Math.max(0, Number(match.index ?? match.i) || 0);
      const lengthCp = Math.max(0, Number(match.length ?? match.l) || 0);
      const start = advanceTo(startCp);
      const end = advanceTo(startCp + lengthCp);
      indices[i * 2] = start;
      indices[i * 2 + 1] = end - start;
    }
    return indices;
  }

  function remoteGroupCaptures(text, groups, offsetUnit) {
    if (!Array.isArray(groups) || !groups.length) return [];
    const toUtf16 = (codePointOffset) => {
      let codePoints = 0;
      let utf16 = 0;
      while (codePoints < codePointOffset && utf16 < text.length) {
        const point = text.codePointAt(utf16);
        utf16 += point > 0xFFFF ? 2 : 1;
        codePoints++;
      }
      return utf16;
    };
    return groups.map((group) => {
      if (typeof group === 'string') return group;
      if (!group) return null;
      let start = Number(group.index ?? group.i);
      let length = Number(group.length ?? group.l);
      if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || length < 0) return null;
      if (offsetUnit === 'codePoint') {
        const end = toUtf16(start + length);
        start = toUtf16(start);
        length = end - start;
      }
      return text.slice(start, start + length);
    });
  }

  function renderRemoteDetails(matchIndex) {
    const current = state.current;
    const remoteMatch = current && current.remoteMatches && current.remoteMatches[matchIndex];
    if (!remoteMatch) {
      renderDetails({ found: false, index: current ? current.indices[matchIndex * 2] : 0 });
      return;
    }
    const captures = remoteGroupCaptures(ui.text.value, remoteMatch.groups, current.offsetUnit);
    renderDetails({
      found: true,
      index: current.indices[matchIndex * 2],
      captures,
      named: {},
      unavailable: false
    });
  }

  function onWorkerMessage(event) {
    const message = event.data;
    if (!message) return;

    if (message.type === 'worker-error') {
      setWorkerStatus('Worker 错误');
      showToast(message.error && message.error.message || 'Worker 执行失败');
      return;
    }

    if (message.type === 'progress') {
      if (message.id !== state.runId || state.pendingRun) return;
      ui.resultSummary.textContent = '已找到 ' + formatNumber(message.count) + ' 项…';
      ui.matchesDescription.textContent = 'Worker 正在扫描 · 已发现 ' + formatNumber(message.count) + ' 项';
      return;
    }

    if (message.type === 'result') {
      if (message.id !== state.runId) return;
      if (state.timeoutId) clearTimeout(state.timeoutId);
      state.timeoutId = 0;
      state.workerBusy = false;

      if (state.pendingRun) {
        const pending = state.pendingRun;
        state.pendingRun = null;
        startLocalMatch(pending);
        return;
      }

      if (message.error) {
        state.current = null;
        ui.pattern.classList.add('invalid');
        ui.patternEditor.classList.remove('has-highlight');
        ui.patternError.textContent = message.error.message || message.error.name || '正则表达式无效';
        ui.resultSummary.textContent = '表达式错误';
        ui.matchesDescription.textContent = message.error.message || '无法编译正则表达式';
        ui.matchList.innerHTML = '<div class="empty-state">请修正正则表达式后重试。</div>';
        ui.editorWrap.classList.remove('has-highlights');
        ui.highlight.textContent = '';
        setWorkerStatus('表达式无效');
        return;
      }

      const indices = new Uint32Array(message.buffer, 0, message.stored * 2);
      state.current = {
        id: message.id,
        signature: state.activeMatchSignature,
        engine: 'local',
        count: message.count,
        stored: message.stored,
        indices,
        truncated: message.truncated,
        elapsed: message.elapsed,
        lineCount: message.lineCount
      };
      ui.textStats.textContent = formatNumber(ui.text.value.length) + ' 字符' + (message.lineCount == null ? '' : ' · ' + formatNumber(message.lineCount) + ' 行');
      ui.resultSummary.textContent = formatNumber(message.count) + ' 个匹配';
      ui.matchesDescription.textContent = '在 ' + formatNumber(ui.text.value.length) + ' 个字符中找到 ' + formatNumber(message.count) + ' 项 · ' + message.elapsed.toFixed(1) + ' ms';
      const notes = [];
      if (message.truncated) notes.push('已达到安全处理上限，当前为部分结果');
      else if (message.count > message.stored) notes.push('索引仅保存前 ' + formatNumber(message.stored) + ' 项');
      if (ui.text.value.length > LIMITS.highlightTextLength) notes.push('大文本模式：已关闭逐字高亮');
      else if (message.stored > LIMITS.highlightMatches) notes.push('匹配数量较多：已关闭逐字高亮');
      ui.matchLimitNote.textContent = notes.join(' · ');
      setWorkerStatus('Worker 完成 · ' + message.elapsed.toFixed(1) + ' ms');
      renderMatchList();
      renderHighlights();
      return;
    }

    if (message.type === 'detail') {
      if (message.id !== state.detailRequestId) return;
      renderDetails(message);
      return;
    }

    if (message.type === 'replace') {
      if (message.id !== state.replaceRequestId) return;
      if (state.replaceTimeoutId) clearTimeout(state.replaceTimeoutId);
      state.replaceTimeoutId = 0;
      state.workerBusy = false;
      if (message.error) {
        setWorkerStatus('替换失败');
        showToast('替换失败：' + message.error);
      } else {
        ui.replaceOutput.value = message.result;
        setWorkerStatus('替换完成 · ' + message.elapsed.toFixed(1) + ' ms');
        showToast('已生成 ' + formatNumber(message.count) + ' 项替换结果（仅包含匹配项）');
      }
      if (state.pendingRun) {
        const pending = state.pendingRun;
        state.pendingRun = null;
        startLocalMatch(pending);
      }
    }
  }

  function clearResults() {
    state.current = null;
    state.selectedIndex = -1;
    ui.matchList.innerHTML = '<div class="empty-state">输入表达式和测试文本以查看匹配结果。</div>';
    ui.matchesDescription.textContent = '尚未执行匹配';
    ui.matchLimitNote.textContent = '';
    ui.editorWrap.classList.remove('has-highlights');
    ui.highlight.textContent = '';
  }

  function renderMatchList() {
    const current = state.current;
    if (!current || current.stored === 0) {
      ui.matchList.innerHTML = '<div class="empty-state">没有找到匹配结果。</div>';
      return;
    }

    const fragment = document.createDocumentFragment();
    const visible = Math.min(current.stored, LIMITS.resultRows);
    const text = ui.text.value;
    for (let i = 0; i < visible; i++) {
      const start = current.indices[i * 2];
      const length = current.indices[i * 2 + 1];
      let value = length ? text.slice(start, Math.min(start + length, start + 180)) : '∅（空匹配）';
      if (length > 180) value += '…';
      value = value.replace(/\t/g, '⇥').replace(/\r/g, '↵').replace(/\n/g, '↵');

      const row = document.createElement('div');
      row.className = 'match-row' + (state.selectedIndex === i ? ' selected' : '');
      row.dataset.index = String(i);
      const index = document.createElement('span');
      index.className = 'match-index';
      index.textContent = '#' + (i + 1) + ' · ' + formatNumber(start);
      const match = document.createElement('span');
      match.className = 'match-value';
      match.textContent = value;
      const len = document.createElement('span');
      len.className = 'match-length';
      len.textContent = length + ' 字符';
      row.append(index, match, len);
      fragment.appendChild(row);
    }
    if (current.stored > visible) {
      const more = document.createElement('div');
      more.className = 'empty-state';
      more.textContent = '列表仅显示前 ' + visible + ' 项；匹配总数仍完整统计。';
      fragment.appendChild(more);
    }
    ui.matchList.replaceChildren(fragment);
  }

  function escapeHtml(value) {
    return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  function renderPatternHighlight() {
    const pattern = ui.pattern.value;
    let html = '';
    let i = 0;
    while (i < pattern.length) {
      const start = i;
      const char = pattern[i];
      let type = '';
      if (char === '\\') {
        i = Math.min(pattern.length, i + 2);
        if (pattern[start + 1] === 'p' || pattern[start + 1] === 'P') {
          if (pattern[i] === '{') {
            const end = pattern.indexOf('}', i + 1);
            i = end < 0 ? pattern.length : end + 1;
          }
        }
        type = 'regex-escape';
      } else if (char === '[') {
        i++;
        let escaped = false;
        while (i < pattern.length) {
          const current = pattern[i++];
          if (escaped) { escaped = false; continue; }
          if (current === '\\') { escaped = true; continue; }
          if (current === ']') break;
        }
        type = 'regex-set';
      } else if ('*+?'.includes(char)) {
        i++;
        type = 'regex-quant';
      } else if (char === '{') {
        const end = pattern.indexOf('}', i + 1);
        if (end >= 0 && /^\{\d+(,\d*)?\}$/.test(pattern.slice(i, end + 1))) {
          i = end + 1;
          type = 'regex-quant';
        } else i++;
      } else if (char === '^' || char === '$') {
        i++;
        type = 'regex-anchor';
      } else if ('()'.includes(char)) {
        i++;
        type = 'regex-group';
      } else if (char === '|') {
        i++;
        type = 'regex-special';
      } else {
        i++;
        if (char === '.') type = 'regex-special';
      }
      const token = escapeHtml(pattern.slice(start, i));
      html += type ? '<span class="' + type + '">' + token + '</span>' : token;
    }
    ui.patternHighlight.innerHTML = html || '&#8203;';
    ui.patternEditor.classList.toggle('has-highlight', !!pattern && !ui.pattern.classList.contains('invalid'));
  }

  function renderHighlights() {
    const current = state.current;
    const text = ui.text.value;
    if (!current || text.length > LIMITS.highlightTextLength || current.stored > LIMITS.highlightMatches) {
      ui.editorWrap.classList.remove('has-highlights');
      ui.highlight.textContent = '';
      return;
    }

    let html = '';
    let cursor = 0;
    for (let i = 0; i < current.stored; i++) {
      const start = current.indices[i * 2];
      const length = current.indices[i * 2 + 1];
      if (length === 0 || start < cursor) continue;
      const end = Math.min(start + length, text.length);
      html += escapeHtml(text.slice(cursor, start));
      html += '<mark' + (state.selectedIndex === i ? ' class="selected"' : '') + '>' + escapeHtml(text.slice(start, end)) + '</mark>';
      cursor = end;
    }
    html += escapeHtml(text.slice(cursor));
    ui.highlight.innerHTML = html;
    ui.editorWrap.classList.add('has-highlights');
    ui.highlight.scrollTop = ui.text.scrollTop;
    ui.highlight.scrollLeft = ui.text.scrollLeft;
  }

  function selectMatch(index) {
    const current = state.current;
    if (!current || index < 0 || index >= current.stored) return;
    state.selectedIndex = index;
    const start = current.indices[index * 2];
    const length = current.indices[index * 2 + 1];
    renderMatchList();
    renderHighlights();
    ui.text.focus({ preventScroll: true });
    ui.text.setSelectionRange(start, start + length);

    const detailsTab = document.querySelector('.tool-tab[data-tool="details"]');
    if (detailsTab) detailsTab.click();
    if (current.engine === 'remote') {
      renderRemoteDetails(index);
      return;
    }
    if (!state.worker) {
      renderDetails({ found: true, index: start, captures: [], named: {}, unavailable: true });
      return;
    }
    const requestId = ++state.runId;
    state.detailRequestId = requestId;
    state.worker.postMessage({ type: 'detail', id: requestId, index: start });
  }

  function renderDetails(message) {
    ui.detailsEmpty.hidden = true;
    ui.detailsContent.hidden = false;
    ui.detailsContent.replaceChildren();
    const current = state.current;
    const start = message.index;
    const matchIndex = current ? findStoredIndex(current.indices, current.stored, start) : -1;
    const length = matchIndex >= 0 ? current.indices[matchIndex * 2 + 1] : 0;
    const matchedText = ui.text.value.slice(start, start + length);

    const title = document.createElement('div');
    title.className = 'detail-title';
    title.textContent = '匹配文本 · 位置 ' + formatNumber(start) + ' · ' + length + ' 字符';
    const value = document.createElement('div');
    value.className = 'detail-value';
    value.textContent = matchedText || '∅（空匹配）';
    ui.detailsContent.append(title, value);

    if (message.unavailable || !message.found) {
      const note = document.createElement('div');
      note.className = 'details-empty';
      note.textContent = '捕获组信息暂不可用。';
      ui.detailsContent.append(note);
      return;
    }

    const rows = [];
    (message.captures || []).forEach((capture, index) => rows.push(['$' + (index + 1), capture]));
    Object.keys(message.named || {}).forEach((name) => rows.push(['<' + name + '>', message.named[name]]));
    if (!rows.length) {
      const note = document.createElement('div');
      note.className = 'details-empty';
      note.textContent = '该表达式没有捕获组。';
      ui.detailsContent.append(note);
      return;
    }
    const table = document.createElement('table');
    table.className = 'group-table';
    rows.forEach(([name, captured]) => {
      const tr = document.createElement('tr');
      const keyCell = document.createElement('td');
      const valueCell = document.createElement('td');
      const code = document.createElement('code');
      keyCell.textContent = name;
      code.textContent = captured == null ? 'undefined' : captured;
      valueCell.append(code);
      tr.append(keyCell, valueCell);
      table.append(tr);
    });
    ui.detailsContent.append(table);
  }

  function findStoredIndex(indices, stored, start) {
    for (let i = 0; i < stored; i++) if (indices[i * 2] === start) return i;
    return -1;
  }

  function switchTool(tool) {
    document.querySelectorAll('.tool-tab').forEach((button) => button.classList.toggle('active', button.dataset.tool === tool));
    document.querySelectorAll('.tool-panel').forEach((panel) => panel.classList.toggle('active', panel.dataset.toolPanel === tool));
  }

  function openSavedDatabase() {
    if (state.savedDbPromise) return state.savedDbPromise;
    const opening = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('当前浏览器不支持 IndexedDB'));
        return;
      }
      const request = indexedDB.open(SAVED_DB_NAME, SAVED_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SAVED_STORE_NAME)) {
          const store = db.createObjectStore(SAVED_STORE_NAME, { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('documents')) {
          db.createObjectStore('documents', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('无法打开本地保存数据库'));
      request.onblocked = () => reject(new Error('本地保存数据库正被其他页面占用，请关闭旧页面后重试'));
    });
    state.savedDbPromise = opening.catch((error) => {
      state.savedDbPromise = null;
      throw error;
    });
    return state.savedDbPromise;
  }

  async function readSavedRules() {
    const db = await openSavedDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SAVED_STORE_NAME, 'readonly');
      const request = tx.objectStore(SAVED_STORE_NAME).getAll();
      request.onsuccess = () => resolve((request.result || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
      request.onerror = () => reject(request.error || new Error('读取保存规则失败'));
    });
  }

  async function readSavedDocument(id) {
    const db = await openSavedDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('documents', 'readonly');
      const request = tx.objectStore('documents').get(id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('读取测试文本失败'));
    });
  }

  async function writeSavedRule(record) {
    const db = await openSavedDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([SAVED_STORE_NAME, 'documents'], 'readwrite');
      const metadata = { ...record };
      const text = String(metadata.text || '');
      delete metadata.text;
      metadata.textLength = text.length;
      metadata.textPreview = text.slice(0, 150);
      tx.objectStore(SAVED_STORE_NAME).put(metadata);
      tx.objectStore('documents').put({ id: record.id, text });
      tx.oncomplete = () => resolve(metadata);
      tx.onerror = () => reject(tx.error || new Error('保存规则失败'));
      tx.onabort = () => reject(tx.error || new Error('保存事务已取消'));
    });
  }

  async function removeSavedRule(id) {
    const db = await openSavedDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([SAVED_STORE_NAME, 'documents'], 'readwrite');
      tx.objectStore(SAVED_STORE_NAME).delete(id);
      tx.objectStore('documents').delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('删除规则失败'));
      tx.onabort = () => reject(tx.error || new Error('删除事务已取消'));
    });
  }

  function makeSavedId() {
    return window.crypto && typeof window.crypto.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : 'rule-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function getDocumentSnapshot() {
    return {
      name: ui.docName.textContent.trim() || '未命名表达式',
      pattern: ui.pattern.value,
      flags: readFlags(),
      flavor: state.flavor,
      engine: state.engine,
      localEngineId: state.localEngineId,
      text: ui.text.value,
      replace: ui.replaceInput.value
    };
  }

  async function refreshSavedRules() {
    try {
      state.savedRules = await readSavedRules();
      renderSavedRules();
    } catch (error) {
      $('savedRulesList').innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'saved-empty';
      empty.textContent = '无法读取本地保存：' + (error.message || '未知错误');
      $('savedRulesList').append(empty);
    }
  }

  function formatSavedTime(timestamp) {
    if (!timestamp) return '时间未知';
    try {
      return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(timestamp));
    } catch (_) {
      return new Date(timestamp).toLocaleString();
    }
  }

  function renderSavedRules(query) {
    const container = $('savedRulesList');
    if (!container) return;
    const search = String(query || '').trim().toLowerCase();
    container.replaceChildren();
    $('savedCount').textContent = String(state.savedRules.length);
    if (!state.savedRules.length) {
      const empty = document.createElement('div');
      empty.className = 'saved-empty';
      empty.textContent = '还没有保存的规则。点击页面顶部“保存”，即可把正则和测试文本一起保存到这里。';
      container.append(empty);
      return;
    }

    state.savedRules.forEach((record) => {
      const searchable = [record.name, record.pattern, record.flags, record.textPreview, record.replace, record.flavor, record.engine].join(' ').toLowerCase();
      if (search && !searchable.includes(search)) return;

      const card = document.createElement('article');
      card.className = 'saved-rule-card' + (record.id === state.activeSavedId ? ' active' : '');
      const top = document.createElement('div');
      top.className = 'saved-rule-top';
      const title = document.createElement('strong');
      title.className = 'saved-rule-name';
      title.textContent = record.name || '未命名表达式';
      const time = document.createElement('time');
      time.className = 'saved-rule-time';
      time.textContent = formatSavedTime(record.updatedAt || record.savedAt);
      top.append(title, time);

      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'saved-rule-open';
      open.dataset.savedAction = 'restore';
      open.dataset.savedId = record.id;
      const expression = document.createElement('code');
      expression.className = 'saved-rule-expression';
      expression.textContent = '/' + (record.pattern || '') + '/' + (record.flags || '');
      const preview = document.createElement('span');
      preview.className = 'saved-rule-preview';
      const sample = String(record.textPreview || '').replace(/\r\n|\r|\n/g, ' ↵ ');
      preview.textContent = sample ? sample + (Number(record.textLength || 0) > 150 ? '…' : '') : '（测试文本为空）';
      const meta = document.createElement('span');
      meta.className = 'saved-rule-meta';
      const flavor = window.RegexrFlavors.list().find((item) => item.id === record.flavor);
      meta.textContent = (flavor ? flavor.label : (record.flavor || 'JavaScript')) + ' · ' + Number(record.textLength || 0).toLocaleString() + ' 字符' + (record.replace ? ' · 含替换模板' : '');
      open.append(expression, preview, meta);

      const bottom = document.createElement('div');
      bottom.className = 'saved-rule-bottom';
      const restoreLabel = document.createElement('span');
      restoreLabel.className = 'saved-rule-restore-label';
      restoreLabel.textContent = '点击恢复此规则和测试文本';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'saved-rule-delete';
      del.dataset.savedAction = 'delete';
      del.dataset.savedId = record.id;
      del.textContent = '删除';
      bottom.append(restoreLabel, del);
      card.append(top, open, bottom);
      container.append(card);
    });

    if (!container.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'saved-empty';
      empty.textContent = '没有找到匹配的已保存规则。';
      container.append(empty);
    }
  }

  async function saveLocal() {
    const snapshot = getDocumentSnapshot();
    const existing = state.activeSavedId ? state.savedRules.find((item) => item.id === state.activeSavedId) : null;
    const now = Date.now();
    const record = {
      ...(existing || {}),
      ...snapshot,
      id: existing ? existing.id : makeSavedId(),
      createdAt: existing ? existing.createdAt : now,
      savedAt: now,
      updatedAt: now
    };

    try {
      await writeSavedRule(record);
      state.activeSavedId = record.id;
      await refreshSavedRules();
      showToast(existing ? '已更新保存的规则和测试文本' : '已保存规则，可从左侧菜单恢复');
      $('saveBtn').textContent = '已保存';
      setTimeout(() => $('saveBtn').textContent = '保存', 1200);
    } catch (error) {
      showToast('保存失败：' + (error && error.message ? error.message : '本地存储不可用'));
    }
  }

  function loadLegacyLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      applyDocumentData(data, false);
      return data;
    } catch (_) {
      return false;
    }
  }

  function applyDocumentData(data, activateSaved) {
    ui.docName.textContent = data.name || '新建表达式';
    ui.pattern.value = data.pattern == null ? '(\\w+)' : data.pattern;
    state.flags = new Set((data.flags || 'g').split(''));
    state.flavor = window.RegexrFlavors.list().some((item) => item.id === data.flavor) ? data.flavor : 'javascript';
    ui.flavorSelect.value = state.flavor;
    state.engine = 'local';
    const configuredEngines = localEngineConfigs();
    const desiredEngine = data.localEngineId || data.engineId || state.localEngineId;
    state.localEngineId = configuredEngines.some((item) => item.id === desiredEngine) ? desiredEngine : configuredEngines[0].id;
    const remoteConfig = (window.REGEXR_CONFIG && window.REGEXR_CONFIG.remote) || {};
    if (data.engine === 'remote' && String(remoteConfig.url || '').trim()) state.engine = 'remote';
    ui.engineSelect.value = state.engine === 'remote' ? 'remote' : 'local:' + state.localEngineId;
    if (state.engine !== 'remote') applyEngineFlavor(state.localEngineId);
    updateFlavorHint();
    ui.text.value = data.text == null ? DEFAULT_TEXT : data.text;
    markTextChanged();
    ui.replaceInput.value = data.replace || '';
    ui.replaceOutput.value = '';
    updateFlagUI();
    updateTextStats();
    renderPatternHighlight();
    state.current = null;
    state.selectedIndex = -1;
    if (activateSaved) state.activeSavedId = data.id || null;
    scheduleRun(80);
  }

  async function restoreSavedRule(id) {
    const record = state.savedRules.find((item) => item.id === id);
    if (!record) return;
    try {
      const documentData = await readSavedDocument(id);
      if (!documentData) throw new Error('保存的测试文本不存在');
      applyDocumentData({ ...record, text: documentData.text }, true);
      switchTool('matches');
      showToast('已恢复“' + (record.name || '未命名表达式') + '”及其测试文本');
    } catch (error) {
      showToast('恢复失败：' + (error.message || '未知错误'));
    }
  }

  async function deleteSavedRule(id) {
    const record = state.savedRules.find((item) => item.id === id);
    if (!record || !window.confirm('确定删除保存的规则“' + (record.name || '未命名表达式') + '”？')) return;
    try {
      await removeSavedRule(id);
      if (state.activeSavedId === id) state.activeSavedId = null;
      await refreshSavedRules();
      showToast('已删除保存规则');
    } catch (error) {
      showToast('删除失败：' + (error.message || '未知错误'));
    }
  }

  function resetDocument() {
    if ((ui.pattern.value !== '(\\w+)' || ui.text.value !== DEFAULT_TEXT) && !window.confirm('新建表达式将替换当前编辑内容，继续吗？')) return;
    state.activeSavedId = null;
    ui.docName.textContent = '新建表达式';
    ui.pattern.value = '(\\w+)';
    ui.text.value = DEFAULT_TEXT;
    markTextChanged();
    state.flags = new Set(['g']);
    state.flavor = 'javascript';
    ui.flavorSelect.value = 'javascript';
    state.engine = 'local';
    const defaultEngine = (window.REGEXR_CONFIG && (window.REGEXR_CONFIG.defaultLocalEngineId || window.REGEXR_CONFIG.localEngineId)) || 'native-js';
    state.localEngineId = getLocalEngineConfig(defaultEngine).id;
    ui.engineSelect.value = 'local:' + state.localEngineId;
    applyEngineFlavor(state.localEngineId);
    updateFlavorHint();
    ui.replaceInput.value = '';
    ui.replaceOutput.value = '';
    updateFlagUI();
    updateTextStats();
    renderPatternHighlight();
    renderSavedRules();
    scheduleRun(0);
  }

  function requestReplace() {
    if (state.engine === 'remote') {
      requestRemoteReplace();
      return;
    }
    if (state.workerBusy) {
      showToast('匹配或替换任务仍在执行，请稍后再试');
      return;
    }
    if (!state.current || !state.worker) {
      showToast('请先完成一次匹配');
      return;
    }
    const signature = makeMatchSignature('local', state.localEngineId, state.flavor, ui.pattern.value, readFlags(), state.textRevision);
    if (state.current.engine !== 'local' || state.current.signature !== signature) {
      showToast('表达式、标识或文本已修改，正在重新匹配');
      scheduleRun(0);
      return;
    }
    const id = ++state.replaceRequestId;
    if (state.replaceTimeoutId) clearTimeout(state.replaceTimeoutId);
    const timeBudget = Math.min(9000, 2500 + Math.floor(ui.text.value.length / 2_000_000) * 650);
    state.replaceTimeoutId = setTimeout(() => {
      if (state.replaceRequestId !== id) return;
      const pending = state.pendingRun;
      stopWorker();
      setWorkerStatus('已终止超时替换');
      showToast('替换超时，Worker 已终止');
      if (pending) startLocalMatch(pending);
    }, timeBudget + 300);
    state.workerBusy = true;
    state.worker.postMessage({
      type: 'replace', id, replacement: ui.replaceInput.value,
      maxIterations: LIMITS.maxIterations,
      maxOutputLength: LIMITS.maxReplaceOutputLength,
      timeBudget
    });
    setWorkerStatus('Worker 正在生成匹配项…');
    showToast('正在生成替换结果…');
  }

  function requestRemoteReplace() {
    const config = window.REGEXR_CONFIG || {};
    const remote = config.remote || {};
    const text = ui.text.value;
    if (!String(remote.url || '').trim()) {
      showToast('请先配置远程 API URL');
      return;
    }
    const maxTextLength = Number(remote.maxTextLength || 2000000);
    if (text.length > maxTextLength) {
      showToast('文本超过远程 API 上限；建议切换本地引擎');
      return;
    }
    if (state.remoteRequest) {
      state.remoteRequest.controller.abort();
      state.remoteRequest = null;
      clearTimeout(state.remoteTimeoutId);
      state.remoteTimeoutId = 0;
    }
    if (state.remoteReplaceRequest) state.remoteReplaceRequest.controller.abort();
    if (state.remoteReplaceTimeoutId) clearTimeout(state.remoteReplaceTimeoutId);

    const id = ++state.replaceRequestId;
    const controller = new AbortController();
    state.remoteReplaceRequest = { id, controller };
    state.remoteReplaceTimeoutId = setTimeout(() => controller.abort(), Number(remote.timeoutMs || 15000));
    const request = {
      engine: String(remote.engineId || 'default'),
      flavor: state.flavor,
      pattern: ui.pattern.value,
      flags: readFlags(),
      text,
      replacement: ui.replaceInput.value,
      mode: 'replace'
    };
    setWorkerStatus('远程 API 正在替换…');
    showToast('正在请求远程替换…');

    window.RegexrApi.solve(request, controller.signal).then((data) => {
      if (!state.remoteReplaceRequest || state.remoteReplaceRequest.id !== id) return;
      state.remoteReplaceRequest = null;
      clearTimeout(state.remoteReplaceTimeoutId);
      state.remoteReplaceTimeoutId = 0;
      ui.replaceOutput.value = data.result;
      setWorkerStatus('远程替换完成 · ' + Number(data.time || 0).toFixed(1) + ' ms');
      showToast('远程 API 已生成 ' + formatNumber(data.count) + ' 项替换结果');
    }).catch((error) => {
      if (!state.remoteReplaceRequest || state.remoteReplaceRequest.id !== id) return;
      state.remoteReplaceRequest = null;
      clearTimeout(state.remoteReplaceTimeoutId);
      state.remoteReplaceTimeoutId = 0;
      const message = error && error.name === 'AbortError' ? '远程替换已取消或超时' : (error.message || '远程替换失败');
      setWorkerStatus('远程替换失败');
      showToast(message);
    });
  }

  function isMobileSidebarMode() {
    return window.matchMedia && window.matchMedia('(max-width: 700px)').matches;
  }

  function updateSidebarControls(open) {
    $('menuToggle').setAttribute('aria-expanded', String(open));
    $('menuToggle').setAttribute('aria-label', open ? '关闭菜单' : '打开菜单');
    $('menuToggle').title = open ? '关闭菜单' : '打开菜单';
    $('sidebarBackdrop').hidden = !(open && state.sidebarMobile);
  }

  function setSidebarOpen(open) {
    const sidebar = $('sidebar');
    if (state.sidebarMobile) {
      sidebar.classList.toggle('mobile-open', open);
      sidebar.classList.remove('collapsed');
    } else {
      sidebar.classList.toggle('collapsed', !open);
      sidebar.classList.remove('mobile-open');
    }
    updateSidebarControls(open);
  }

  function initSidebar() {
    const sidebar = $('sidebar');
    state.sidebarMobile = isMobileSidebarMode();
    setSidebarOpen(!state.sidebarMobile);
    $('menuToggle').addEventListener('click', () => {
      const open = state.sidebarMobile ? sidebar.classList.contains('mobile-open') : !sidebar.classList.contains('collapsed');
      setSidebarOpen(!open);
    });
    $('sidebarCollapse').addEventListener('click', () => setSidebarOpen(false));
    $('sidebarBackdrop').addEventListener('click', () => setSidebarOpen(false));

    let resizeId = 0;
    window.addEventListener('resize', () => {
      clearTimeout(resizeId);
      resizeId = setTimeout(() => {
        const mobile = isMobileSidebarMode();
        if (mobile !== state.sidebarMobile) {
          state.sidebarMobile = mobile;
          setSidebarOpen(!mobile);
        }
      }, 80);
    }, { passive: true });

    document.querySelectorAll('.nav-item').forEach((button) => {
      button.addEventListener('click', () => {
        document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item === button));
        document.querySelectorAll('.side-panel').forEach((panel) => panel.classList.toggle('active', panel.dataset.content === button.dataset.panel));
        if (button.dataset.panel === 'saved') renderSavedRules($('sideSearch').value);
      });
    });
    $('sideSearch').addEventListener('input', (event) => {
      const query = event.target.value.trim().toLowerCase();
      document.querySelectorAll('.side-panel:not([data-content="saved"])').forEach((panel) => {
        panel.querySelectorAll('p, li, h3').forEach((node) => {
          node.style.display = !query || node.textContent.toLowerCase().includes(query) ? '' : 'none';
        });
      });
      renderSavedRules(query);
    });
    $('savedRulesList').addEventListener('click', (event) => {
      const button = event.target.closest('[data-saved-action]');
      if (!button) return;
      const id = button.dataset.savedId;
      if (button.dataset.savedAction === 'restore') restoreSavedRule(id);
      else if (button.dataset.savedAction === 'delete') deleteSavedRule(id);
    });
    $('saveFromMenu').addEventListener('click', saveLocal);
  }

  function initEvents() {
    ui.pattern.addEventListener('input', () => {
      renderPatternHighlight();
      const length = ui.text.value.length;
      scheduleRun(length > 5000000 ? 320 : 180);
    });
    ui.text.addEventListener('input', () => {
      markTextChanged();
      updateTextStats();
      const length = ui.text.value.length;
      scheduleRun(length > 10000000 ? 900 : length > 2000000 ? 550 : 260);
    });
    ui.text.addEventListener('scroll', () => {
      ui.highlight.scrollTop = ui.text.scrollTop;
      ui.highlight.scrollLeft = ui.text.scrollLeft;
    }, { passive: true });

    document.querySelectorAll('.flag').forEach((button) => button.addEventListener('click', () => {
      const flag = button.dataset.flag;
      if (state.flags.has(flag)) state.flags.delete(flag); else state.flags.add(flag);
      updateFlagUI();
      scheduleRun(80);
    }));
    $('flagButton').addEventListener('click', () => {
      const list = document.querySelector('.flag-list');
      list.classList.toggle('flag-focus');
      list.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    ui.engineSelect.addEventListener('change', () => {
      const selected = ui.engineSelect.value;
      if (selected === 'remote') {
        const remote = (window.REGEXR_CONFIG && window.REGEXR_CONFIG.remote) || {};
        if (!String(remote.url || '').trim()) {
          state.engine = 'local';
          ui.engineSelect.value = 'local:' + state.localEngineId;
          showToast('请先在 js/config.js 配置远程 API URL');
          return;
        }
        state.engine = 'remote';
        showToast('远程 API 会接收测试文本，请勿提交敏感内容');
      } else {
        state.engine = 'local';
        state.localEngineId = selected.slice('local:'.length) || 'native-js';
        applyEngineFlavor(state.localEngineId);
      }
      updateFlagUI();
      updateFlavorHint();
      scheduleRun(0);
    });
    ui.flavorSelect.addEventListener('change', () => {
      state.flavor = ui.flavorSelect.value;
      const supported = new Set(supportedFlags());
      state.flags = new Set([...state.flags].filter((flag) => supported.has(flag)));
      if (!state.flags.has('g')) state.flags.add('g');
      updateFlagUI();
      updateFlavorHint();
      scheduleRun(0);
    });
    $('themeToggle').addEventListener('click', () => {
      const dark = document.body.classList.toggle('theme-dark');
      document.body.classList.toggle('theme-light', !dark);
      try { localStorage.setItem('regexr-local-theme', dark ? 'dark' : 'light'); } catch (_) { /* storage may be disabled */ }
    });
    $('saveBtn').addEventListener('click', saveLocal);
    $('newBtn').addEventListener('click', resetDocument);
    ui.docName.addEventListener('click', () => {
      const name = window.prompt('表达式名称', ui.docName.textContent);
      if (name && name.trim()) { ui.docName.textContent = name.trim().slice(0, 40); }
      
    });
    $('clearTextBtn').addEventListener('click', () => {
      ui.text.value = '';
      markTextChanged();
      updateTextStats();
      scheduleRun(0);
      ui.text.focus();
    });
    $('sampleBtn').addEventListener('click', () => {
      ui.text.value = DEFAULT_TEXT;
      markTextChanged();
      updateTextStats();
      scheduleRun(0);
    });
    $('toolTabs').addEventListener('click', (event) => {
      const button = event.target.closest('[data-tool]');
      if (button) switchTool(button.dataset.tool);
    });
    ui.matchList.addEventListener('click', (event) => {
      const row = event.target.closest('.match-row');
      if (row) selectMatch(Number(row.dataset.index));
    });
    $('replaceBtn').addEventListener('click', requestReplace);
    $('copyReplaceBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(ui.replaceOutput.value);
        showToast('替换结果已复制');
      } catch (_) {
        ui.replaceOutput.focus(); ui.replaceOutput.select();
        showToast('请使用 Ctrl+C 复制');
      }
    });
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        runMatch();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        saveLocal();
      }
    });
    window.addEventListener('beforeunload', () => {
      if (state.remoteRequest) state.remoteRequest.controller.abort();
      if (state.remoteReplaceRequest) state.remoteReplaceRequest.controller.abort();
      if (state.worker) state.worker.terminate();
      if (state.workerUrl) URL.revokeObjectURL(state.workerUrl);
    });
  }

  function initTheme() {
    try {
      const theme = localStorage.getItem('regexr-local-theme');
      if (theme === 'dark') {
        document.body.classList.remove('theme-light');
        document.body.classList.add('theme-dark');
      }
    } catch (_) { /* storage may be disabled */ }
  }

  function loadSyntaxScripts() {
    const config = window.REGEXR_CONFIG || {};
    const scripts = Array.isArray(config.syntaxScripts) ? config.syntaxScripts : [];
    let chain = Promise.resolve();
    scripts.forEach((source) => {
      chain = chain.then(() => new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL(String(source), document.baseURI).href;
        script.onload = resolve;
        script.onerror = () => reject(new Error('无法加载语法扩展：' + source));
        document.head.append(script);
      }));
    });
    return chain;
  }

  function populateEngineSelect() {
    const config = window.REGEXR_CONFIG || {};
    const engines = localEngineConfigs();
    const preferred = config.defaultLocalEngineId || config.localEngineId || state.localEngineId;
    state.localEngineId = engines.some((engine) => engine.id === preferred) ? preferred : engines[0].id;
    ui.engineSelect.replaceChildren();

    engines.forEach((engine) => {
      const option = document.createElement('option');
      option.value = 'local:' + engine.id;
      option.textContent = '◇ ' + (engine.label || engine.id);
      ui.engineSelect.append(option);
    });

    const remote = config.remote || {};
    if (String(remote.url || '').trim()) {
      const option = document.createElement('option');
      option.value = 'remote';
      option.textContent = '◇ ' + String(remote.label || '远程 API');
      ui.engineSelect.append(option);
    }
    ui.engineSelect.value = 'local:' + state.localEngineId;
    applyEngineFlavor(state.localEngineId);
  }

  function populateFlavorSelect() {
    const selected = state.flavor;
    ui.flavorSelect.replaceChildren();
    window.RegexrFlavors.list().forEach((profile) => {
      const option = document.createElement('option');
      option.value = profile.id;
      option.textContent = profile.label;
      ui.flavorSelect.append(option);
    });
    state.flavor = window.RegexrFlavors.list().some((item) => item.id === selected) ? selected : 'javascript';
    ui.flavorSelect.value = state.flavor;
  }

  async function init() {
    initTheme();
    initSidebar();
    try {
      await loadSyntaxScripts();
    } catch (error) {
      showToast(error.message || '语法扩展加载失败');
    }
    populateFlavorSelect();
    populateEngineSelect();
    ui.engineSelect.title = '可选择本地 Worker 引擎或已配置的远程 JSON API';
    ui.flavorSelect.value = state.flavor;
    updateFlavorHint();
    initEvents();
    const legacyData = loadLegacyLocal();
    if (!legacyData) ui.text.value = DEFAULT_TEXT;
    renderPatternHighlight();
    updateFlagUI();
    updateTextStats();
    await refreshSavedRules();
    if (legacyData && !state.savedRules.length) {
      try {
        const now = Date.now();
        const migrated = { ...getDocumentSnapshot(), id: makeSavedId(), createdAt: now, savedAt: now, updatedAt: now };
        await writeSavedRule(migrated);
        state.activeSavedId = migrated.id;
        localStorage.removeItem(STORAGE_KEY);
        await refreshSavedRules();
      } catch (_) { /* preserve legacy localStorage if migration is unavailable */ }
    }
    if (makeWorker()) {
      setWorkerStatus('本地 Worker 就绪');
      scheduleRun(80);
    }
  }

  init();
})();
