# Simple EN→ZH Translator (Chrome Extension)

Lightweight Manifest V3 Chrome extension for automatically translating English webpages (and selected text) into Simplified Chinese.

## Why this works when Chrome built-in Translate fails

Chrome's built-in page translation fetches `translate.googleapis.com/translate_a/element.js` over HTTP/2 with cookies disabled, which can get stuck in a `/sorry/index` `ERR_TOO_MANY_REDIRECTS` loop. This extension sends batch translation requests from its Manifest V3 background service worker to `translate.googleapis.com/translate_a/t?client=gtx` (with fallback to `clients5.google.com` and `/translate_a/single`), bypassing page CSP restrictions (such as on GitHub) and avoiding the `element.js` redirect loop.

## Load or Reload in Chrome

1. Open `chrome://extensions/` in Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** (加载已解压的扩展程序) and select the `chrome-en-zh-translator` folder containing `manifest.json`.
4. If already loaded, click the **Reload (刷新)** button on the extension card after updates.

## Features & Usage

- **Automatic translation (enabled by default)**. The extension detects likely English pages and translates text as the page updates. Use **自动翻译英文网页** to change the global setting, or **此网站不自动翻译** to switch off automatic translation for the current hostname. Manual page and selection translation are still available on that site.
- **Translation requests**. The extension sends the text it translates to Google, including page text when automatic translation is enabled.
- **Two toggle modes**: Click **翻译当前网页** or **双语对照翻译** to translate; once active, that button switches to **恢复原文** so clicking it again restores the original page. Your last chosen mode becomes the default for auto-translation and `Alt + T`.
- **Retry failed text**. When a translation request fails, click **重试失败内容** to retry while keeping the translations already on the page.
- **Shortcut**. On a page showing the original text, press `Alt + T` to translate it. Press again to restore the original text, even if translation is still running or the request failed.
- **Set a missing shortcut**. The popup shows the shortcut assigned by Chrome. If it shows **设置快捷键**, click it and set `Alt + T` on the Simple EN→ZH Translator row labeled **切换当前网页英文→中文翻译/还原**.
- **Selection translation**: Highlight English text → right-click → **翻译选中文本为中文**.
- **Code block protection**: Enabled by default so `<code>` / `<pre>` blocks on GitHub and docs stay untouched.
