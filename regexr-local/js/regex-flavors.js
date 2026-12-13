/* Syntax compatibility profiles: common conversions to native JavaScript RegExp. */
(function (root) {
  'use strict';
  const profiles = {
    javascript: { label: 'JavaScript', flags: ['g', 'i', 'm', 's', 'u', 'y'] },
    python: { label: 'Python re · 常用语法兼容', flags: ['g', 'i', 'm', 's', 'u', 'x'] },
    java: { label: 'Java Pattern · 常用语法兼容', flags: ['g', 'i', 'm', 's', 'u', 'x'] },
    dotnet: { label: '.NET Regex · 常用语法兼容', flags: ['g', 'i', 'm', 's', 'u', 'x'] },
    pcre2: { label: 'PCRE2 · 常用语法兼容', flags: ['g', 'i', 'm', 's', 'u', 'x', 'U'] },
    re2: { label: 'Go / Rust / RE2 语法子集 · JS 执行', flags: ['g', 'i', 'm', 's', 'u'] }
  };

  const escapeLiteral = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function stripExtended(pattern) {
    let out = '', inClass = false;
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (c === '\\' && i + 1 < pattern.length) { out += c + pattern[++i]; continue; }
      if (inClass) { out += c; if (c === ']') inClass = false; continue; }
      if (c === '[') { inClass = true; out += c; }
      else if (c === '#') { while (i + 1 < pattern.length && pattern[i + 1] !== '\n' && pattern[i + 1] !== '\r') i++; }
      else if (!/\s/.test(c)) out += c;
    }
    return out;
  }

  function transformPattern(pattern, flavor) {
    let out = '', inClass = false;
    for (let i = 0; i < pattern.length;) {
      const c = pattern[i];
      if (c === '[' && (i === 0 || pattern[i - 1] !== '\\')) { inClass = true; out += c; i++; continue; }
      if (c === ']' && inClass && pattern[i - 1] !== '\\') { inClass = false; out += c; i++; continue; }

      if (!inClass && (flavor === 'java' || flavor === 'pcre2') && pattern.startsWith('\\Q', i)) {
        const end = pattern.indexOf('\\E', i + 2);
        out += escapeLiteral(pattern.slice(i + 2, end < 0 ? pattern.length : end));
        i = end < 0 ? pattern.length : end + 2;
        continue;
      }
      if (!inClass && (flavor === 'python' || flavor === 'pcre2' || flavor === 're2') && pattern.startsWith('(?P<', i)) {
        out += '(?<'; i += 4; continue;
      }
      if (!inClass && (flavor === 'python' || flavor === 'pcre2') && pattern.startsWith('(?P=', i)) {
        const end = pattern.indexOf(')', i + 4);
        if (end < 0) throw new SyntaxError('命名反向引用缺少右括号：(?P=name)');
        const name = pattern.slice(i + 4, end);
        if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new SyntaxError('不支持的命名组名称：' + name);
        out += '\\k<' + name + '>'; i = end + 1; continue;
      }
      if (!inClass && flavor === 'dotnet' && pattern.startsWith("(?'", i)) {
        const end = pattern.indexOf("'", i + 3);
        if (end < 0) throw new SyntaxError(".NET 命名组缺少结束引号");
        const name = pattern.slice(i + 3, end);
        if (!/^[A-Za-z_]\w*$/.test(name)) throw new SyntaxError('.NET 捕获组名称无效：' + name);
        out += '(?<' + name + '>'; i = end + 1; continue;
      }

      if (c === '\\' && i + 1 < pattern.length) {
        const next = pattern[i + 1];
        if (!inClass && flavor === 'dotnet' && next === 'k' && pattern[i + 2] === "'") {
          const end = pattern.indexOf("'", i + 3);
          if (end < 0) throw new SyntaxError(".NET 命名反向引用缺少结束引号");
          out += '\\k<' + pattern.slice(i + 3, end) + '>'; i = end + 1; continue;
        }
        if (!inClass && ['python', 'java', 'dotnet', 'pcre2', 're2'].includes(flavor) && next === 'A') {
          out += '(?<![\\s\\S])'; i += 2; continue;
        }
        if (!inClass && ['python', 'java', 'dotnet', 'pcre2', 're2'].includes(flavor) && next === 'z') {
          out += '(?![\\s\\S])'; i += 2; continue;
        }
        if (!inClass && flavor === 'pcre2' && next === 'R') {
          out += '(?:\\r\\n|[\\n\\v\\f\\r\\u0085\\u2028\\u2029])'; i += 2; continue;
        }
        if (!inClass && flavor === 'pcre2' && next === 'h') {
          out += '[\\t \\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000]'; i += 2; continue;
        }
        if (!inClass && flavor === 'pcre2' && next === 'v') {
          out += '[\\n\\v\\f\\r\\u0085\\u2028\\u2029]'; i += 2; continue;
        }
        out += c + next; i += 2; continue;
      }
      out += c; i++;
    }
    return out;
  }

  function toggleUngreedy(pattern) {
    let out = '', inClass = false;
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (c === '\\' && i + 1 < pattern.length) { out += c + pattern[++i]; continue; }
      if (c === '[') inClass = true;
      if (c === ']') inClass = false;
      out += c;
      if (inClass) continue;
      const isGroupModifier = c === '?' && pattern[i - 1] === '(';
      if (isGroupModifier) continue;
      if (c === '*' || c === '+' || c === '?') {
        if (pattern[i + 1] === '?') i++;
        else out += '?';
      } else if (c === '}' && /\{\d+(,\d*)?\}$/.test(out.slice(out.lastIndexOf('{')))) {
        if (pattern[i + 1] === '?') i++;
        else out += '?';
      }
    }
    return out;
  }

  function validateRe2(pattern) {
    if (/\(\?(?:[=!]|<[=!]|>|R|0|&|P=)/.test(pattern)) throw new SyntaxError('RE2 不支持前后查找、原子组或递归结构。');
    if (/(^|[^\\])\\(?:[1-9]|k[<{'])/.test(pattern)) throw new SyntaxError('RE2 不支持反向引用。');
    if (/(?:\*|\+|\?|\})\+/.test(pattern)) throw new SyntaxError('RE2 不支持占有量词。');
  }

  function prepare(pattern, flags, flavor) {
    flavor = profiles[flavor] ? flavor : 'javascript';
    const profile = profiles[flavor];
    const requested = new Set(String(flags || '').split(''));
    const unsupported = [...requested].filter((flag) => !profile.flags.includes(flag));
    if (unsupported.length) throw new SyntaxError(profile.label + ' 不支持标识：' + unsupported.join(''));
    if (typeof profile.prepare === 'function') {
      const custom = profile.prepare(String(pattern || ''), [...requested]);
      return { pattern: custom.pattern, flags: custom.flags, flavor, label: profile.label };
    }
    let source = String(pattern || '');
    // Validate user syntax before compatibility transforms. For example, \A
    // is rewritten to a JS-only anchor assertion and must not be mistaken
    // for a user-authored look-behind in the RE2 subset.
    if (flavor === 're2') validateRe2(source);
    if (requested.has('x')) source = stripExtended(source);
    source = transformPattern(source, flavor);
    if (requested.has('U')) source = toggleUngreedy(source);
    return {
      pattern: source,
      flags: [...requested].filter((flag) => flag !== 'x' && flag !== 'U').join(''),
      flavor,
      label: profiles[flavor].label
    };
  }

  root.RegexrFlavors = Object.freeze({
    register(id, profile) {
      if (!/^[a-z][a-z0-9_-]*$/i.test(id) || !profile || typeof profile.prepare !== 'function') {
        throw new TypeError('自定义语法配置需要合法 id 和 prepare(pattern, flags) 函数');
      }
      profiles[id] = { label: String(profile.label || id), flags: Array.isArray(profile.flags) ? profile.flags.slice() : ['g', 'i', 'm', 's'], prepare: profile.prepare };
    },
    list: () => Object.keys(profiles).map((id) => ({ id, label: profiles[id].label })),
    get: (id) => Object.assign({ id: profiles[id] ? id : 'javascript' }, profiles[id] || profiles.javascript),
    supportedFlags: (id) => (profiles[id] || profiles.javascript).flags.slice(),
    prepare
  });
})(typeof self !== 'undefined' ? self : window);
