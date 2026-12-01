'use strict';

const btnReplace = document.getElementById('btn-replace');
const btnBilingual = document.getElementById('btn-bilingual');
const chkAuto = document.getElementById('chk-auto');
const chkSkipCode = document.getElementById('chk-skip-code');
const statusEl = document.getElementById('status');

let currentTabId = null;
let defaultMode = 'replace';
let pageState = { active: false, mode: 'replace', translatedCount: 0, lastError: '' };

const statusBar = statusEl.closest('.status-bar') || statusEl;

// kind: 'idle' | 'busy' | 'ok' | 'error'（为兼容旧调用，第二个参数传 true 视为 'error'）
function setStatus(text, kind = 'idle') {
  if (kind === true) kind = 'error';
  if (kind === false) kind = 'idle';
  statusEl.textContent = text;
  statusBar.classList.remove('idle', 'busy', 'ok', 'error');
  statusBar.classList.add(kind);
}

function setLabel(btn, text) {
  const label = btn.querySelector('.btn-label');
  (label || btn).textContent = text;
}

function setBusy(busy) {
  btnReplace.disabled = busy;
  btnBilingual.disabled = busy;
}

function renderButtons() {
  const isReplaceActive = pageState.active && pageState.mode === 'replace';
  const isBilingualActive = pageState.active && pageState.mode === 'bilingual';

  setLabel(btnReplace, isReplaceActive ? '恢复原文' : '翻译当前网页');
  btnReplace.classList.toggle('danger', isReplaceActive);
  btnReplace.classList.toggle('primary', !isReplaceActive && defaultMode === 'replace');

  setLabel(btnBilingual, isBilingualActive ? '恢复原文' : '双语对照翻译');
  btnBilingual.classList.toggle('danger', isBilingualActive);
  btnBilingual.classList.toggle('primary', !isBilingualActive && defaultMode === 'bilingual');
}

function renderState(state) {
  if (state) pageState = state;
  renderButtons();

  if (pageState.lastError) {
    setStatus(`出错：${pageState.lastError}`, true);
  } else if (pageState.active) {
    const label = pageState.mode === 'bilingual' ? '双语对照，' : '';
    setStatus(`已翻译（${label}共 ${pageState.translatedCount} 处）`, 'ok');
  } else {
    setStatus(chkAuto.checked ? '自动翻译已开启 · 快捷键 Alt+T' : '手动模式 · 快捷键 Alt+T');
  }
}

async function sendToTab(payload) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(currentTabId, payload, (resp) => {
      if (chrome.runtime.lastError) {
        reject(new Error('当前页面不支持翻译（如 chrome:// 系统页，或请刷新页面后重试）'));
        return;
      }
      resolve(resp);
    });
  });
}

async function init() {
  const saved = await chrome.storage.local.get({
    autoTranslate: true,
    defaultMode: 'replace',
    skipCode: true,
  });
  chkAuto.checked = saved.autoTranslate !== false;
  chkSkipCode.checked = saved.skipCode !== false;
  defaultMode = saved.defaultMode || 'replace';
  renderButtons();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:\/\//i.test(tab.url || '')) {
    setBusy(true);
    setStatus('仅支持普通 http/https 网页', true);
    return;
  }

  currentTabId = tab.id;

  try {
    const state = await sendToTab({ type: 'GET_STATE' });
    renderState(state);
  } catch (err) {
    setStatus(err.message, true);
  }
}

chkSkipCode.addEventListener('change', () => {
  chrome.storage.local.set({ skipCode: chkSkipCode.checked });
});

chkAuto.addEventListener('change', async () => {
  const enabled = chkAuto.checked;
  await chrome.storage.local.set({ autoTranslate: enabled });
  if (enabled && currentTabId && !pageState.active) {
    runTranslate(defaultMode);
  } else {
    renderState(pageState);
  }
});

async function runTranslate(mode) {
  if (!currentTabId) return;
  defaultMode = mode;
  setBusy(true);
  setStatus('正在翻译当前网页…', 'busy');
  await chrome.storage.local.set({ defaultMode: mode, skipCode: chkSkipCode.checked });
  try {
    const resp = await sendToTab({
      type: 'TRANSLATE_PAGE',
      mode,
      skipCode: chkSkipCode.checked,
    });
    if (resp?.ok) {
      renderState(resp.state);
    } else {
      setStatus(`出错：${resp?.error || '未知错误'}`, true);
    }
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    setBusy(false);
  }
}

async function runRestore() {
  if (!currentTabId) return;
  setBusy(true);
  try {
    const resp = await sendToTab({ type: 'RESTORE_PAGE' });
    renderState(resp?.state);
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    setBusy(false);
  }
}

btnReplace.addEventListener('click', () => {
  if (pageState.active && pageState.mode === 'replace') {
    runRestore();
  } else {
    runTranslate('replace');
  }
});

btnBilingual.addEventListener('click', () => {
  if (pageState.active && pageState.mode === 'bilingual') {
    runRestore();
  } else {
    runTranslate('bilingual');
  }
});

init();
