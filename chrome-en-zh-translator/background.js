'use strict';

const CACHE_LIMIT = 4000;
const cache = new Map();

function cacheGet(key) {
  if (!cache.has(key)) return undefined;
  const val = cache.get(key);
  cache.delete(key);
  cache.set(key, val);
  return val;
}

function cacheSet(key, val) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function parseBatchResponse(data, expectedLen) {
  if (!Array.isArray(data)) return null;
  if (expectedLen === 1) {
    if (typeof data[0] === 'string') return [data[0]];
    if (Array.isArray(data[0]) && typeof data[0][0] === 'string') return [data[0][0]];
  }
  if (data.length !== expectedLen) return null;
  const out = [];
  for (const item of data) {
    if (typeof item === 'string') {
      out.push(item);
    } else if (Array.isArray(item) && typeof item[0] === 'string') {
      out.push(item[0]);
    } else {
      return null;
    }
  }
  return out;
}

async function fetchBatchPost(endpoint, texts) {
  const params = new URLSearchParams();
  for (const t of texts) params.append('q', t);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    },
    body: params.toString(),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const parsed = parseBatchResponse(data, texts.length);
  if (!parsed) throw new Error('Unexpected batch response format');
  return parsed;
}

async function fetchSingleFallback(text) {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=' + encodeURIComponent(text);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Unexpected single response format');
  }
  return data[0].map(seg => (Array.isArray(seg) ? seg[0] : '')).join('');
}

async function translateTexts(rawTexts) {
  if (!Array.isArray(rawTexts) || rawTexts.length === 0) return [];

  const results = new Array(rawTexts.length);
  const missingIndices = [];
  const missingTexts = [];

  for (let i = 0; i < rawTexts.length; i++) {
    const text = String(rawTexts[i] ?? '');
    const hit = cacheGet(text);
    if (hit !== undefined) {
      results[i] = hit;
    } else {
      missingIndices.push(i);
      missingTexts.push(text);
    }
  }

  if (missingTexts.length === 0) return results;

  let translated = null;
  let lastError = null;

  const endpoints = [
    'https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=zh-CN',
    'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=zh-CN',
  ];

  for (const ep of endpoints) {
    try {
      translated = await fetchBatchPost(ep, missingTexts);
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!translated) {
    try {
      translated = [];
      for (const t of missingTexts) {
        translated.push(await fetchSingleFallback(t));
      }
    } catch (err) {
      throw new Error(`翻译接口请求失败: ${(lastError || err).message}`);
    }
  }

  for (let i = 0; i < missingIndices.length; i++) {
    const orig = missingTexts[i];
    const zh = translated[i] ?? orig;
    cacheSet(orig, zh);
    results[missingIndices[i]] = zh;
  }

  return results;
}

function updateBadge(tabId, active) {
  if (typeof tabId !== 'number') return;
  chrome.action.setBadgeText({ tabId, text: active ? '译' : '' }).catch(() => {});
  if (active) {
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#1a73e8' }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'translate-selection',
      title: '翻译选中文本为中文',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'toggle-page-translate',
      title: '翻译 / 还原当前网页 (EN→ZH)',
      contexts: ['page'],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'translate-selection' && info.selectionText) {
    const text = info.selectionText.trim();
    if (!text) return;
    try {
      const [translated] = await translateTexts([text]);
      await chrome.tabs.sendMessage(tab.id, {
        type: 'SHOW_SELECTION_POPUP',
        original: text,
        translated,
      });
    } catch (err) {
      await chrome.tabs.sendMessage(tab.id, {
        type: 'SHOW_SELECTION_POPUP',
        original: text,
        error: err.message,
      }).catch(() => {});
    }
  } else if (info.menuItemId === 'toggle-page-translate') {
    const { defaultMode = 'replace', skipCode = true } = await chrome.storage.local.get(['defaultMode', 'skipCode']);
    chrome.tabs.sendMessage(tab.id, {
      type: 'TOGGLE_TRANSLATE',
      mode: defaultMode,
      skipCode,
      retryOnFailure: true,
    }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-translate') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  const { defaultMode = 'replace', skipCode = true } = await chrome.storage.local.get(['defaultMode', 'skipCode']);
  chrome.tabs.sendMessage(tab.id, {
    type: 'TOGGLE_TRANSLATE',
    mode: defaultMode,
    skipCode,
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'TRANSLATE_BATCH') {
    translateTexts(msg.texts)
      .then(translations => sendResponse({ ok: true, translations }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg?.type === 'SET_BADGE') {
    updateBadge(sender?.tab?.id, Boolean(msg.active));
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
