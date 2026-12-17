(() => {
  const NS = (window.__wg = window.__wg || {});
  if (NS.solver) return;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  function questionHash(type, question, options, blankCount) {
    const base = [
      type || '',
      norm(question),
      options.map((o) => norm(typeof o === 'string' ? o : o.text)).sort().join('|'),
      type === 'blank' ? String(blankCount || 1) : ''
    ].join('||');
    return hash(base);
  }

  let settings = { useCache: true, confidenceThreshold: 0.6 };

  function configure(next) {
    if (next) settings = { ...settings, ...next };
  }

  function send(msg) {
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.then === 'function') {
        return p.catch((e) => ({ ok: false, error: String(e) }));
      }
      return Promise.resolve({ ok: false, error: '扩展未响应' });
    } catch (e) {
      return Promise.resolve({ ok: false, error: String(e) });
    }
  }

  function extractScramble(question) {
    const groups = question.match(/\b(?:[A-Z]\s+){2,}[A-Z]\b/g) || [];
    for (const group of groups) {
      const letters = group.replace(/\s+/g, '');
      if (letters.length >= 3) return letters;
    }
    return null;
  }
  function lettersOf(text) {
    return String(text || '')
      .toUpperCase()
      .replace(/[^A-Z]/g, '')
      .split('')
      .sort()
      .join('');
  }
  function ruleAnswer(parsed) {
    const scramble = extractScramble(parsed.question);
    if (scramble && parsed.options.length) {
      const target = lettersOf(scramble);
      const hits = parsed.options.filter((o) => lettersOf(o.text) === target);
      if (hits.length === 1) {
        return { index: hits[0].index, confidence: 1, reason: '字母重排匹配', source: 'rule' };
      }
    }
    return null;
  }

  function resolveType(parsed) {
    if (parsed.type && parsed.type !== 'unknown') return parsed.type;
    if (parsed.options.length >= 2) return 'single';
    if (parsed.inputs?.length || parsed.input) {
      if (parsed.inputKind === 'rich') return 'short';
      return 'blank';
    }
    return 'unknown';
  }

  async function decide(parsed) {
    const type = resolveType(parsed);
    const optionTexts = type === 'single' || type === 'multiple' ? parsed.options.map((o) => o.text) : [];
    const blankCount =
      type === 'blank' ? Math.max(1, parsed.inputs?.length || parsed.blankCount || 1) : 0;
    const hashKey = questionHash(type, parsed.question, optionTexts, blankCount);

    if (settings.useCache) {
      const res = await send({ type: 'GET_CACHE', hash: hashKey });
      const entry = res?.entry;
      if (entry?.answer) {
        const ans = entry.answer;
        const confidence = entry.confidence ?? 0.9;
        if (type === 'multiple' && Array.isArray(ans.indices) && ans.indices.length) {
          const indices = ans.indices.filter((i) => Number.isInteger(i) && parsed.options[i]);
          if (indices.length) {
            return { indices, confidence, reason: entry.reason || '缓存命中', source: 'cache', hash: hashKey };
          }
        }
        if (type === 'single' && Array.isArray(ans.indices) && parsed.options[ans.indices[0]]) {
          return {
            index: ans.indices[0],
            confidence,
            reason: entry.reason || '缓存命中',
            source: 'cache',
            hash: hashKey
          };
        }
        if (type === 'blank' && Array.isArray(ans.blanks) && ans.blanks.length) {
          return {
            blanks: ans.blanks,
            text: ans.blanks[0],
            confidence,
            reason: entry.reason || '缓存命中',
            source: 'cache',
            hash: hashKey
          };
        }
      }
      if (entry?.answerText) {
        if (type === 'blank') {
          return {
            blanks: [entry.answerText],
            text: entry.answerText,
            confidence: entry.confidence ?? 0.9,
            reason: entry.reason || '缓存命中',
            source: 'cache',
            hash: hashKey
          };
        }
        if (type === 'short') {
          return {
            text: entry.answerText,
            confidence: entry.confidence ?? 0.9,
            reason: entry.reason || '缓存命中',
            source: 'cache',
            hash: hashKey
          };
        }
        if (type === 'single') {
          const index = parsed.options.findIndex((o) => norm(o.text) === norm(entry.answerText));
          if (index >= 0) {
            return {
              index,
              confidence: entry.confidence ?? 0.9,
              reason: entry.reason || '缓存命中',
              source: 'cache',
              hash: hashKey
            };
          }
        }
      }
    }

    if (type === 'single') {
      const ruled = ruleAnswer(parsed);
      if (ruled) return { ...ruled, hash: hashKey };
    }

    if (type === 'unknown') {
      return { error: '未识别到可作答题型', source: 'none', hash: hashKey };
    }

    const res = await send({
      type: 'SOLVE_EXAM',
      hash: hashKey,
      payload: {
        question: parsed.question,
        type,
        options: optionTexts,
        blankCount
      }
    });

    if (!res?.ok) {
      return { error: res?.error || '判题失败', source: 'none', hash: hashKey };
    }

    const confidence = res.confidence ?? 0.6;
    const reason = res.reason;

    if (type === 'multiple') {
      const indices = Array.isArray(res.indices) ? res.indices : [];
      const valid = [...new Set(indices)].filter((i) => Number.isInteger(i) && parsed.options[i]);
      if (!valid.length) {
        return { error: '模型返回的多选答案无效', source: 'none', hash: hashKey };
      }
      return { indices: valid, confidence, reason, source: 'llm', hash: hashKey };
    }

    if (type === 'blank') {
      let blanks = Array.isArray(res.blanks) ? res.blanks.map((x) => String(x ?? '').trim()) : [];
      if (!blanks.length && res.text) blanks = [String(res.text).trim()];
      blanks = blanks.filter(Boolean);
      if (!blanks.length) {
        return { error: '模型未给出填空答案', source: 'none', hash: hashKey };
      }
      return { blanks, text: blanks[0], confidence, reason, source: 'llm', hash: hashKey };
    }

    if (type === 'short') {
      const text = String(res.text || '').trim();
      if (!text) {
        return { error: '模型未给出简答内容', source: 'none', hash: hashKey };
      }
      return { text, confidence, reason, source: 'llm', hash: hashKey };
    }

    const index =
      Array.isArray(res.indices) && res.indices.length ? res.indices[0] : res.index;
    if (!Number.isInteger(index) || !parsed.options[index]) {
      return { error: '模型返回的选项下标无效', source: 'none', hash: hashKey };
    }
    return { index, confidence, reason, source: 'llm', hash: hashKey };
  }

  NS.solver = { configure, decide };
})();
