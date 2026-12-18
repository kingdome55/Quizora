(() => {
  const NS = (window.__wg = window.__wg || {});
  if (NS.main) return;
  const A = NS.adapter;
  const S = NS.solver;
  const H = NS.hud;

  let settings = {};
  let running = false;
  let timer = null;
  let busy = false;
  let runToken = 0;
  let current = { sig: null, clickedAt: 0, retried: false, nextClicked: false, counter: null, startedAt: 0 };
  let lastDrySig = null;
  let lastAnswer = null;
  let questionNo = 0;
  let totalNo = 0;
  let lastSeenAt = 0;
  let lastReport = '';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (min, max) => Math.floor(min + Math.random() * Math.max(1, max - min));
  const send = (msg) => {
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {}
  };
  function sigOf(p) {
    const counter = p.counter ? `${p.counter.current}/${p.counter.total}` : '?';
    return [p.type || '', counter, p.question, p.options.map((o) => o.text).join('§')].join('|');
  }
  function report(status, detail, tone) {
    const key = `${status}|${detail}|${tone}`;
    if (key === lastReport) return;
    lastReport = key;
    H?.set({ status, detail, tone });
    send({
      type: 'WG_STATE',
      state: { status, detail, question: questionNo, total: totalNo, tone }
    });
  }
  function log(level, text) {
    send({ type: 'WG_LOG', level, text });
  }
  function schedule(ms) {
    clearTimeout(timer);
    if (!running) return;
    timer = setTimeout(tick, ms);
  }
  function halt(reason, tone, statusText) {
    running = false;
    runToken += 1;
    clearTimeout(timer);
    A.clearHighlight();
    report(statusText || '已停止', reason || '', tone || 'idle');
    send({ type: 'WG_STOPPED', reason: statusText === '已完成' ? 'done' : 'stop' });
    log(tone === 'ok' ? 'ok' : 'warn', `${statusText || '已停止'}：${reason || ''}`);
  }

  const pause = (reason) => halt(reason, 'warn', '已暂停');
  function finish() {
    halt(`共 ${totalNo} 题`, 'ok', '已完成');
  }
  function resetFor(parsed, now) {
    current = {
      sig: sigOf(parsed),
      clickedAt: 0,
      retried: false,
      nextClicked: false,
      counter: parsed.counter,
      startedAt: now
    };
    lastDrySig = null;
  }
  function start(next) {
    settings = next || {};
    S.configure(settings);
    clearTimeout(timer);
    runToken += 1;
    running = true;
    busy = false;
    lastAnswer = null;
    lastDrySig = null;
    questionNo = 0;
    totalNo = 0;
    lastSeenAt = 0;
    lastReport = '';
    current = {
      sig: null,
      clickedAt: 0,
      retried: false,
      nextClicked: false,
      counter: null,
      startedAt: Date.now()
    };

    H.setEnabled?.(settings.pageHud === true);
    H.ensure();
    H.onStop(() => {
      if (running) halt('用户点击 HUD 停止', 'idle', '已停止');
    });
    report('运行中', settings.dryRun ? '演练模式：只高亮不点击' : '等待题目', 'work');
    log('info', settings.dryRun ? '已启动（演练模式）' : '已启动');
    tick();
  }
  async function tick() {
    if (!running || busy) return;
    busy = true;
    const token = runToken;
    try {
      await step(token);
    } catch (e) {
      log('error', '运行异常：' + (e?.message || e));
      if (token === runToken) schedule(1500);
    } finally {
      busy = false;
    }
  }
  function answerLabel(ans, parsed, limit = 90) {
    let text = '';
    if (Array.isArray(ans.indices)) {
      text = ans.indices
        .filter((i) => parsed.options[i])
        .map((i) => `${String.fromCharCode(65 + i)}. ${parsed.options[i].text}`)
        .join('；');
    } else if (Array.isArray(ans.blanks)) {
      text = ans.blanks.join(' / ');
    } else if (ans.text) {
      text = ans.text;
    } else if (Number.isInteger(ans.index) && parsed.options[ans.index]) {
      text = parsed.options[ans.index].text;
    }
    return String(text || '').slice(0, limit);
  }
  async function waitAndSubmit(token) {
    for (let i = 0; i < 12; i += 1) {
      if (!running || token !== runToken) return false;
      const btn = A.findSubmitButton?.();
      if (btn && !A.isLocked(btn)) {
        A.clickEl(btn);
        return true;
      }
      await sleep(120);
    }
    return A.submitInput();
  }
  async function step(token) {
    if (token !== runToken) return;

    // 结果页出现“下一个问题/Next”时优先进入下一题（简答题/论述题常见）
    if (
      current.clickedAt &&
      Date.now() - current.clickedAt > 1000 &&
      !current.nextClicked &&
      !(totalNo && questionNo >= totalNo)
    ) {
      const nextBtn = A.findNextButton?.();
      if (nextBtn && !A.isLocked(nextBtn)) {
        current.nextClicked = true;
        A.clickEl(nextBtn);
        report(`第 ${questionNo || '?'} 题`, '进入下一题…', 'work');
        schedule(700);
        return;
      }
    }

    const parsed = A.parse();
    const hasTextTarget = Boolean(parsed.input && (parsed.inputs.length || parsed.input));
    if (!parsed.question || (parsed.options.length < 2 && !hasTextTarget)) {
      if (totalNo && questionNo >= totalNo && current.clickedAt && Date.now() - current.clickedAt > 3000) {
        finish();
        return;
      }
      if (lastSeenAt && Date.now() - lastSeenAt > 25000) {
        pause('25 秒未识别到题目');
        return;
      }
      report('等待题目', '等待题目出现…', 'work');
      schedule(800);
      return;
    }
    lastSeenAt = Date.now();
    if (parsed.counter) {
      questionNo = parsed.counter.current;
      totalNo = parsed.counter.total;
    }

    const sig = sigOf(parsed);
    const now = Date.now();

    if (current.clickedAt) {
      const waited = now - current.clickedAt;
      const moved =
        parsed.counter &&
        current.counter &&
        (parsed.counter.current !== current.counter.current ||
          parsed.counter.total !== current.counter.total);

      if (sig !== current.sig && (moved || waited > 2500)) {
        resetFor(parsed, now);
      } else {
        if (waited > 18000 && settings.autoSubmit !== false) {
          pause('页面 18 秒未推进');
          return;
        }
        if (waited > 8000 && !current.retried) {
          current.retried = true;
          log('warn', '未检测到推进，重试提交');
          if (lastAnswer && Array.isArray(lastAnswer.indices)) {
            for (const i of lastAnswer.indices) {
              const opt = parsed.options[i];
              if (opt && !A.isLocked(opt.el) && !A.isSelected(opt.el)) A.clickEl(opt.el);
            }
            await sleep(150);
            await waitAndSubmit(token);
          } else if (lastAnswer && Number.isInteger(lastAnswer.index)) {
            const opt = parsed.options[lastAnswer.index];
            if (opt && !A.isLocked(opt.el)) A.clickEl(opt.el);
          } else if (lastAnswer && (lastAnswer.text || lastAnswer.blanks)) {
            await waitAndSubmit(token);
          }
        }
        if (parsed.counter && parsed.counter.current === parsed.counter.total && waited > 4000) {
          finish();
          return;
        }
        schedule(500);
        return;
      }
    } else if (sig !== current.sig) {
      current = {
        sig,
        clickedAt: 0,
        retried: false,
        nextClicked: false,
        counter: parsed.counter,
        startedAt: current.startedAt || now
      };
      lastDrySig = null;
      report(
        parsed.counter ? `第 ${parsed.counter.current}/${parsed.counter.total} 题` : '识别到题目',
        parsed.type === 'multiple'
          ? '多选题 · 判题中…'
          : parsed.type === 'blank'
            ? '填空题 · 判题中…'
            : parsed.type === 'short'
              ? '简答题 · 判题中…'
              : '判题中…',
        'work'
      );
    }

    if (parsed.options.length && parsed.options.every((o) => A.isLocked(o.el))) {
      schedule(700);
      return;
    }

    if (settings.dryRun) {
      if (lastDrySig === sig) {
        schedule(900);
        return;
      }
      lastDrySig = sig;
      const ans = await S.decide(parsed);
      if (!running || token !== runToken) return;
      lastAnswer = ans;
      if (ans.error) {
        log('error', ans.error);
        pause('判题失败');
        return;
      }
      if (Number.isInteger(ans.index) && parsed.options[ans.index]) {
        A.highlight(ans.index, parsed.options);
      }
      const shown = answerLabel(ans, parsed);
      report(`第 ${questionNo || '?'} 题`, `演练建议：${shown}`.slice(0, 90), 'work');
      log('info', `演练建议：${shown}（${ans.source}）`);
      schedule(1500);
      return;
    }

    // 当前页已有答案但未点提交（例如多选题提交按钮曾禁用）→ 补提交一次
    const started = Date.now();
    const ans = await S.decide(parsed);
    if (!running || token !== runToken) return;
    lastAnswer = ans;

    if (ans.error) {
      log('error', ans.error);
      pause('判题失败');
      return;
    }

    if (
      settings.pauseOnLowConfidence &&
      (ans.confidence ?? 0) < (settings.confidenceThreshold ?? 0.6)
    ) {
      if (Number.isInteger(ans.index)) A.highlight(ans.index, parsed.options);
      pause(`低置信度 ${Math.round((ans.confidence || 0) * 100)}%`);
      return;
    }

    const delay = rand(settings.minDelay ?? 1500, settings.maxDelay ?? 3000);
    await sleep(Math.max(0, delay - (Date.now() - started)));
    if (!running || token !== runToken) return;

    const check = A.parse();
    if (sigOf(check) !== sig) {
      resetFor(check, Date.now());
      report('题号已变化', '重新判题', 'work');
      schedule(120);
      return;
    }

    const type = check.type || parsed.type || 'single';
    const qLabel = `第 ${questionNo || '?'} 题`;

    if (type === 'multiple') {
      const raw = Array.isArray(ans.indices)
        ? ans.indices
        : Number.isInteger(ans.index)
          ? [ans.index]
          : [];
      const valid = [...new Set(raw)].filter((i) => Number.isInteger(i) && check.options[i]);
      if (!valid.length) {
        pause('没有可执行的多选答案');
        return;
      }
      for (const i of valid) {
        const opt = check.options[i];
        if (A.isSelected(opt.el)) continue;
        A.clickEl(opt.el);
        await sleep(110);
        if (!A.isSelected(opt.el)) {
          try {
            opt.el.click();
          } catch {}
          await sleep(90);
        }
      }
      await sleep(150);
      const autoSubmit = settings.autoSubmit !== false;
      if (autoSubmit) await waitAndSubmit(token);
      const letters = valid.map((i) => String.fromCharCode(65 + i)).join('');
      log(
        'info',
        `${qLabel} → 多选 ${letters}：${valid.map((i) => check.options[i].text).join('；')}（${ans.source} ${Math.round(
          (ans.confidence ?? 0) * 100
        )}%${autoSubmit ? '' : ' · 未提交'}）`
      );
    } else if (
      check.inputs?.length &&
      (type === 'blank' || type === 'short' || Array.isArray(ans.blanks) || (ans.text && !Number.isInteger(ans.index)))
    ) {
      const blanks =
        Array.isArray(ans.blanks) && ans.blanks.length ? ans.blanks.map((x) => String(x ?? '')) : [String(ans.text || '')];
      const targets = check.inputs.length ? check.inputs : check.input ? [check.input] : [];
      if (!targets.length) {
        pause('没有可填写的输入框');
        return;
      }
      const count = Math.min(targets.length, blanks.length);
      for (let i = 0; i < count; i += 1) {
        A.fillInput(targets[i], blanks[i]);
        await sleep(90);
      }
      await sleep(220);
      const autoSubmit = settings.autoSubmit !== false;
      if (autoSubmit) await waitAndSubmit(token);
      if (type === 'blank') {
        log(
          'info',
          `${qLabel} → 填空 ${blanks.slice(0, count).join(' / ')}（${ans.source}${autoSubmit ? '' : ' · 未提交'}）`
        );
      } else {
        log(
          'info',
          `${qLabel} → 简答 ${(blanks[0] || '').slice(0, 100)}（${ans.source}${autoSubmit ? '' : ' · 未提交'}）`
        );
      }
    } else if (Number.isInteger(ans.index) && check.options[ans.index]) {
      A.clickEl(check.options[ans.index].el);
      await sleep(120);
      if (settings.autoSubmit !== false) {
        const btn = A.findSubmitButton?.();
        if (btn && !A.isLocked(btn)) A.clickEl(btn);
      }
      log(
        'info',
        `${qLabel} → ${check.options[ans.index].text}（${ans.source} ${Math.round(
          (ans.confidence ?? 0) * 100
        )}%${settings.autoSubmit === false ? ' · 未提交' : ''}）`
      );
    } else {
      pause('没有可执行的答案');
      return;
    }

    current.clickedAt = Date.now();
    current.counter = parsed.counter;
    current.nextClicked = false;
    report(
      `第 ${questionNo || '?'} 题`,
      settings.autoSubmit === false ? `已作答 · 等待手动提交` : `已作答 · ${ans.source}`,
      'ok'
    );
    schedule(700);
  }

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && e.shiftKey && e.code === 'KeyS') {
        e.preventDefault();
        if (running) halt('快捷键 Alt+Shift+S', 'idle', '已停止');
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
      if (running) halt('面板停止', 'idle', '已停止');
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === 'WG_PROBE') {
      sendResponse({ snapshot: A.snapshot() });
      return false;
    }
    return false;
  });

  NS.main = { start, stop: () => halt('调试停止', 'idle', '已停止') };
})();
