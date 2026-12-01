# Simple EN→ZH Translator (Chrome Extension)

Lightweight Manifest V3 Chrome extension for automatically translating English webpages (and selected text) into Simplified Chinese.

## Why this works when Chrome built-in Translate fails

Chrome's built-in page translation fetches `translate.googleapis.com/translate_a/element.js` over HTTP/2 with cookies disabled, which can get stuck in a `/sorry/index` `ERR_TOO_MANY_REDIRECTS` loop. This extension sends batch translation requests from its Manifest V3 background service worker to `translate.googleapis.com/translate_a/t?client=gtx` (with fallback to `clients5.google.com` and `/translate_a/single`), bypassing page CSP restrictions (such as on GitHub) and avoiding the `element.js` redirect loop.

## Load or Reload in Chrome

1. Open `chrome://extensions/` in Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** (加载已解压的扩展程序) and select `E:\CODE\chrome-en-zh-translator`.
4. If already loaded, click the **Reload (刷新)** button on the extension card after updates.

## Features & Usage

- **Automatic translation (enabled by default)**: Toggle **自动翻译英文网页** in the popup; when checked, English webpages (and dynamic SPA updates) are translated automatically while Chinese pages are skipped.
- **Two toggle modes**: Click **翻译当前网页** or **双语对照翻译** to translate; once active, that button switches to **恢复原文** so clicking it again restores the original page. Your last chosen mode becomes the default for auto-translation and `Alt + T`.
- **Shortcut**: Press `Alt + T` to toggle translation / restore on the current page.
- **Selection translation**: Highlight English text → right-click → **翻译选中文本为中文**.
- **Code block protection**: Enabled by default so `<code>` / `<pre>` blocks on GitHub and docs stay untouched.
