/**
 * Content script - extracts page HTML, CSS, JS, and asset URLs.
 * Responds to messages from popup with collected source data.
 */

// Fetch text content - try page context first, fallback to background worker (bypasses CORS)
async function fetchText(url) {
  // Try direct fetch first (same-origin resources)
  try {
    const res = await fetch(url, { mode: "cors" });
    if (res.ok) return await res.text();
  } catch { /* CORS blocked, try background worker */ }

  // Fallback: fetch via background service worker (has host_permissions, no CORS)
  try {
    const result = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ action: "fetchText", url }, resolve);
    });
    if (result && result.success) return result.text;
  } catch { /* background worker unavailable */ }

  return null;
}

// Collect all CSS sources (inline <style> + external <link rel="stylesheet">)
async function collectCSS() {
  const results = [];

  // Inline <style> tags
  document.querySelectorAll("style").forEach((el, i) => {
    results.push({
      name: `inline-style-${i + 1}.css`,
      content: el.textContent,
      type: "inline",
    });
  });

  // External stylesheets
  const links = document.querySelectorAll('link[rel="stylesheet"][href]');
  const fetches = Array.from(links).map(async (link) => {
    const url = link.href;
    const content = await fetchText(url);
    const filename = extractFilename(url, "style", ".css");
    return {
      name: filename,
      content: content || `/* CORS blocked - original URL: ${url} */`,
      url,
      type: "external",
    };
  });

  const external = await Promise.all(fetches);
  return results.concat(external);
}

// Collect all JS sources (inline <script> + external <script src>)
async function collectJS() {
  const results = [];

  // Inline scripts (skip extension-injected scripts)
  document.querySelectorAll("script:not([src])").forEach((el, i) => {
    if (el.textContent.trim()) {
      results.push({
        name: `inline-script-${i + 1}.js`,
        content: el.textContent,
        type: "inline",
      });
    }
  });

  // External scripts
  const scripts = document.querySelectorAll("script[src]");
  const fetches = Array.from(scripts).map(async (el) => {
    const url = el.src;
    const content = await fetchText(url);
    const filename = extractFilename(url, "script", ".js");
    return {
      name: filename,
      content: content || `// CORS blocked - original URL: ${url}`,
      url,
      type: "external",
    };
  });

  const external = await Promise.all(fetches);
  return results.concat(external);
}

// Collect all asset URLs from the page (images, audio, video, fonts)
// cssFiles: array of fetched external CSS { content, url } to scan for font/image URLs
function collectAssets(cssFiles) {
  const assets = new Map(); // url -> { url, type, localPath }

  // Images: <img src>, <img srcset>, background-image in inline styles
  document.querySelectorAll("img[src]").forEach((el) => {
    addAsset(assets, el.src, "images");
  });
  // <source> inside <picture>
  document.querySelectorAll("picture source[srcset]").forEach((el) => {
    el.srcset.split(",").forEach((entry) => {
      const url = entry.trim().split(/\s+/)[0];
      if (url) addAsset(assets, resolveUrl(url), "images");
    });
  });
  // CSS background-image in inline styles
  document.querySelectorAll("[style]").forEach((el) => {
    const matches = el.style.cssText.match(/url\(["']?([^"')]+)["']?\)/g);
    if (matches) {
      matches.forEach((m) => {
        const url = m.replace(/url\(["']?/, "").replace(/["']?\)/, "");
        if (url && !url.startsWith("data:")) addAsset(assets, resolveUrl(url), "images");
      });
    }
  });

  // Audio: <audio src>, <source src>
  document.querySelectorAll("audio[src], audio source[src]").forEach((el) => {
    addAsset(assets, el.src, "audio");
  });

  // Video: <video src>, <video source>
  document.querySelectorAll("video[src], video source[src]").forEach((el) => {
    addAsset(assets, el.src, "video");
  });

  // Fonts / other links: <link href> (preload, icon, etc.)
  document.querySelectorAll('link[href]:not([rel="stylesheet"])').forEach((el) => {
    const href = el.href;
    if (isFontUrl(href)) addAsset(assets, href, "fonts");
    else if (isImageUrl(href)) addAsset(assets, href, "images");
  });

  // Scan JSON/script data for asset URLs (Next.js __NEXT_DATA__, inline configs)
  document.querySelectorAll('script[type="application/json"], script#__NEXT_DATA__').forEach((el) => {
    extractUrlsFromText(el.textContent, assets);
  });

  // Scan ALL inline scripts for asset URLs (some apps embed config with media paths)
  document.querySelectorAll("script:not([src])").forEach((el) => {
    if (el.textContent.length < 500000) { // skip huge scripts
      extractUrlsFromText(el.textContent, assets);
    }
  });

  // Scan inline CSS for url() references (fonts, images)
  document.querySelectorAll("style").forEach((el) => {
    extractUrlsFromCSS(el.textContent, assets);
  });

  // Scan fetched external CSS content for url() references (critical for fonts!)
  if (cssFiles) {
    cssFiles.forEach((file) => {
      if (file.content && !file.content.startsWith("/*")) {
        extractUrlsFromCSS(file.content, assets, file.url);
      }
    });
  }

  return Array.from(assets.values());
}

function addAsset(map, url, folder) {
  if (!url || url.startsWith("data:") || url.startsWith("blob:") || map.has(url)) return;
  const filename = extractAssetFilename(url);
  map.set(url, { url, folder, localPath: `${folder}/${filename}` });
}

function resolveUrl(url) {
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    return url;
  }
}

function isImageUrl(url) {
  return /\.(png|jpg|jpeg|gif|svg|webp|ico|avif|bmp)(\?|$)/i.test(url);
}

function isFontUrl(url) {
  return /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(url);
}

// Scan plain text/JSON for URLs pointing to media assets
function extractUrlsFromText(text, assets) {
  // Match URLs like https://...assets.cinelove.me/... or /mp3/... or any media file URL
  const urlRegex = /https?:\/\/[^\s"'<>]+?\.(png|jpg|jpeg|gif|svg|webp|mp3|mp4|wav|ogg|woff2?|ttf|otf|ico|avif|pdf)(\?[^\s"'<>]*)?/gi;
  let match;
  while ((match = urlRegex.exec(text)) !== null) {
    const url = match[0];
    const ext = match[1].toLowerCase();
    if (/^(mp3|wav|ogg|mp4)$/i.test(ext)) addAsset(assets, url, "audio");
    else if (/^(woff2?|ttf|otf|eot)$/i.test(ext)) addAsset(assets, url, "fonts");
    else addAsset(assets, url, "images");
  }
  // Also match relative paths like mp3/xxxx.mp3
  const relRegex = /(?:^|["'\s(])(\/?(?:mp3|audio|video|images?|assets?|fonts?|media)\/[^\s"'<>)]+)/gi;
  while ((match = relRegex.exec(text)) !== null) {
    const url = match[1];
    if (url.startsWith("data:") || url.startsWith("blob:")) continue;
    const resolved = resolveUrl(url);
    if (/\.(mp3|wav|ogg|mp4)(\?|$)/i.test(resolved)) addAsset(assets, resolved, "audio");
    else if (/\.(png|jpg|jpeg|gif|svg|webp|ico|avif)(\?|$)/i.test(resolved)) addAsset(assets, resolved, "images");
  }
}

// cssBaseUrl: base URL to resolve relative paths in external CSS files
function extractUrlsFromCSS(cssText, assets, cssBaseUrl) {
  const regex = /url\(["']?([^"')]+)["']?\)/g;
  let match;
  while ((match = regex.exec(cssText)) !== null) {
    const url = match[1];
    if (url.startsWith("data:")) continue;
    // Resolve relative to CSS file location if provided, else page
    const resolved = cssBaseUrl
      ? new URL(url, cssBaseUrl).href
      : resolveUrl(url);
    if (isFontUrl(resolved)) addAsset(assets, resolved, "fonts");
    else if (isImageUrl(resolved)) addAsset(assets, resolved, "images");
  }
}

// Extract a clean filename from URL (for CSS/JS)
function extractFilename(url, fallbackPrefix, ext) {
  try {
    const pathname = new URL(url).pathname;
    const basename = pathname.split("/").pop();
    if (basename && basename.includes(".")) return basename;
    return `${fallbackPrefix}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  } catch {
    return `${fallbackPrefix}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  }
}

// Extract filename for assets, keeping extension
function extractAssetFilename(url) {
  try {
    const pathname = new URL(url).pathname;
    let basename = pathname.split("/").pop();
    // Remove query params that leaked into name
    basename = basename.split("?")[0];
    if (basename && basename.length > 0 && basename.length < 200) return basename;
    return `asset-${Math.random().toString(36).slice(2, 8)}`;
  } catch {
    return `asset-${Math.random().toString(36).slice(2, 8)}`;
  }
}

// Get full page HTML (document.documentElement.outerHTML with doctype)
function getPageHTML() {
  const doctype = document.doctype
    ? `<!DOCTYPE ${document.doctype.name}>\n`
    : "";
  return doctype + document.documentElement.outerHTML;
}

// Listen for messages from popup
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === "extractSources") {
    (async () => {
      try {
        const [css, js] = await Promise.all([collectCSS(), collectJS()]);
        const html = getPageHTML();
        const assets = collectAssets(css);
        sendResponse({ success: true, html, css, js, assets, pageUrl: location.href });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true; // keep message channel open for async response
  }
});
