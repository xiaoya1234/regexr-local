/* Generic JSON API adapter. The UI does not depend on a specific server engine. */
(function (global) {
  'use strict';

  function getConfig() {
    return (global.REGEXR_CONFIG && global.REGEXR_CONFIG.remote) || {};
  }

  function normalizeGroup(group) {
    if (typeof group === 'string' || group == null) return group;
    const index = group.index ?? group.i ?? group.start;
    const length = group.length ?? group.l ?? (group.end != null && index != null ? Number(group.end) - Number(index) : undefined);
    if (index == null || length == null) return group.value == null ? null : String(group.value);
    return { index: Number(index), length: Number(length) };
  }

  function unwrap(payload) {
    if (!payload || typeof payload !== 'object') throw new Error('API 返回内容不是有效 JSON 对象');
    if (payload.success === false || payload.ok === false) {
      const detail = payload.error || payload.data || payload.message;
      throw new Error(typeof detail === 'string' ? detail : (detail && (detail.message || detail.error)) || '正则 API 执行失败');
    }
    const data = payload.data && typeof payload.data === 'object'
      ? payload.data
      : (payload.result && typeof payload.result === 'object' ? payload.result : payload);
    if (data.error) throw new Error(data.error.message || data.error.name || '正则表达式执行失败');
    return data;
  }

  function normalizeResponse(payload, request, remote) {
    const data = unwrap(payload);
    const time = Number(data.timeMs ?? data.elapsedMs ?? data.time) || 0;

    if (request.mode === 'replace') {
      const value = data.replacement ?? data.output ?? data.result;
      if (typeof value !== 'string') throw new Error('替换 API 响应缺少字符串字段 replacement/output/result');
      return { result: value, count: Number(data.count ?? data.matches) || 0, time };
    }

    const rawMatches = Array.isArray(data.matches) ? data.matches : [];
    const matches = rawMatches.map((item) => {
      const index = item.index ?? item.i ?? item.start ?? 0;
      const length = item.length ?? item.l ?? (item.end != null ? Number(item.end) - Number(index) : 0);
      const groups = Array.isArray(item.groups) ? item.groups.map(normalizeGroup)
        : (Array.isArray(item.captures) ? item.captures.map((value) => value == null ? null : String(value)) : []);
      return { index: Number(index) || 0, length: Number(length) || 0, groups };
    });

    return {
      time,
      offsetUnit: data.offsetUnit || remote.offsetUnit || 'utf16',
      matches
    };
  }

  async function solve(request, signal) {
    const remote = getConfig();
    const endpoint = String(remote.url || '').trim();
    if (!endpoint) throw new Error('未配置远程正则 API 地址，请编辑 js/config.js。');

    const headers = Object.assign({ 'Content-Type': 'application/json;charset=UTF-8' }, remote.headers || {});
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      credentials: remote.credentials || 'same-origin',
      signal
    });
    if (!response.ok) throw new Error('Regex API HTTP ' + response.status);

    let payload;
    try {
      payload = await response.json();
    } catch (_) {
      throw new Error('Regex API 没有返回有效 JSON');
    }
    return normalizeResponse(payload, request, remote);
  }

  global.RegexrApi = Object.freeze({ solve, normalizeResponse });
})(window);
