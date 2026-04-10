/**
 * Background service worker - fetches assets as binary blobs
 * bypassing CORS restrictions (extension has host_permissions).
 */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === "fetchAssetBlob") {
    fetchAsBlob(msg.url)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (msg.action === "fetchText") {
    fetchAsText(msg.url)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

// Fetch URL as text (for CSS/JS that may be CORS-blocked in content script)
async function fetchAsText(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return { success: false, error: `HTTP ${res.status}` };
    const text = await res.text();
    return { success: true, text };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function fetchAsBlob(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return { success: false, error: `HTTP ${res.status}` };
    const blob = await res.blob();
    // Convert blob to base64 for message passing
    const reader = new FileReader();
    return new Promise((resolve) => {
      reader.onloadend = () => {
        resolve({
          success: true,
          data: reader.result, // data:mime;base64,...
          type: blob.type,
          size: blob.size,
        });
      };
      reader.readAsDataURL(blob);
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
}
