(() => {
  if (window.__wg?.cxMain) return;
  const NS = (window.__wg = window.__wg || {});
  const A = NS.cxAdapter;
  const I = NS.cxImage;
  const F = NS.cxFill;
  const H = NS.hud;

  let settings = {};
  let running = false;
  let token = 0;
  let total = 0;
  let filled = 0;
  let skipped = 0;
  let failed = [];
  let lastReport = '';
  const DONE_KEY = `wg_exam_done_v1:${location.origin}${location.pathname}${location.search}`;
  let doneKeys = new Set();
  let doneLoaded = false;
  const processed = new Set();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (min, max) => Math.floor(min + Math.random() * Math.max(1, max - min));

  function winSe() {
    return document.scrollingElement || document.documentElement || document.body || null;
  }

  function winTop() {
    return window.scrollY || winSe()?.scrollTop || document.body?.scrollTop || 0;
  }

  function scrollRange(c) {
    if (c.win) {
      const height = Number(window.innerHeight || document.documentElement?.clientHeight) || 0;
      const se = winSe();
      const scrollHeight = Math.max(
        Number(se?.scrollHeight) || 0,
        Number(document.documentElement?.scrollHeight) || 0,
        Number(document.body?.scrollHeight) || 0
      );
      return { top: Number(winTop()) || 0, max: Math.max(0, scrollHeight - height), height };
    }
    const height = Number(c.el.clientHeight) || 0;
    const scrollHeight = Number(c.el.scrollHeight) || 0;
    return { top: Number(c.el.scrollTop) || 0, max: Math.max(0, scrollHeight - height), height };
  }

  function setScroll(c, y) {
    const target = Math.max(0, Math.round(y));
    if (c.win) {
      try {
        window.scrollTo(0, target);
      } catch {}
      try {
        if (Math.abs(winTop() - target) > 2) {
          const se = winSe();
          if (se) se.scrollTop = target;
          if (document.body && Math.abs(winTop() - target) > 2) document.body.scrollTop = target;
        }
      } catch {}
      return;
    }
    try {
      c.el.scrollTop = target;
    } catch {}
  }

  // 找到真正的滚动容器：学习通可能是 window、body，或任意内部可滚动元素（包括 overflow:hidden 的程序滚动容器）。
  function scrollables() {
    const out = [];
    const seen = new Set();
    const add = (el, win) => {
      if (!el || seen.has(el)) return;
      const probe = { el, win };
      const { max, height } = scrollRange(probe);
      if (!Number.isFinite(max) || max <= 24 || height < 100) return;
      seen.add(el);
      out.push({ ...probe, range: max });
    };
    add(winSe(), true);
    if (document.body) add(document.body, false);
    let nodes = [];
    try {
      nodes = [...document.querySelectorAll('div, section, main, article')];
    } catch {}
    for (const el of nodes) {
      if (!el || el.closest?.('.__wg_hud')) continue;
      if (el.clientHeight < 100 || el.clientWidth < 100) continue;
      if (el.scrollHeight <= el.clientHeight + 24) continue;
      add(el, false);
    }
    const winItems = out.filter((c) => c.win);
    const innerItems = out.filter((c) => !c.win).sort((a, b) => b.range - a.range);
    return [...winItems, ...innerItems];
  }

  function nextFrame(fn) {
    try {
      if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(fn);
    } catch {}
    return setTimeout(fn, 16);
  }

  // 逐帧平滑滚动，避免整屏跳到底带来的跳动与卡顿。
  async function animateScroll(c, from, to, duration = 170) {
    if (Math.abs(to - from) < 1) return;
    const hasRaf = (() => {
      try {
        return typeof requestAnimationFrame === 'function';
      } catch {
        return false;
      }
    })();
    if (!hasRaf) {
      setScroll(c, to);
      await sleep(60);
      return;
    }
    await new Promise((resolve) => {
      const startedAt = Date.now();
      const step = () => {
        if (!running) {
          resolve();
          return;
        }
        const t = Math.min(1, (Date.now() - startedAt) / Math.max(1, duration));
        const eased = 1 - Math.pow(1 - t, 3);
        setScroll(c, from + (to - from) * eased);
        if (t < 1) nextFrame(step);
        else resolve();
      };
      nextFrame(step);
    });
    setScroll(c, to);
  }

  function snapshotScroll() {
    return scrollables().map((c) => ({ c, top: scrollRange(c).top }));
  }

  async function restoreScroll(snap) {
    for (const item of snap) {
      const cur = scrollRange(item.c);
      if (Math.abs(cur.top - item.top) > 2) await animateScroll(item.c, cur.top, item.top, 140);
    }
  }

  // 启动时渐进滚动到底再回到原位，触发懒加载，避免一次跳到底造成卡顿。
  async function preloadScroll(tk) {
    const containers = scrollables();
    for (const c of containers) {
      const start = scrollRange(c).top;
      let y = start;
      let moved = false;
      const startedAt = Date.now();
      for (let step = 0; step < 48; step += 1) {
        if (!running || tk !== token || Date.now() - startedAt > 8000) break;
        const cur = scrollRange(c);
        if (y >= cur.max - 2) break;
        const stride = Math.max(240, Math.floor(cur.height * 0.75));
        const next = Math.min(cur.max, y + stride);
        if (next <= y + 2) break;
        await animateScroll(c, cur.top, next, 160);
        await sleep(70);
        const after = scrollRange(c);
        if (after.top <= y + 2 && step === 0) break;
        if (after.top > start + 2) moved = true;
        y = Math.max(y, after.top);
      }
      if (moved) {
        await animateScroll(c, scrollRange(c).top, start, 140);
      }
    }
  }

  // 向下滚一屏，用于“关闭启动滚动加载”时仍能按需加载/进入下一批题目。
  async function scrollNextBatch(tk) {
    const containers = scrollables();
    for (const c of containers) {
      if (!running || tk !== token) return false;
      const before = scrollRange(c);
      if (before.top >= before.max - 4) continue;
      const stride = Math.max(260, Math.floor(before.height * 0.75));
      const next = Math.min(before.max, before.top + stride);
      if (next <= before.top + 2) continue;
      await animateScroll(c, before.top, next, 170);
      await sleep(70);
      const after = scrollRange(c);
      if (after.top > before.top + 2) return true;
    }
    return false;
  }

  function visibleButton(el) {
    try {
      if (!el || !el.isConnected) return false;
      if (el.disabled || el.hasAttribute?.('disabled') || el.getAttribute?.('aria-disabled') === 'true') return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 10) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0.05;
    } catch {
      return false;
    }
  }

  // 分页型测验（一次只显示一题）的“下一题 / 下一页”按钮。
  function findNextButton() {
    let nodes = [];
    try {
      nodes = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')];
    } catch {}
    for (const el of nodes) {
      if (!visibleButton(el)) continue;
      if (el.closest?.('.__wg_hud')) continue;
      const text = String(el.innerText || el.value || el.textContent || '').replace(/\s+/g, '').trim();
      if (!/^(下一题|下一页|下一关)$/.test(text)) continue;
      return el;
    }
    return null;
  }

  async function ensureDone() {
    if (doneLoaded) return;
    doneLoaded = true;
    const stored = await chrome.storage.local.get(DONE_KEY).catch(() => ({}));
    doneKeys = new Set(Object.keys(stored[DONE_KEY] || {}));
  }
  function saveDone() {
    const obj = {};
    doneKeys.forEach((key) => (obj[key] = Date.now()));
    try { chrome.storage.local.set({ [DONE_KEY]: obj }); } catch {}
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
  function report(status, detail, tone) {
    const key = `${status}|${detail}|${tone}`;
    if (key === lastReport) return;
    lastReport = key;
    H?.set({ status, detail, tone });
    send({
      type: 'WG_STATE',
      state: { status, detail, question: filled, total, tone }
    });
  }
  function log(level, text) {
    send({ type: 'WG_LOG', level, text });
  }
  function stop(reason) {
    running = false;
    token += 1;
    saveDone();
    report('已停止', reason || '', 'idle');
    send({ type: 'WG_STOPPED', reason: 'stop' });
    log('warn', `停止：${reason || ''}`);
  }
  function finish() {
    running = false;
    token += 1;
    saveDone();
    const extra = failed.length ? `，${failed.length} 题失败` : '';
    const skipNote = skipped ? `，跳过 ${skipped} 题` : '';
    const detail = `${filled}/${total} 已填${extra}${skipNote}，请检查后手动提交`;
    H?.set({ status: '已填完', detail, tone: failed.length ? 'warn' : 'ok' });
    send({
      type: 'WG_STATE',
      state: { status: '已填完', detail, question: filled, total, tone: failed.length ? 'warn' : 'ok' }
    });
    send({ type: 'WG_STOPPED', reason: 'filled' });
    log('ok', `整卷完成：${detail}`);
  }

  function stopWith(status, detail, tone) {
    running = false;
    token += 1;
    saveDone();
    H?.set({ status, detail, tone });
    send({ type: 'WG_STATE', state: { status, detail, question: filled, total, tone } });
    send({ type: 'WG_STOPPED', reason: 'notfound' });
    log('error', `${status}：${detail}`);
  }

  function start(next) {
    settings = next || {};
    token += 1;
    running = true;
    total = 0;
    filled = 0;
    skipped = 0;
    failed = [];
    lastReport = '';
    processed.clear();
    F.clearMarks();

    H.setEnabled?.(settings.pageHud === true);
    H.ensure();
    H.onStop(() => {
      if (running) stop('用户点击 HUD');
    });
    report('扫描中', '正在查找题目…', 'work');
    log('info', '学习通整卷模式启动（只填不交）');
    run(token);
  }

  async function run(tk) {
    try {
      try {
        await NS.cxFont?.ready?.();
      } catch {}
      const fontInfo = NS.cxFont?.info?.();
      if (fontInfo?.mapped) log('info', `字体解密已就绪：${fontInfo.mapped} 个字形`);

      if (settings.examScrollLoad) {
        report('整卷模式', '正在滚动加载题目…', 'work');
        await preloadScroll(tk);
        A.invalidate?.();
      }

      const seen = new Set();
      await ensureDone();
      let nextClicks = 0;
      let stalledClicks = 0;

      for (let pass = 0; pass < 80; pass += 1) {
        if (!running || tk !== token) return;
        const scan = A.scan();
        if (!scan.count && total === 0) {
          // 页面可能懒加载：关闭预加载时先向下滚一屏再判定，避免误报“未识别到题目”。
          const scrolled = settings.examScrollLoad ? false : await scrollNextBatch(tk);
          if (scrolled) {
            await sleep(220);
            A.invalidate?.();
            continue;
          }
          stopWith(
            '未识别到题目',
            '当前页可能不是作答页，或没有可编辑的答案框；请点“探测”查看诊断',
            'error'
          );
          return;
        }
        total = Math.max(total, scan.count);
        report('整卷模式', `识别 ${scan.count} 题 · 已填 ${filled}`, 'work');

        let acted = false;
        for (const q of scan.questions) {
          if (!running || tk !== token) return;
          if (seen.has(q.key)) continue;
          seen.add(q.key);

          if (q.type === 'unknown') {
            failed.push(q.index + 1);
            F.mark(q, 'fail', '无法识别题型');
            processed.add(q.key);
            continue;
          }
          if (
            !q.options.length &&
            !q.inputs.length &&
            !q.textarea &&
            !q.iframe &&
            !q.editable &&
            !q.blankCells?.length
          ) {
            failed.push(q.index + 1);
            F.mark(q, 'fail', '无可用输入控件');
            processed.add(q.key);
            continue;
          }
          if (processed.has(q.key)) {
            skipped += 1;
            F.mark(q, 'skip', '本次已处理');
            continue;
          }
          const answered = q.answered;
          if (settings.examSkipAnswered && answered) {
            skipped += 1;
            F.mark(q, 'skip', '已有答案');
            doneKeys.add(q.key);
            processed.add(q.key);
            continue;
          }

          try {
            await handle(q, tk);
          } catch (e) {
            failed.push(q.index + 1);
            try {
              F.mark(q, 'fail', '异常：' + (e?.message || e));
            } catch {}
            log('error', `第 ${q.index + 1} 题异常：${e?.message || e}`);
          }
          processed.add(q.key);
          acted = true;
        }

        if (!running || tk !== token) return;
        if (acted) {
          await sleep(220);
          continue;
        }

        // 当前已加载题目处理完，尝试进入下一批：
        // 1) 分页型测验：点击“下一题 / 下一页”
        const nextBtn = findNextButton();
        if (nextBtn && nextClicks < 40 && stalledClicks < 2) {
          const beforeCount = scan.questions.length;
          const beforeFirst = scan.questions[0]?.key || '';
          try {
            nextBtn.click();
          } catch {
            try {
              nextBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            } catch {}
          }
          nextClicks += 1;
          await sleep(650);
          A.invalidate?.();
          const after = A.scan();
          const changed =
            after.questions.length !== beforeCount || (after.questions[0]?.key || '') !== beforeFirst;
          if (changed) {
            stalledClicks = 0;
            continue;
          }
          stalledClicks += 1;
          if (stalledClicks < 2) continue;
        }

        // 2) 懒加载长页面：逐屏平滑加载下一批；若连续 2 屏都没有新题，平滑回到原位置并结束。
        const beforeScroll = snapshotScroll();
        let foundNew = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const scrolled = await scrollNextBatch(tk);
          if (!scrolled) break;
          await sleep(160);
          A.invalidate?.();
          const rescan = A.scan();
          if (rescan.questions.some((q) => !seen.has(q.key))) {
            foundNew = true;
            break;
          }
        }
        if (foundNew) {
          continue;
        }
        await restoreScroll(beforeScroll);
        break;
      }

      if (!running || tk !== token) return;
      finish();
    } catch (e) {
      if (tk === token) stop('运行异常：' + (e?.message || e));
    }
  }

  async function solve(q, images) {
    if (settings.useCache !== false && q.type !== 'short') {
      const cached = await send({ type: 'GET_CACHE', hash: q.key });
      const entry = cached?.entry;
      const answer = entry?.answer;
      const sameQuestion = entry && entry.question === q.stem && entry.type === q.type;
      if (q.type === 'blank') {
        const blanks = answer?.blanks;
        if (sameQuestion && Number(entry.blankCount) === q.blankCount && Array.isArray(blanks) && blanks.length === q.blankCount) {
          return { ok: true, type: 'blank', blanks, source: 'cache' };
        }
      } else if (sameQuestion && answer?.indices?.length) {
        return { ok: true, type: q.type, indices: answer.indices, source: 'cache' };
      }
    }

    const res = await send({
      type: 'SOLVE_EXAM',
      hash: q.key,
      payload: {
        question: q.stem,
        type: q.type,
        options: q.options.map((o) => o.text),
        blankCount: q.blankCount,
        images
      }
    });
    if (!res?.ok) return { ok: false, error: res?.error || '判题失败' };
    return { ...res, source: 'llm' };
  }

  async function handle(q, tk) {
    const started = Date.now();
    report('判题中', q.stem.slice(0, 60), 'work');
    const images = q.images?.length ? await I.prepare(q.images) : [];
    if (!running || tk !== token) return;
    const ans = await solve(q, images);
    if (!running || tk !== token) return;

    if (!ans.ok) {
      failed.push(q.index + 1);
      F.mark(q, 'fail', ans.error);
      log('warn', `第 ${q.index + 1} 题失败：${ans.error}`);
      report('整卷模式', `已填 ${filled}/${total} · ${failed.length} 题失败`, 'warn');
      return;
    }

    if (settings.dryRun) {
      const preview =
        ans.type === 'blank'
          ? (ans.blanks || []).join(' / ')
          : ans.type === 'short'
            ? (ans.text || '').slice(0, 80)
            : (ans.indices || []).map((i) => q.options[i]?.text).filter(Boolean).join(' / ');
      skipped += 1;
      F.mark(q, 'skip', `演练建议：${preview}`);
      log('info', `第 ${q.index + 1} 题演练建议：${preview}`);
      report('演练模式', `第 ${q.index + 1} 题 · ${preview}`.slice(0, 90), 'work');
      return;
    }

    const min = settings.minDelay ?? 1200;
    const max = settings.maxDelay ?? 2600;
    const conf = Number.isFinite(ans.confidence) ? ans.confidence : 0.8;
    await sleep(Math.max(0, rand(min, max) - (Date.now() - started)));
    if (!running || tk !== token) return;

    const y = window.scrollY;
    let ok = false;
    let note = ans.source === 'cache' ? '缓存命中' : `模型作答 ${Math.round(conf * 100)}%`;

    try {
      if (q.type === 'blank') {
        const res = await F.fillBlanks(q, ans.blanks || []);
        ok = res.ok;
        if (!res.complete) note = '部分空未填';
        else if (res.visual) note = '空框直写，请核对';
      } else if (q.type === 'short') {
        ok = F.fillEditor(q, ans.text || '');
      } else {
        ok = F.choose(q, ans.indices || [], q.type);
        if (ok && ans.indices?.length) {
          let verified = false;
          for (let check = 0; check < 2; check += 1) {
            await sleep(check === 0 ? 150 : 300);
            const selected = q.options.filter((o) => A.isSelected(o)).length;
            const allIntended = ans.indices.every((i) => A.isSelected(q.options[i]));
            const extra = q.type === 'multiple' ? selected > ans.indices.length : selected > 1;
            if (allIntended && !extra) {
              verified = true;
              break;
            }
          }
          if (!verified) {
            ok = false;
            note = '选项未选中';
          }
        }
      }

      if (ok && settings.mode === 'exam' && (q.type === 'blank' || q.type === 'short')) {
        if (F.save(q)) await sleep(700);
      }
    } catch (e) {
      ok = false;
      note = '写入异常：' + (e?.message || e);
      log('error', `第 ${q.index + 1} 题写入异常：${e?.message || e}`);
    }

    window.scrollTo(0, y);
    F.mark(q, ok ? 'ok' : 'fail', note);
    if (ok) { filled += 1; doneKeys.add(q.key); } else failed.push(q.index + 1);
    log(ok ? 'info' : 'warn', `第 ${q.index + 1} 题[${q.type}] ${ok ? '已填' : '失败'}（${note}）`);
    report('整卷模式', `已填 ${filled}/${total}`, ok ? 'ok' : 'work');
  }

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && e.shiftKey && e.code === 'KeyS') {
        e.preventDefault();
        if (running) stop('快捷键 Alt+Shift+S');
      }
    },
    true
  );

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'WG_START') {
      start(msg.settings);
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === 'WG_STOP') {
      if (running) stop('面板停止');
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === 'WG_PROBE') {
      Promise.resolve(NS.cxFont?.ready?.()).then(
        () => sendResponse({ snapshot: A.snapshot() }),
        () => sendResponse({ snapshot: A.snapshot() })
      );
      return true;
    }
    return false;
  });

  NS.cxMain = { start, stop: () => stop('调试停止') };
})();
