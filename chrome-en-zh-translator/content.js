'use strict';

(() => {
  const ALWAYS_SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'SVG', 'PATH', 'MATH', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED',
    'VIDEO', 'AUDIO', 'KBD', 'SAMP', 'VAR', 'HEAD', 'TITLE', 'META', 'LINK',
  ]);
  const CODE_TAGS = new Set(['CODE', 'PRE']);
  const CODE_CLASS_RE = /\b(blob-code|react-code-text|highlight|CodeMirror|monaco-editor|ace_editor|prism-code)\b/;

  const hostname = /^https?:$/i.test(location.protocol) ? location.hostname : '';
  const siteSetting = hostname ? `autoTranslateDisabled:${hostname}` : '';
  let run = null;
  let badgeActive = false;
  let autoCheck = 0;
  let autoRetryTimer;
  let tooltipEl = null;
  let manuallyRestored = false;

  function isSkippableElement(el, skipCode) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (ALWAYS_SKIP_TAGS.has(el.tagName)) return true;
    if (el.isContentEditable) return true;
    if (el.getAttribute('translate') === 'no' || el.classList?.contains('notranslate')) return true;
    if (el.classList?.contains('ez-tr-inline') || el.id === 'ez-tr-tooltip') return true;
    if (skipCode) {
      if (CODE_TAGS.has(el.tagName)) return true;
      if (typeof el.className === 'string' && CODE_CLASS_RE.test(el.className)) return true;
    }
    return false;
  }

  function shouldTranslateText(raw) {
    const trimmed = raw.trim();
    if (trimmed.length < 2) return false;
    if (/^(https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+|[0-9a-f]{7,40})$/i.test(trimmed)) return false;
    const latin = (trimmed.match(/[A-Za-z]/g) || []).length;
    if (latin < 2) return false;
    const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cjk > 0 && cjk >= latin) return false;
    return true;
  }

  function isLikelyEnglishPage() {
    if (!document.body) return false;
    const sample = (document.body.innerText || '').slice(0, 4000);
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    if (latin < 30) return false;

    const htmlLang = (document.documentElement.lang || '').toLowerCase();
    if (htmlLang.startsWith('zh') && cjk >= latin * 0.35) return false;
    if (cjk > 0 && latin <= cjk * 1.4) return false;
    return true;
  }

  function isTranslatableLocation(node, state) {
    if (!document.body?.contains(node)) return false;
    for (let el = node.parentElement; el; el = el.parentElement) {
      if (isSkippableElement(el, state.skipCode)) return false;
    }
    return true;
  }

  function canTranslateNode(node, state) {
    return shouldTranslateText(node.nodeValue) && isTranslatableLocation(node, state);
  }

  function queueNode(node, state) {
    if (state.pending.has(node) || state.translated.has(node) || state.failed.has(node)) return;
    if (state.unchanged.get(node) === node.nodeValue || !canTranslateNode(node, state)) return;
    state.queue.add(node);
    state.pending.add(node);
  }

  function queueRoot(root, state) {
    if (!document.body?.contains(root)) return;
    if (root.nodeType === Node.TEXT_NODE) {
      queueNode(root, state);
      return;
    }
    if (isSkippableElement(root, state.skipCode)) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      queueNode(node, state);
    }
  }

  function chunkNodes(nodes, maxItems = 25, maxChars = 2400) {
    const chunks = [];
    let cur = [];
    let chars = 0;
    for (const node of nodes) {
      const len = node.nodeValue.trim().length;
      if (cur.length > 0 && (cur.length >= maxItems || chars + len > maxChars)) {
        chunks.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(node);
      chars += len;
    }
    if (cur.length > 0) chunks.push(cur);
    return chunks;
  }

  function sendTranslateBatch(texts) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'TRANSLATE_BATCH', texts }, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!resp?.ok) {
          reject(new Error(resp?.error || '翻译失败'));
          return;
        }
        if (!Array.isArray(resp.translations) || resp.translations.length !== texts.length) {
          reject(new Error('翻译结果数量不匹配'));
          return;
        }
        resolve(resp.translations);
      });
    });
  }

  function applyTranslation(node, original, zh, state) {
    const translated = zh?.trim();
    if (!translated || translated === original.trim()) {
      state.unchanged.set(node, original);
      return;
    }

    if (state.mode === 'bilingual') {
      const span = document.createElement('span');
      span.className = 'ez-tr-inline';
      span.setAttribute('translate', 'no');
      span.textContent = ' ' + translated;
      node.after(span);
      state.translated.set(node, { original, rendered: original, span });
    } else {
      const lead = original.match(/^\s*/)[0];
      const trail = original.match(/\s*$/)[0];
      const rendered = lead + translated + trail;
      node.nodeValue = rendered;
      state.translated.set(node, { original, rendered });
    }
  }

  function removeTranslation(node, { original, rendered, span }) {
    if (span) {
      span.remove();
    } else if (node.nodeValue === rendered) {
      node.nodeValue = original;
    }
  }

  async function processBatch(nodes, state) {
    const batch = [];
    for (const node of nodes) {
      if (canTranslateNode(node, state)) {
        batch.push({ node, original: node.nodeValue });
      } else {
        state.pending.delete(node);
      }
    }
    if (!batch.length) return;

    let translations;
    let error;
    try {
      translations = await sendTranslateBatch(batch.map(({ original }) => original.trim()));
    } catch (err) {
      error = err.message;
    }
    if (run !== state) return;

    for (const [index, { node, original }] of batch.entries()) {
      state.pending.delete(node);
      if (node.nodeValue !== original) {
        queueNode(node, state);
      } else if (canTranslateNode(node, state)) {
        if (error) {
          state.failed.set(node, { original, error });
        } else {
          applyTranslation(node, original, translations[index], state);
        }
      }
    }
  }

  async function drainQueue(state) {
    while (run === state && state.queue.size) {
      const chunks = chunkNodes(state.queue);
      state.queue.clear();
      let index = 0;
      async function worker() {
        while (run === state && index < chunks.length) {
          await processBatch(chunks[index++], state);
        }
      }
      await Promise.all([worker(), worker()]);
    }
  }

  function processQueue(state) {
    if (!state.processing && state.queue.size) {
      state.processing = drainQueue(state).finally(() => {
        state.processing = null;
        if (run === state) publishState();
      });
      publishState();
    }
    return state.processing;
  }

  function startObserver(state) {
    const queuedRoots = new Set();
    let checkRemoved = false;
    state.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'characterData') {
          if (state.translated.get(m.target)?.rendered !== m.target.nodeValue) queuedRoots.add(m.target);
          continue;
        }
        checkRemoved ||= m.removedNodes.length > 0;
        for (const added of m.addedNodes) {
          if (added.nodeType === Node.TEXT_NODE ||
              (added.nodeType === Node.ELEMENT_NODE && !isSkippableElement(added, state.skipCode))) {
            queuedRoots.add(added);
          }
        }
      }
      if (state.mutationTimer !== undefined || (!queuedRoots.size && !checkRemoved)) return;
      state.mutationTimer = setTimeout(() => {
        state.mutationTimer = undefined;
        let changed = false;
        const translatedNodes = checkRemoved ? state.translated.keys() : queuedRoots;
        for (const node of translatedNodes) {
          const translation = state.translated.get(node);
          if (!translation) continue;
          const { rendered, span } = translation;
          if (node.nodeValue !== rendered || !isTranslatableLocation(node, state) ||
              (span && span.parentNode !== node.parentNode)) {
            state.translated.delete(node);
            removeTranslation(node, translation);
            queuedRoots.add(node);
            changed = true;
          }
        }
        const failedNodes = checkRemoved ? state.failed.keys() : queuedRoots;
        for (const node of failedNodes) {
          const failure = state.failed.get(node);
          if (failure && (node.nodeValue !== failure.original || !isTranslatableLocation(node, state))) {
            state.failed.delete(node);
            queuedRoots.add(node);
            changed = true;
          }
        }
        for (const root of queuedRoots) queueRoot(root, state);
        queuedRoots.clear();
        checkRemoved = false;
        const wasProcessing = Boolean(state.processing);
        if ((!processQueue(state) || wasProcessing) && changed) publishState();
      }, 350);
    });
    state.observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true });
  }

  function restorePage(markManual = true) {
    if (markManual) manuallyRestored = true;
    const state = run;
    run = null;
    if (state) {
      state.observer.disconnect();
      clearTimeout(state.mutationTimer);
      for (const [node, translation] of state.translated) {
        removeTranslation(node, translation);
      }
    }
    publishState();
  }

  async function translatePage(mode = 'replace', skipCode = true, automatic = false) {
    manuallyRestored = false;
    if (run) restorePage(false);
    const state = {
      mode, skipCode, automatic,
      queue: new Set(),
      pending: new Set(),
      translated: new Map(),
      failed: new Map(),
      unchanged: new WeakMap(),
      processing: null,
      observer: null,
      mutationTimer: undefined,
    };
    run = state;
    startObserver(state);
    if (document.body) queueRoot(document.body, state);
    const processing = processQueue(state);
    if (processing) {
      await processing;
    } else {
      publishState();
    }
    return getState();
  }

  async function retryFailed() {
    const state = run;
    if (!state?.failed.size) return getState();
    const failedNodes = Array.from(state.failed.keys());
    state.failed.clear();
    for (const node of failedNodes) queueNode(node, state);
    const processing = processQueue(state);
    if (processing) {
      await processing;
    } else {
      publishState();
    }
    return getState();
  }

  async function maybeAutoTranslate(retryIfEmpty = true) {
    if (!siteSetting) return;
    clearTimeout(autoRetryTimer);
    const check = ++autoCheck;

    const cfg = await chrome.storage.local.get({
      autoTranslate: true,
      defaultMode: 'replace',
      skipCode: true,
      [siteSetting]: false,
    });
    if (check !== autoCheck) return;
    if (!cfg.autoTranslate || cfg[siteSetting]) {
      if (run?.automatic) restorePage(false);
      return;
    }
    if (run || manuallyRestored) return;

    if (isLikelyEnglishPage()) {
      await translatePage(cfg.defaultMode || 'replace', cfg.skipCode !== false, true);
    } else if (retryIfEmpty) {
      // Retry once for SPA pages that finish rendering slightly after document_idle
      autoRetryTimer = setTimeout(() => {
        maybeAutoTranslate(false).catch(() => {});
      }, 900);
    }
  }

  function getState() {
    return {
      active: Boolean(run),
      mode: run?.mode || 'replace',
      translating: Boolean(run?.processing),
      translatedCount: run?.translated.size || 0,
      failedCount: run?.failed.size || 0,
      lastError: run?.failed.values().next().value?.error || '',
      hostname,
      siteSetting,
    };
  }

  function publishState() {
    const state = getState();
    const active = state.translatedCount > 0;
    if (active !== badgeActive) {
      badgeActive = active;
      chrome.runtime.sendMessage({ type: 'SET_BADGE', active }).catch(() => {});
    }
    chrome.runtime.sendMessage({ type: 'PAGE_STATE', state }).catch(() => {});
  }

  function removeTooltip() {
    if (tooltipEl && tooltipEl.isConnected) tooltipEl.remove();
    tooltipEl = null;
  }

  function showSelectionTooltip(original, translated, error) {
    removeTooltip();
    const box = document.createElement('div');
    box.id = 'ez-tr-tooltip';
    box.setAttribute('translate', 'no');

    const header = document.createElement('div');
    header.className = 'ez-tr-tip-header';
    const title = document.createElement('span');
    title.textContent = 'EN → 中文';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'ez-tr-tip-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', removeTooltip);
    header.append(title, closeBtn);

    const body = document.createElement('div');
    body.className = 'ez-tr-tip-body';
    if (error) {
      body.classList.add('ez-tr-tip-err');
      body.textContent = error;
    } else {
      body.textContent = translated;
    }

    box.append(header, body);

    if (!error && translated) {
      const footer = document.createElement('div');
      footer.className = 'ez-tr-tip-footer';
      const copyBtn = document.createElement('button');
      copyBtn.className = 'ez-tr-tip-copy';
      copyBtn.textContent = '复制译文';
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(translated).then(() => {
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制译文'; }, 1200);
        }).catch(() => {});
      });
      footer.appendChild(copyBtn);
      box.appendChild(footer);
    }

    document.body.appendChild(box);
    tooltipEl = box;

    let top = 24;
    let left = 24;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.width || rect.height) {
        top = Math.min(window.innerHeight - box.offsetHeight - 16, Math.max(12, rect.bottom + 8));
        left = Math.min(window.innerWidth - box.offsetWidth - 16, Math.max(12, rect.left));
      }
    }
    box.style.top = `${top}px`;
    box.style.left = `${left}px`;
  }

  document.addEventListener('mousedown', (e) => {
    if (tooltipEl && !tooltipEl.contains(e.target)) {
      removeTooltip();
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'GET_STATE') {
      sendResponse(getState());
      return false;
    }
    const toggle = msg?.type === 'TOGGLE_TRANSLATE';
    const retry = msg?.type === 'RETRY_TRANSLATION' ||
      (toggle && msg.retryOnFailure && run?.failed.size && !run.translated.size && !run.processing);
    if (msg?.type === 'RESTORE_PAGE' || (toggle && run && !retry)) {
      restorePage(true);
      sendResponse({ ok: true, state: getState() });
      return false;
    }
    if (msg?.type === 'TRANSLATE_PAGE' || toggle || retry) {
      const task = retry ? retryFailed() : translatePage(msg.mode || 'replace', msg.skipCode !== false);
      task
        .then(state => sendResponse({ ok: true, state }))
        .catch(err => sendResponse({ ok: false, error: err.message, state: getState() }));
      return true;
    }
    if (msg?.type === 'SHOW_SELECTION_POPUP') {
      showSelectionTooltip(msg.original, msg.translated, msg.error);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || (!('autoTranslate' in changes) && !(siteSetting in changes))) return;
    if (run?.automatic && (changes.autoTranslate?.newValue === false || changes[siteSetting]?.newValue)) {
      restorePage(false);
    }
    maybeAutoTranslate(true).catch(() => {});
  });
  maybeAutoTranslate(true).catch(() => {});
})();
