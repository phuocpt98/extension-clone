/**
 * Popup controller - handles tab switching, source display,
 * syntax highlighting. Delegates ZIP creation to zip-save-handler.js.
 */

let sourceData = null; // { html, css[], js[], assets[], pageUrl }

// --- Tab switching ---
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById(`panel-${tab.dataset.tab}`).classList.add("active");
  });
});

// --- Display highlighted code in a viewer element ---
function displayCode(viewerEl, code, language) {
  const highlighted = Prism.highlight(code, Prism.languages[language], language);
  viewerEl.innerHTML = `<pre><code class="language-${language}">${highlighted}</code></pre>`;
}

// --- Build file list buttons for CSS/JS panels ---
function buildFileList(containerEl, viewerEl, files, language) {
  containerEl.innerHTML = "";
  if (files.length === 0) {
    viewerEl.innerHTML = '<div class="status-message">No files found</div>';
    return;
  }

  files.forEach((file, i) => {
    const item = document.createElement("div");
    item.className = "file-item" + (i === 0 ? " active" : "");
    item.textContent = file.name;
    item.title = file.url || file.name;
    item.addEventListener("click", () => {
      containerEl.querySelectorAll(".file-item").forEach((f) => f.classList.remove("active"));
      item.classList.add("active");
      displayCode(viewerEl, file.content, language);
    });
    containerEl.appendChild(item);
  });

  displayCode(viewerEl, files[0].content, language);
}

// --- Extract sources from active tab ---
async function extractSources() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab || tab.url.startsWith("chrome://") || tab.url.startsWith("chrome-extension://")) {
      showError("Cannot access this page (browser internal page)");
      return;
    }

    const response = await chrome.tabs.sendMessage(tab.id, { action: "extractSources" });

    if (!response || !response.success) {
      showError(response?.error || "Failed to extract sources. Try reloading the page.");
      return;
    }

    sourceData = response;
    renderSources();
  } catch {
    // Content script not injected yet, try programmatic injection
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["js/content-script.js"],
      });

      const response = await chrome.tabs.sendMessage(tab.id, { action: "extractSources" });
      if (response?.success) {
        sourceData = response;
        renderSources();
      } else {
        showError("Failed to extract sources after injection.");
      }
    } catch {
      showError("Cannot access this page. Extension permissions may be restricted.");
    }
  }
}

// --- Render all source data into the UI ---
function renderSources() {
  displayCode(document.getElementById("viewer-html"), sourceData.html, "markup");
  document.getElementById("html-count").textContent = "(1)";

  buildFileList(
    document.getElementById("css-files"),
    document.getElementById("viewer-css"),
    sourceData.css,
    "css"
  );
  document.getElementById("css-count").textContent = `(${sourceData.css.length})`;

  buildFileList(
    document.getElementById("js-files"),
    document.getElementById("viewer-js"),
    sourceData.js,
    "javascript"
  );
  document.getElementById("js-count").textContent = `(${sourceData.js.length})`;

  const assetCount = sourceData.assets ? sourceData.assets.length : 0;
  const assetInfo = document.getElementById("asset-count");
  if (assetInfo) assetInfo.textContent = `(${assetCount})`;

  renderAssetsList();
  document.getElementById("btn-save").disabled = false;
  document.getElementById("btn-save-folder").disabled = false;
}

// --- Render assets list showing what will be downloaded ---
function renderAssetsList() {
  const viewer = document.getElementById("viewer-assets");
  const assets = sourceData.assets || [];
  if (assets.length === 0) {
    viewer.innerHTML = '<div class="status-message">No assets found</div>';
    return;
  }

  const grouped = {};
  assets.forEach((a) => {
    if (!grouped[a.folder]) grouped[a.folder] = [];
    grouped[a.folder].push(a);
  });

  let html = '<div style="padding:8px;font-size:12px;line-height:1.8">';
  for (const [folder, items] of Object.entries(grouped)) {
    html += `<div style="color:#007acc;font-weight:bold;margin-top:8px">${folder}/ (${items.length})</div>`;
    items.forEach((item) => {
      const shortUrl = item.url.length > 80 ? item.url.slice(0, 77) + "..." : item.url;
      html += `<div style="color:#aaa;padding-left:12px" title="${item.url}">${item.localPath} <span style="color:#555">← ${shortUrl}</span></div>`;
    });
  }
  html += "</div>";
  viewer.innerHTML = html;
}

function showError(msg) {
  document.getElementById("viewer-html").innerHTML =
    `<div class="status-message error">${msg}</div>`;
}

// --- Save button handler (delegates to zip-save-handler.js) ---
document.getElementById("btn-save").addEventListener("click", async () => {
  if (!sourceData) return;

  const btn = document.getElementById("btn-save");
  btn.disabled = true;
  btn.textContent = "Preparing...";

  try {
    const clean = document.getElementById("chk-clean").checked;
    const fileSize = await saveAsZip(sourceData, btn, clean);
    const sizeMB = (fileSize / 1024 / 1024).toFixed(1);
    btn.textContent = `Saved! (${sizeMB}MB)`;
    setTimeout(() => {
      btn.textContent = "Save ZIP";
      btn.disabled = false;
    }, 3000);
  } catch (err) {
    btn.textContent = "Error!";
    console.error("ZIP creation failed:", err);
    setTimeout(() => {
      btn.textContent = "Save ZIP";
      btn.disabled = false;
    }, 2000);
  }
});

// --- Save Folder button handler ---
document.getElementById("btn-save-folder").addEventListener("click", async () => {
  if (!sourceData) return;

  const btn = document.getElementById("btn-save-folder");
  btn.disabled = true;
  btn.textContent = "Preparing...";

  try {
    const clean = document.getElementById("chk-clean").checked;
    const count = await saveAsFolder(sourceData, btn, clean);
    btn.textContent = `Done! (${count} files)`;
    setTimeout(() => {
      btn.textContent = "Save Folder";
      btn.disabled = false;
    }, 3000);
  } catch (err) {
    if (err.name === "AbortError") {
      // User cancelled folder picker
      btn.textContent = "Save Folder";
      btn.disabled = false;
      return;
    }
    btn.textContent = "Error!";
    console.error("Folder save failed:", err);
    setTimeout(() => {
      btn.textContent = "Save Folder";
      btn.disabled = false;
    }, 2000);
  }
});

// --- Init ---
extractSources();
