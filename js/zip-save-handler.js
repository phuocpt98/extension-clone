/**
 * ZIP save handler - downloads assets, rewrites URLs,
 * creates ZIP bundle for local execution.
 */

// --- Fetch a single asset via background service worker (bypasses CORS) ---
function fetchAssetBlob(url) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "fetchAssetBlob", url }, (result) => {
      resolve(result || { success: false, error: "No response" });
    });
  });
}

// Convert data URL to Uint8Array for JSZip
function dataUrlToUint8Array(dataUrl) {
  const base64 = dataUrl.split(",")[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// Replace all occurrences of a string
function replaceAll(str, search, replacement) {
  if (!search) return str;
  return str.split(search).join(replacement);
}

// Update save button text with progress
function updateProgress(btn, current, total, phase) {
  const pct = Math.round((current / total) * 100);
  btn.textContent = `${phase} ${pct}%`;
}

// Replace absolute URL, relative path, and path-with-query variants in HTML
function replaceUrlVariants(html, originalUrl, localPath) {
  // 1. Replace full absolute URL
  html = replaceAll(html, originalUrl, localPath);
  try {
    const urlObj = new URL(originalUrl);
    // 2. Replace relative path with query (e.g. /_next/static/chunks/foo.js?dpl=xxx)
    const relativeWithQuery = urlObj.pathname + urlObj.search;
    html = replaceAll(html, relativeWithQuery, localPath);
    // 3. Replace relative path without query
    html = replaceAll(html, urlObj.pathname, localPath);
    // 4. Replace protocol-relative URL
    const protocolRelative = originalUrl.replace(/^https?:/, "");
    html = replaceAll(html, protocolRelative, localPath);
  } catch { /* ignore invalid URLs */ }
  return html;
}

// Rewrite url() references inside CSS to local asset paths
// cssBaseUrl: original URL of the CSS file, for resolving relative paths
function rewriteCssUrls(cssText, sourceData, cssBaseUrl) {
  return cssText.replace(/url\(["']?([^"')]+)["']?\)/g, (match, url) => {
    if (url.startsWith("data:") || url.startsWith("blob:")) return match;
    if (!sourceData.assets) return match;

    // Try matching directly
    let asset = sourceData.assets.find((a) => a.url === url);
    if (asset) return `url("../${asset.localPath}")`;

    // Resolve relative URL against CSS file location and try again
    if (cssBaseUrl) {
      try {
        const resolved = new URL(url, cssBaseUrl).href;
        asset = sourceData.assets.find((a) => a.url === resolved);
        if (asset) return `url("../${asset.localPath}")`;
      } catch { /* invalid URL */ }
    }

    // Try matching by filename
    const basename = url.split("/").pop().split("?")[0];
    asset = sourceData.assets.find((a) => a.localPath.endsWith("/" + basename));
    if (asset) return `url("../${asset.localPath}")`;

    return match;
  });
}

// Generate download filename from website domain + path + timestamp
function getDownloadFilename(sourceData) {
  try {
    const pageUrl = new URL(sourceData.pageUrl);
    const domain = pageUrl.hostname.replace(/^www\./, "");
    const pathSlug = pageUrl.pathname
      .replace(/^\/|\/$/g, "")
      .replace(/\//g, "-")
      .replace(/[^a-z0-9\-]/gi, "-")
      .replace(/-+/g, "-")
      .slice(0, 50);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return [domain, pathSlug, timestamp].filter(Boolean).join("_");
  } catch {
    return `source-${Date.now()}`;
  }
}

/**
 * Strip all origin/tracking traces from HTML:
 * - Google Analytics / GTM scripts
 * - Schema.org JSON-LD
 * - Open Graph, Twitter Card meta tags
 * - Canonical links
 * - Watermark elements
 * - Comments with source URLs
 * - Meta author/robots/generator tags pointing to origin
 */
function stripOriginTraces(html) {
  // Remove Google Analytics / GTM script tags (inline + external)
  html = html.replace(/<script[^>]*googletagmanager\.com[^>]*><\/script>/gi, "");
  html = html.replace(/<script[^>]*gtag[^>]*>[\s\S]*?<\/script>/gi, "");
  html = html.replace(/<script[^>]*>[\s\S]*?window\.dataLayer[\s\S]*?<\/script>/gi, "");

  // Remove Schema.org JSON-LD
  html = html.replace(/<script\s+type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi, "");

  // Remove Open Graph meta tags
  html = html.replace(/<meta\s+property="og:[^"]*"[^>]*>/gi, "");

  // Remove Twitter Card meta tags
  html = html.replace(/<meta\s+name="twitter:[^"]*"[^>]*>/gi, "");

  // Remove canonical link
  html = html.replace(/<link\s+rel="canonical"[^>]*>/gi, "");

  // Remove meta author, generator
  html = html.replace(/<meta\s+name="(author|generator)"[^>]*>/gi, "");

  // Remove watermark elements (common class/id patterns)
  html = html.replace(/<div[^>]*class="[^"]*watermark[^"]*"[^>]*>[\s\S]*?<\/div>/gi, "");
  html = html.replace(/<a[^>]*class="[^"]*watermark[^"]*"[^>]*>[\s\S]*?<\/a>/gi, "");

  // Remove noscript tags (often contain tracking pixels)
  html = html.replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, "");

  // Remove HTML comments that may contain source info
  html = html.replace(/<!--[\s\S]*?-->/g, "");

  // Remove empty lines left behind
  html = html.replace(/\n\s*\n\s*\n/g, "\n\n");

  return html;
}

/**
 * Collect all files (CSS, JS, assets) with rewritten HTML.
 * Returns { files: Map<path, {content|bytes}>, html: string }
 */
async function collectAllFiles(sourceData, btn, cleanOrigin = false) {
  const files = new Map(); // path -> { text } or { bytes }
  let html = sourceData.html;
  const pageOrigin = new URL(sourceData.pageUrl).origin;

  // --- 1. CSS files ---
  sourceData.css.forEach((file) => {
    const path = `css/${file.name}`;
    files.set(path, { text: rewriteCssUrls(file.content, sourceData, file.url) });
    if (file.url) html = replaceUrlVariants(html, file.url, path);
  });

  // --- 2. JS files ---
  sourceData.js.forEach((file) => {
    const path = `js/${file.name}`;
    files.set(path, { text: file.content });
    if (file.url) html = replaceUrlVariants(html, file.url, path);
  });

  // --- 3. Download assets ---
  const assets = sourceData.assets || [];
  let downloaded = 0;
  const total = assets.length;
  const batchSize = 5;

  for (let i = 0; i < assets.length; i += batchSize) {
    const batch = assets.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(async (asset) => {
        const result = await fetchAssetBlob(asset.url);
        downloaded++;
        updateProgress(btn, downloaded, total, "Assets");
        return { asset, result };
      })
    );

    for (const { asset, result } of results) {
      if (result.success) {
        files.set(asset.localPath, { bytes: dataUrlToUint8Array(result.data) });
        html = replaceUrlVariants(html, asset.url, asset.localPath);
      }
    }
  }

  // --- 4. Rewrite remaining absolute URLs ---
  const protocolRelative = pageOrigin.replace(/^https?:/, "");
  html = replaceAll(html, protocolRelative + "/", "./");

  // --- 5. Clean origin traces if enabled ---
  if (cleanOrigin) {
    html = stripOriginTraces(html);
  }

  files.set("index.html", { text: html });
  return { files, html };
}

/**
 * Save as ZIP file download.
 */
async function saveAsZip(sourceData, btn, cleanOrigin = false) {
  const { files } = await collectAllFiles(sourceData, btn, cleanOrigin);

  btn.textContent = "Creating ZIP...";
  const zip = new JSZip();
  for (const [path, data] of files) {
    zip.file(path, data.bytes || data.text);
  }

  const blob = await zip.generateAsync({
    type: "blob",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${getDownloadFilename(sourceData)}.zip`;
  a.click();
  URL.revokeObjectURL(url);

  return blob.size;
}

/**
 * Save as folder using File System Access API.
 * User picks a directory, files are written directly.
 */
async function saveAsFolder(sourceData, btn, cleanOrigin = false) {
  // Prompt user to pick a directory
  const dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });

  const { files } = await collectAllFiles(sourceData, btn, cleanOrigin);

  btn.textContent = "Writing files...";
  let written = 0;
  const total = files.size;

  for (const [path, data] of files) {
    // Create subdirectories as needed (e.g. "css/style.css" → create "css" dir)
    const parts = path.split("/");
    let currentDir = dirHandle;

    for (let i = 0; i < parts.length - 1; i++) {
      currentDir = await currentDir.getDirectoryHandle(parts[i], { create: true });
    }

    const fileName = parts[parts.length - 1];
    const fileHandle = await currentDir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();

    if (data.bytes) {
      await writable.write(data.bytes);
    } else {
      await writable.write(data.text);
    }
    await writable.close();

    written++;
    updateProgress(btn, written, total, "Writing");
  }

  return files.size;
}
