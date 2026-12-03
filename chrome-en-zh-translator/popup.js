'use strict';

const btnReplace = document.getElementById('btn-replace');
const btnBilingual = document.getElementById('btn-bilingual');
const btnRetry = document.getElementById('btn-retry');
const chkAuto = document.getElementById('chk-auto');
const chkExcludeSite = document.getElementById('chk-exclude-site');
const chkSkipCode = document.getElementById('chk-skip-code');
const statusEl = document.getElementById('status');
const shortcutKey = document.getElementById('shortcut-key');
const shortcutSettings = document.getElementById('shortcut-settings');

let currentTabId = null;
let siteSetting = '';
let defaultMode = 'replace';
let pageState = null;
let actionPending = false;

const statusBar = statusEl.closest('.status-bar') || statusEl;

function setStatus(text, kind = 'idle') {
  statusEl.textContent = text;
  statusBar.classList.remove('idle', 'busy', 'ok', 'partial', 'error');
  statusBar.classList.add(kind);
}

function setLabel(btn, text) {
  const label = btn.querySelector('.btn-label');
  (label || btn).textContent = text;
}

function canRestore(mode) {
  return pageState?.active && pageState.mode === mode &&
    (pageState.translatedCount > 0 || (!pageState.translating && !pageState.failedCount));
}

function renderButtons() {
  const busy = !pageState || actionPending || pageState.translating;
  for (const [button, mode, label] of [
    [btnReplace, 'replace', '翻译当前网页'],
    [btnBilingual, 'bilingual', '双语对照翻译'],
  ]) {
    const restore = Boolean(canRestore(mode));
    setLabel(button, restore ? (pageState.translatedCount ? '恢复原文' : '停止翻译') : label);
    button.classList.toggle('danger', restore);
    button.classList.toggle('primary', !restore && defaultMode === mode);
    button.disabled = busy;
  }
  btnRetry.hidden = !pageState?.failedCount;
  btnRetry.disabled = busy;
}

function renderState() {
  renderButtons();
  if (!pageState) return;

  const { active, translating, translatedCount, failedCount, lastError } = pageState;
  if (translating) {
    setStatus('正在翻译当前网页…', 'busy');
  } else if (failedCount && translatedCount) {
    setStatus(`已翻译 ${translatedCount} 处，${failedCount} 处失败。可重试失败内容。`, 'partial');
  } else if (failedCount) {
    setStatus(`翻译失败（${failedCount} 处）：${lastError}`, 'error');
  } else if (translatedCount) {
    setStatus(`已翻译 ${translatedCount} 处`, 'ok');
  } else if (active) {
    setStatus('未找到可翻译的文本，正在等待网页更新');
  } else if (chkExcludeSite.checked) {
    setStatus('此网站已关闭自动翻译，可手动翻译');
  } else {
    setStatus(chkAuto.checked ? '自动翻译已开启' : '手动模式');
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

async function initShortcut() {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find(command => command.name === 'toggle-translate')?.shortcut;
  shortcutKey.textContent = shortcut || '';
  shortcutKey.hidden = !shortcut;
  shortcutSettings.hidden = Boolean(shortcut);
}

async function init() {
  const [[tab], saved] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.storage.local.get({ autoTranslate: true, defaultMode: 'replace', skipCode: true }),
  ]);
  chkAuto.checked = saved.autoTranslate !== false;
  chkSkipCode.checked = saved.skipCode !== false;
  chkAuto.disabled = false;
  chkSkipCode.disabled = false;
  defaultMode = saved.defaultMode || 'replace';
  renderButtons();

  if (!tab?.id || (tab.url && !/^https?:\/\//i.test(tab.url))) {
    setStatus('仅支持普通 http/https 网页', 'error');
    return;
  }

  currentTabId = tab.id;
  const state = await sendToTab({ type: 'GET_STATE' });
  if (!state?.siteSetting) {
    currentTabId = null;
    setStatus('仅支持普通 http/https 网页', 'error');
    return;
  }
  pageState = state;
  siteSetting = state.siteSetting;
  const siteHost = document.getElementById('site-host');
  siteHost.textContent = state.hostname;
  siteHost.title = state.hostname;
  const excluded = await chrome.storage.local.get({ [siteSetting]: false });
  chkExcludeSite.checked = excluded[siteSetting];
  chkExcludeSite.disabled = false;
  renderState();
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'PAGE_STATE' && msg.state.siteSetting && sender.tab?.id === currentTabId) {
    pageState = msg.state;
    renderState();
  }
});

async function saveOption(checkbox, key, removeWhenUnchecked = false) {
  checkbox.disabled = true;
  const checked = checkbox.checked;
  try {
    if (removeWhenUnchecked && !checked) {
      await chrome.storage.local.remove(key);
    } else {
      await chrome.storage.local.set({ [key]: checked });
    }
    renderState();
  } catch (err) {
    checkbox.checked = !checked;
    setStatus(`保存设置失败：${err.message}`, 'error');
  } finally {
    checkbox.disabled = false;
  }
}

chkSkipCode.addEventListener('change', () => saveOption(chkSkipCode, 'skipCode'));
chkAuto.addEventListener('change', () => saveOption(chkAuto, 'autoTranslate'));
chkExcludeSite.addEventListener('change', () => saveOption(chkExcludeSite, siteSetting, true));

async function runAction(type, mode) {
  actionPending = true;
  renderButtons();
  if (type !== 'RESTORE_PAGE') setStatus('正在翻译当前网页…', 'busy');
  let errorMessage;
  try {
    const skipCode = chkSkipCode.checked;
    if (type === 'TRANSLATE_PAGE') {
      defaultMode = mode;
      await chrome.storage.local.set({ defaultMode, skipCode });
    }
    const resp = await sendToTab({ type, mode, skipCode });
    if (resp?.state) pageState = resp.state;
    if (!resp?.ok) errorMessage = resp?.error || '未知错误';
  } catch (err) {
    errorMessage = err.message;
  } finally {
    actionPending = false;
    renderState();
  }
  if (errorMessage) setStatus(`出错：${errorMessage}`, 'error');
}

btnReplace.addEventListener('click', () => {
  runAction(canRestore('replace') ? 'RESTORE_PAGE' : 'TRANSLATE_PAGE', 'replace');
});
btnBilingual.addEventListener('click', () => {
  runAction(canRestore('bilingual') ? 'RESTORE_PAGE' : 'TRANSLATE_PAGE', 'bilingual');
});
btnRetry.addEventListener('click', () => runAction('RETRY_TRANSLATION'));
shortcutSettings.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {
    setStatus('无法打开快捷键设置。可在 Chrome 地址栏打开 chrome://extensions/shortcuts。', 'error');
  });
});

initShortcut().catch(() => { shortcutSettings.hidden = false; });
init().catch(err => setStatus(err.message, 'error'));
