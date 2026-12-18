(() => {
  if (window.__wg?.adapter) return;
  const NS = (window.__wg = window.__wg || {});

  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const HUD_ID = '__wg_hud';
  const MULTI_RE =
    /(\bselect\s+(all|every|each)\b|\bchoose\s+(all|every|each)\b|\b(pick|check)\s+all\b|all\s+that\s+apply|more\s+than\s+one\s+(answer|option)|multiple\s+(answers|options|responses)|选择所有|选出所有|多选|可多选|不定项)/i;

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0.05;
  }
  function clickableOf(el) {
    let cur = el;
    for (let i = 0; i < 5 && cur && cur !== document.body; i += 1) {
      if (cur.matches('button,[role="button"],[role="listitem"],[role="radio"],[role="checkbox"],[tabindex]:not([tabindex="-1"])')) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return el;
  }
  function optionText(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) {
      const m = aria.match(/^option\s*\d+\s*[,:.\-]\s*(.+)$/i);
      if (m) return norm(m[1]);
    }
    let text = norm(el.innerText || el.textContent);
    text = text.replace(/^[A-Da-d][).:]\s+/, '');
    text = text.replace(/^[A-D]\s*\n\s*/, '');
    return text;
  }
  function findCounter() {
    const re = /\b(\d{1,3})\s*\/\s*(\d{1,3})\b/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let best = null;
    while (walker.nextNode()) {
      const text = norm(walker.currentNode.textContent);
      if (!text || text.length > 18) continue;
      const m = text.match(re);
      if (!m) continue;
      const el = walker.currentNode.parentElement;
      if (!isVisible(el) || el.closest('#' + HUD_ID)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.35) continue;
      const current = Number(m[1]);
      const total = Number(m[2]);
      if (total < 2 || current < 0 || current > total) continue;
      if (!best || rect.top < best.top) best = { current, total, el, top: rect.top };
    }
    return best ? { current: best.current, total: best.total, el: best.el } : null;
  }
  function optionCandidates() {
    const selectors = [
      '[role="listitem"]', '[role="button"]', '[role="radio"]', '[role="checkbox"]', 'button',
      '[aria-label^="Option" i]', '[class*="option" i]', '[data-cy*="option" i]'
    ];
    const seen = new Set();
    const out = [];
    for (const sel of selectors) {
      let nodes = [];
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const node of nodes) {
        if (node.closest('#' + HUD_ID)) continue;
        const el = clickableOf(node);
        if (!el || seen.has(el) || !isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < window.innerWidth * 0.1 || rect.height < 40) continue;
        if (rect.width > window.innerWidth * 0.96 && rect.height > window.innerHeight * 0.15) continue;
        const text = optionText(el);
        if (!text || text.length > 400) continue;
        seen.add(el);
        out.push({ el, text, rect, aria: el.getAttribute('aria-label') || '' });
      }
    }
    return out;
  }
  function groupOptions(cands) {
    const groups = new Map();
    for (const c of cands) {
      const parent = c.el.parentElement;
      if (!parent) continue;
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(c);
    }
    let best = null;
    let bestScore = 0;
    for (const arr of groups.values()) {
      if (arr.length < 2 || arr.length > 8) continue;
      const areas = arr.map((x) => x.rect.width * x.rect.height);
      const ratio = Math.max(...areas) / Math.max(1, Math.min(...areas));
      if (ratio > 3) continue;
      const labeled = arr.filter((x) => /^option\s*\d/i.test(x.aria)).length;
      const score = arr.length * 10 + labeled * 6 + (ratio < 1.6 ? 6 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = arr;
      }
    }
    return best;
  }
  function findOptions() {
    const byNumber = new Map();
    for (const el of document.querySelectorAll('[aria-label]')) {
      if (el.closest('#' + HUD_ID)) continue;
      const aria = el.getAttribute('aria-label') || '';
      const m = aria.match(/^option\s*(\d+)\s*[,:.\-]\s*(.+)$/i);
      if (!m || !isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      const n = Number(m[1]);
      const prev = byNumber.get(n);
      const area = rect.width * rect.height;
      if (!prev || area > prev.area) {
        byNumber.set(n, { el, text: norm(m[2]), rect, area, n, aria });
      }
    }
    if (byNumber.size >= 2) {
      const arr = [...byNumber.values()].sort((a, b) => a.n - b.n);
      return { options: arr.map((o, i) => ({ index: i, text: o.text, el: o.el })), strategy: 'aria' };
    }

    const group = groupOptions(optionCandidates());
    if (group && group.length >= 2) {
      const arr = [...group].sort((a, b) => {
        const dy = a.rect.top - b.rect.top;
        return Math.abs(dy) > 40 ? dy : a.rect.left - b.rect.left;
      });
      return { options: arr.map((o, i) => ({ index: i, text: o.text, el: o.el })), strategy: 'group' };
    }
    const geo = geometryOptions(optionCandidates());
    if (geo && geo.length >= 2) {
      const arr = [...geo].sort((a, b) => {
        const dy = a.rect.top - b.rect.top;
        return Math.abs(dy) > 40 ? dy : a.rect.left - b.rect.left;
      });
      return { options: arr.map((o, i) => ({ index: i, text: o.text, el: o.el })), strategy: 'geo' };
    }
    return { options: [], strategy: 'none' };
  }
  function geometryOptions(cands) {
    const arr = cands.filter((c) => {
      const w = c.rect.width / window.innerWidth;
      const h = c.rect.height / window.innerHeight;
      return w >= 0.12 && w <= 0.55 && h >= 0.05 && h <= 0.35 && c.text.length <= 200;
    });
    const seen = new Set();
    const uniq = [];
    for (const c of arr) {
      const key = norm(c.text).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      uniq.push(c);
    }
    return uniq.length >= 2 && uniq.length <= 8 ? uniq : null;
  }
  function findQuestion(options) {
    const optEls = options.map((o) => o.el);
    const usable = (el, text) => {
      if (!el || !text || text.length < 8 || text.length > 1200) return false;
      if (el.closest('#' + HUD_ID)) return false;
      if (optEls.includes(el) || optEls.some((o) => el.contains(o))) return false;
      if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(text)) return false;
      if (!isVisible(el)) return false;
      return true;
    };

    // Wayground：题干通常在 .content-slot / question-text 容器里
    const preferred = ['.content-slot', '[class*="question-text" i]', '[class*="questionText" i]', '[class*="question-title" i]'];
    for (const sel of preferred) {
      let nodes = [];
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      let best = null;
      for (const el of nodes) {
        const text = norm(el.innerText);
        if (!usable(el, text)) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize) || 16;
        const score = text.length + fs * 4;
        if (!best || score > best.score) best = { el, text, score };
      }
      if (best) return { text: best.text, el: best.el };
    }

    const nodes = document.querySelectorAll('div,p,span,h1,h2,h3,h4,strong');
    const cands = [];
    for (const el of nodes) {
      if (optEls.includes(el) || optEls.some((o) => el.contains(o))) continue;
      if (el.closest('#' + HUD_ID)) continue;
      if (!isVisible(el)) continue;
      const text = norm(el.innerText);
      if (text.length < 12 || text.length > 900) continue;
      if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(text)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top < 30 || rect.top > window.innerHeight * 0.7) continue;
      if (rect.height > window.innerHeight * 0.55) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize) || 16;
      if (fs < 14) continue;
      if (text.split(/\s+/).length < 4 && !/[?？]/.test(text)) continue;
      const leaf = el.children.length === 0;
      const score =
        fs * Math.min(text.length, 200) + (leaf ? 60 : 0) + (/[?？]/.test(text) ? 40 : 0);
      cands.push({ el, text, score });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    return { text: cands[0].text, el: cands[0].el };
  }

  function ignoredField(el) {
    if (!el) return true;
    const id = el.id || '';
    if (id === '__anchor-input__') return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    if (el.getAttribute('tabindex') === '-1') return true;
    if (el.hasAttribute('hidden')) return true;
    if (el.closest('#' + HUD_ID)) return true;
    if (el.closest('[role="toolbar"]')) return true;
    return false;
  }
  function fieldStyleOk(el) {
    try {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) < 0.05) return false;
      return true;
    } catch {
      return true;
    }
  }
  function findInputFields() {
    const rich = [];
    const plain = [];
    const richSelectors = [
      '.ProseMirror[contenteditable="true"]',
      '.tiptap[contenteditable="true"]',
      '.ql-editor[contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
      '[contenteditable="true"]'
    ];
    const seen = new Set();
    for (const sel of richSelectors) {
      let nodes = [];
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of nodes) {
        if (seen.has(el) || ignoredField(el) || !fieldStyleOk(el)) continue;
        if (el.closest('.ProseMirror') && el !== el.closest('.ProseMirror')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 80 || rect.height < 8) continue;
        seen.add(el);
        rich.push(el);
      }
      if (rich.length) break;
    }

    let nodes = [];
    try {
      nodes = document.querySelectorAll('input, textarea');
    } catch {}
    for (const el of nodes) {
      if (seen.has(el) || ignoredField(el) || el.disabled || el.readOnly) continue;
      if (!fieldStyleOk(el)) continue;
      if (el.tagName === 'INPUT') {
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        if (!['text', 'search', 'number', ''].includes(type)) continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 30 || rect.height < 8) continue;
      const aria = el.getAttribute('aria-label') || '';
      const ph = el.getAttribute('placeholder') || '';
      const isFib = el.classList.contains('fib-text-input') || /空白/.test(aria) || /输入答案/.test(ph);
      const kind = isFib ? 'blank' : el.tagName === 'TEXTAREA' ? 'textarea' : 'input';
      plain.push({ el, kind });
    }

    if (rich.length) {
      return { inputs: rich, kinds: rich.map(() => 'rich'), input: rich[0], kind: 'rich' };
    }
    if (plain.length) {
      // 多空填空按 DOM 顺序填入
      return {
        inputs: plain.map((x) => x.el),
        kinds: plain.map((x) => x.kind),
        input: plain[0].el,
        kind: plain[0].kind
      };
    }
    return { inputs: [], kinds: [], input: null, kind: '' };
  }
  function detectType(question, options, info) {
    if (options.length >= 2) {
      const roleMulti = options.some((o) => String(o.el.getAttribute('role') || '').toLowerCase() === 'checkbox');
      const clsMulti = options.some((o) => /(^|\s)(is-msq|msq)(\s|$)/i.test(String(o.el.className || '')));
      const textMulti = MULTI_RE.test(norm(question));
      if (roleMulti || clsMulti || textMulti) return 'multiple';
      return 'single';
    }
    if (info.inputs.length) {
      if (info.kinds.some((k) => k === 'rich')) return 'short';
      return 'blank';
    }
    return 'unknown';
  }

  function isLocked(el) {
    if (!el) return false;
    if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled') || el.disabled) return true;
    try {
      return getComputedStyle(el).pointerEvents === 'none';
    } catch {
      return false;
    }
  }
  function clickEl(el) {
    if (!el) return false;
    try {
      el.click();
      return true;
    } catch {}
    try {
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window };
      el.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, isPrimary: true }));
      el.dispatchEvent(new MouseEvent('mousedown', base));
      el.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, isPrimary: true }));
      el.dispatchEvent(new MouseEvent('mouseup', base));
      el.dispatchEvent(new MouseEvent('click', base));
      return true;
    } catch {
      return false;
    }
  }
  function isSelected(el) {
    if (!el) return false;
    if (el.getAttribute?.('aria-checked') === 'true' || el.getAttribute?.('aria-pressed') === 'true') return true;
    const cls = String(el.className || '');
    if (/(^|\s)(is-selected|selected|option-pressed|pressed)(\s|$)/.test(cls)) return true;
    const input = el.querySelector?.('input[type="radio"],input[type="checkbox"]');
    return Boolean(input?.checked);
  }
  function fillInput(el, text) {
    if (!el) return false;
    const value = String(text ?? '');
    try {
      el.focus?.({ preventScroll: true });
    } catch {}
    const editable = el.isContentEditable || el.getAttribute?.('contenteditable') === 'true';
    if (editable) {
      // Tiptap / ProseMirror 等富文本：优先 execCommand 触发内部事务，提交按钮才会启用
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        if (typeof document.execCommand === 'function') {
          document.execCommand('insertText', false, value);
        }
      } catch {}
      if (!norm(el.innerText || el.textContent)) {
        try {
          el.textContent = value;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
        } catch {}
      }
      // 某些编辑器（ProseMirror）不接受 execCommand 时再触发一次 input 让表单校验更新
      try {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      } catch {}
      return true;
    }
    try {
      const win = el.ownerDocument?.defaultView || window;
      const proto =
        el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement?.prototype : win.HTMLInputElement?.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch {
      try {
        el.value = value;
        return true;
      } catch {
        return false;
      }
    }
  }
  function buttons() {
    let list = [];
    try {
      list = [...document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"]')];
    } catch {}
    return list;
  }
  function buttonText(el) {
    return norm(el.innerText || el.value || el.getAttribute?.('aria-label') || '');
  }
  function findSubmitButton() {
    const re = /^(提交|提交答案|确定|确认|检查|submit|submit answer|check|check answer|enter)$/i;
    for (const el of buttons()) {
      if (el.closest('#' + HUD_ID) || !isVisible(el)) continue;
      if (re.test(buttonText(el))) return el;
    }
    return null;
  }
  function findNextButton() {
    const re = /^(下一个问题|下一题|下一关|继续|next question|next|continue)$/i;
    for (const el of buttons()) {
      if (el.closest('#' + HUD_ID) || !isVisible(el)) continue;
      if (re.test(buttonText(el))) return el;
    }
    return null;
  }
  function submitInput() {
    const btn = findSubmitButton();
    if (!btn || isLocked(btn)) return false;
    return clickEl(btn);
  }
  function clickNext() {
    const btn = findNextButton();
    if (!btn || isLocked(btn)) return false;
    return clickEl(btn);
  }

  // 不在选项上添加任何高亮边框：浏览器页面不注入视觉标识。
  function highlight() {}
  function clearHighlight() {}
  function parse() {
    const counter = findCounter();
    const found = findOptions();
    const question = findQuestion(found.options);
    const info = findInputFields();
    const type = detectType(question?.text || '', found.options, info);
    return {
      url: location.href,
      counter,
      question: question?.text || '',
      questionEl: question?.el || null,
      options: found.options,
      strategy: found.strategy,
      type,
      input: info.input,
      inputs: info.inputs,
      inputKind: info.kind,
      blankCount: type === 'blank' ? info.inputs.length : 0
    };
  }
  function snapshot() {
    const parsed = parse();
    const hasQuestion = Boolean(parsed.question || parsed.options.length || parsed.input);
    return {
      url: parsed.url,
      count: hasQuestion ? 1 : 0,
      counter: parsed.counter ? { current: parsed.counter.current, total: parsed.counter.total } : null,
      question: parsed.question,
      type: parsed.type,
      options: parsed.options.map((o) => ({ index: o.index, text: o.text })),
      input: Boolean(parsed.input),
      inputs: parsed.inputs.length,
      inputKind: parsed.inputKind,
      strategy: parsed.strategy
    };
  }

  NS.adapter = {
    parse, snapshot, clickEl, fillInput, submitInput, clickNext, findSubmitButton, findNextButton,
    isSelected, isLocked, highlight, clearHighlight
  };
})();
