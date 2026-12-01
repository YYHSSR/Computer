'use strict';

(() => {
  const ALWAYS_SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'SVG', 'PATH', 'MATH', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED',
    'VIDEO', 'AUDIO', 'KBD', 'SAMP', 'VAR', 'HEAD', 'TITLE', 'META', 'LINK',
  ]);
  const CODE_TAGS = new Set(['CODE', 'PRE']);
  const CODE_CLASS_RE = /\b(blob-code|react-code-text|highlight|CodeMirror|monaco-editor|ace_editor|prism-code)\b/;

  const originalMap = new WeakMap();
  const translatedNodes = new Set();
  const bilingualSpans = new Set();
  const pendingNodes = new Set();

  let active = false;
  let currentMode = 'replace'; // 'replace' | 'bilingual'
  let skipCode = true;
  let translatedCount = 0;
  let lastError = '';
  let observer = null;
  let mutationTimer = null;
  let runGeneration = 0;
  let tooltipEl = null;
  let manuallyRestored = false;

  function isSkippableElement(el) {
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

  function hasSkippedAncestor(node) {
    let cur = node.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (isSkippableElement(cur)) return true;
      cur = cur.parentElement;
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

  function collectTextNodes(root) {
    const nodes = [];
    if (!root) return nodes;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !shouldTranslateText(node.nodeValue)) return NodeFilter.FILTER_REJECT;
        if (translatedNodes.has(node) || pendingNodes.has(node)) return NodeFilter.FILTER_REJECT;
        if (hasSkippedAncestor(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      nodes.push(n);
    }
    return nodes;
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
        resolve(resp.translations);
      });
    });
  }

  function applyTranslation(node, originalRaw, zh) {
    if (!node.isConnected) return;
    const trimmed = originalRaw.trim();
    if (!zh || zh.trim() === trimmed) return;

    originalMap.set(node, originalRaw);
    translatedNodes.add(node);

    const lead = originalRaw.match(/^\s*/)[0];
    const trail = originalRaw.match(/\s*$/)[0];

    if (currentMode === 'bilingual') {
      const span = document.createElement('span');
      span.className = 'ez-tr-inline';
      span.setAttribute('translate', 'no');
      span.textContent = ' ' + zh.trim();
      if (node.parentNode) {
        node.parentNode.insertBefore(span, node.nextSibling);
        bilingualSpans.add(span);
      }
    } else {
      node.nodeValue = lead + zh.trim() + trail;
    }
    translatedCount++;
  }

  async function processNodes(nodes, generation) {
    if (!nodes.length) return;
    for (const n of nodes) pendingNodes.add(n);
    const chunks = chunkNodes(nodes);

    const concurrency = 2;
    let index = 0;

    async function worker() {
      while (index < chunks.length) {
        if (!active || generation !== runGeneration) return;
        const batch = chunks[index++];
        const originals = batch.map(n => n.nodeValue);
        const trimmed = originals.map(s => s.trim());
        try {
          const translations = await sendTranslateBatch(trimmed);
          if (!active || generation !== runGeneration) return;
          for (let i = 0; i < batch.length; i++) {
            pendingNodes.delete(batch[i]);
            applyTranslation(batch[i], originals[i], translations[i]);
          }
          lastError = '';
        } catch (err) {
          for (const n of batch) pendingNodes.delete(n);
          lastError = err.message;
          return;
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  }

  function startObserver(generation) {
    stopObserver();
    const queuedRoots = new Set();
    observer = new MutationObserver((mutations) => {
      if (!active || generation !== runGeneration) return;
      for (const m of mutations) {
        for (const added of m.addedNodes) {
          if (added.nodeType === Node.ELEMENT_NODE && !isSkippableElement(added)) {
            queuedRoots.add(added);
          } else if (added.nodeType === Node.TEXT_NODE && added.parentElement && !isSkippableElement(added.parentElement)) {
            queuedRoots.add(added.parentElement);
          }
        }
      }
      if (queuedRoots.size === 0) return;
      clearTimeout(mutationTimer);
      mutationTimer = setTimeout(() => {
        if (!active || generation !== runGeneration) return;
        const roots = Array.from(queuedRoots);
        queuedRoots.clear();
        const found = [];
        for (const r of roots) {
          if (r.isConnected) found.push(...collectTextNodes(r));
        }
        if (found.length) processNodes(found, generation);
      }, 350);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    clearTimeout(mutationTimer);
  }

  function restorePage(markManual = true) {
    if (markManual) manuallyRestored = true;
    runGeneration++;
    active = false;
    stopObserver();
    pendingNodes.clear();

    for (const span of bilingualSpans) {
      if (span.isConnected) span.remove();
    }
    bilingualSpans.clear();

    for (const node of translatedNodes) {
      const orig = originalMap.get(node);
      if (orig !== undefined && node.isConnected) {
        node.nodeValue = orig;
      }
    }
    translatedNodes.clear();
    translatedCount = 0;
    lastError = '';
    chrome.runtime.sendMessage({ type: 'SET_BADGE', active: false }).catch(() => {});
  }

  async function translatePage(mode = 'replace', shouldSkipCode = true) {
    manuallyRestored = false;
    if (active) restorePage(false);
    currentMode = mode;
    skipCode = shouldSkipCode;
    active = true;
    lastError = '';
    const gen = ++runGeneration;

    chrome.runtime.sendMessage({ type: 'SET_BADGE', active: true }).catch(() => {});
    const nodes = collectTextNodes(document.body);
    await processNodes(nodes, gen);
    if (active && gen === runGeneration) {
      startObserver(gen);
    }
    return getState();
  }

  async function maybeAutoTranslate(retryIfEmpty = true) {
    if (active || manuallyRestored) return;
    if (!/^https?:$/i.test(location.protocol)) return;

    const cfg = await chrome.storage.local.get({
      autoTranslate: true,
      defaultMode: 'replace',
      skipCode: true,
    });
    if (!cfg.autoTranslate) return;

    if (isLikelyEnglishPage()) {
      await translatePage(cfg.defaultMode || 'replace', cfg.skipCode !== false);
    } else if (retryIfEmpty) {
      // Retry once for SPA pages that finish rendering slightly after document_idle
      setTimeout(() => {
        maybeAutoTranslate(false).catch(() => {});
      }, 900);
    }
  }

  function getState() {
    return {
      active,
      mode: currentMode,
      skipCode,
      translatedCount,
      lastError,
      hostname: location.hostname,
    };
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
    if (msg?.type === 'TRANSLATE_PAGE') {
      translatePage(msg.mode || 'replace', msg.skipCode !== false)
        .then(state => sendResponse({ ok: true, state }))
        .catch(err => sendResponse({ ok: false, error: err.message, state: getState() }));
      return true;
    }
    if (msg?.type === 'RESTORE_PAGE') {
      restorePage(true);
      sendResponse({ ok: true, state: getState() });
      return false;
    }
    if (msg?.type === 'TOGGLE_TRANSLATE') {
      if (active) {
        restorePage(true);
        sendResponse({ ok: true, state: getState() });
        return false;
      }
      translatePage(msg.mode || 'replace', msg.skipCode !== false)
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

  // Trigger automatic translation on English pages
  maybeAutoTranslate(true).catch(() => {});
})();
