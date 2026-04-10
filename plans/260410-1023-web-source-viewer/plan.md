---
title: "Web Source Viewer - Chrome Extension"
description: "Chrome extension to view and download HTML/CSS/JS source of any webpage"
status: pending
priority: P1
effort: 6h
branch: feat/web-source-viewer
tags: [chrome-extension, manifest-v3, devtools]
created: 2026-04-10
---

# Web Source Viewer - Chrome Extension

## Overview

Chrome Extension (Manifest V3) that lets users view page source across 3 tabs (HTML, CSS, JS) with syntax highlighting and download all sources as a ZIP for local execution.

**Stack:** Plain HTML/CSS/JS. No build tools. No frameworks.

**Vendor libs (bundled):**
- [JSZip](https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js) - ZIP creation
- [Prism.js](https://prismjs.com/) - Syntax highlighting (HTML, CSS, JS themes only)

## File Structure

```
extension-web/
├── manifest.json
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── content/
│   └── content-script.js
├── lib/
│   ├── jszip.min.js
│   └── prism/
│       ├── prism.min.js
│       └── prism.min.css
├── icons/
│   ├── icon-16.png
│   ├── icon-48.png
│   └── icon-128.png
└── README.md
```

## Architecture

```
[User clicks extension icon]
       │
       ▼
  popup.html (UI)
       │
       ├─ sends message ──► content-script.js (injected in active tab)
       │                         │
       │                         ├─ extracts document HTML (document.documentElement.outerHTML)
       │                         ├─ collects CSS (inline <style> + fetches external <link> stylesheets)
       │                         ├─ collects JS (inline <script> + fetches external <script src>)
       │                         │
       │                         └─ responds with { html, css[], js[] }
       │
       ▼
  popup.js renders tabs with Prism.js highlighting
       │
       └─ [Save button] → JSZip bundles → triggers download
```

**Message flow:** popup.js → `chrome.tabs.sendMessage()` → content-script.js → response callback

**CSS/JS collection format:**
```js
{
  html: "<!DOCTYPE html>...",
  css: [
    { name: "inline-1.css", content: "body { ... }", source: "inline" },
    { name: "styles.css", content: "...", source: "https://example.com/styles.css" }
  ],
  js: [
    { name: "inline-1.js", content: "console.log(...)", source: "inline" },
    { name: "app.js", content: "...", source: "https://example.com/app.js" }
  ]
}
```

## Phases

### Phase 1: Extension Scaffold & Manifest `[1h]`
**Status:** pending

- [ ] Create `manifest.json` (Manifest V3)
  - permissions: `activeTab`, `scripting`
  - host_permissions: `<all_urls>`
  - action: popup
  - content_scripts: matches `<all_urls>`
- [ ] Download and bundle vendor libs (JSZip, Prism.js + CSS/HTML/JS langs)
- [ ] Create placeholder icons (simple colored squares, 16/48/128px)
- [ ] Create basic `popup.html` shell
- [ ] Verify extension loads in `chrome://extensions`

### Phase 2: Content Script - Source Extraction `[1.5h]`
**Status:** pending

- [ ] Implement `content-script.js` message listener
- [ ] Extract full HTML: `document.documentElement.outerHTML` with doctype
- [ ] Collect inline `<style>` tags → css array items
- [ ] Fetch external `<link rel="stylesheet">` contents via `fetch()` → css array items
- [ ] Collect inline `<script>` tags (non-src) → js array items
- [ ] Fetch external `<script src>` contents via `fetch()` → js array items
- [ ] Handle CORS failures gracefully (skip with warning, include URL comment)
- [ ] Name files: external → derive from URL filename; inline → `inline-{n}.css/js`

**Key consideration:** External resources may fail due to CORS. Content script runs in page context so most same-origin fetches work. Cross-origin fetches may fail — catch errors, add comment placeholder with URL.

### Phase 3: Popup UI - Tabs & Display `[2h]`
**Status:** pending

- [ ] Build 3-tab UI in `popup.html` (HTML | CSS | JS)
- [ ] Style with `popup.css` — dark theme, monospace font, fixed dimensions (700x500)
- [ ] Tab switching logic in `popup.js`
- [ ] On popup open: send message to content script, receive source data
- [ ] HTML tab: render full HTML with Prism highlighting
- [ ] CSS tab: list all stylesheets (name + source URL), each expandable or stacked
- [ ] JS tab: list all scripts (name + source URL), each expandable or stacked
- [ ] Show loading spinner while fetching
- [ ] Show error state if content script fails to respond

**UI layout:**
```
┌──────────────────────────────────┐
│  [HTML] [CSS] [JS]    [💾 Save] │
├──────────────────────────────────┤
│                                  │
│  <pre><code>                     │
│    syntax-highlighted source     │
│    ...                           │
│  </code></pre>                   │
│                                  │
│  ── styles.css (external) ────── │
│  <pre><code>...</code></pre>     │
│                                  │
│  ── inline-1.css ─────────────── │
│  <pre><code>...</code></pre>     │
│                                  │
└──────────────────────────────────┘
```

### Phase 4: Save/Download as ZIP `[1h]`
**Status:** pending

- [ ] Save button click handler in `popup.js`
- [ ] Build ZIP structure with JSZip:
  ```
  website-source/
  ├── index.html        (modified: CSS/JS paths rewritten to local)
  ├── css/
  │   ├── styles.css
  │   └── inline-1.css
  └── js/
      ├── app.js
      └── inline-1.js
  ```
- [ ] Rewrite HTML: replace external CSS `<link>` hrefs → `css/filename.css`
- [ ] Rewrite HTML: replace external `<script src>` → `js/filename.js`
- [ ] Inject inline CSS/JS as separate files, add `<link>`/`<script>` refs in HTML
- [ ] Generate ZIP blob → trigger download as `{hostname}-source.zip`
- [ ] Handle edge cases: duplicate filenames (append counter)

### Phase 5: Polish & Edge Cases `[0.5h]`
**Status:** pending

- [ ] Test on complex sites (news sites, SPAs, sites with many resources)
- [ ] Handle `about:blank`, `chrome://` pages (show "Cannot access" message)
- [ ] Add copy-to-clipboard button per code block (stretch goal)
- [ ] Verify downloaded ZIP runs locally in browser

## Permissions Justification

| Permission | Reason |
|---|---|
| `activeTab` | Access current tab DOM on click |
| `<all_urls>` (host) | Content script needs to run on any website |

No background service worker needed — all logic runs on-demand via popup + content script.

## Risk Assessment

| Risk | Impact | Mitigation |
|---|---|---|
| CORS blocks external resource fetch | Missing CSS/JS in output | Catch errors, add URL comment placeholder |
| Large pages slow popup rendering | Poor UX | Truncate display at 500KB per resource, full content still in ZIP |
| CSP blocks content script | Extension fails on some sites | Use `scripting` API to inject programmatically if needed |
| Duplicate filenames from different CDNs | File overwrite in ZIP | Append counter suffix to duplicates |

## Success Criteria

1. Extension installs and activates on any webpage
2. All 3 tabs display syntax-highlighted source correctly
3. Save produces a ZIP that, when extracted and opened via `index.html`, renders the page (static content, no API calls)
4. Handles CORS failures gracefully without crashing

## Unresolved Questions

- Should we use `chrome.scripting.executeScript()` (programmatic injection) instead of declared content scripts? Programmatic gives more control but declared is simpler. **Recommendation:** Start with declared content script; switch to programmatic only if CSP issues arise on specific sites.
- Max popup size is browser-dependent (~800x600). If source is very large, should we open a new tab instead of popup? **Recommendation:** Start with popup; add "Open in Tab" button later if needed.
