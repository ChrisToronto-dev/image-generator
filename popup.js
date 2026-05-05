/**
 * popup.js — Flow Image Automator
 * Handles all popup UI logic: prompt management, messaging to content.js,
 * progress updates, and ZIP download via JSZip CDN.
 */

'use strict';

// ── State ──────────────────────────────────────────────────────────────────
let imageUrls  = [];
let flowTabId  = null;
let isRunning  = false;

// ── DOM refs ───────────────────────────────────────────────────────────────
const promptInput    = document.getElementById('promptInput');
const fileInput      = document.getElementById('fileInput');
const promptCount    = document.getElementById('promptCount');
const waitTimeInput  = document.getElementById('waitTime');
const modelSelect    = document.getElementById('modelSelect');
const progressFill   = document.getElementById('progressFill');
const progressCounter= document.getElementById('progressCounter');
const progressPct    = document.getElementById('progressPct');
const logBox         = document.getElementById('logBox');
const btnStart       = document.getElementById('btnStart');
const btnStop        = document.getElementById('btnStop');
const btnReset       = document.getElementById('btnReset');
const btnDownload    = document.getElementById('btnDownload');
const warningBox     = document.getElementById('warningBox');
const statusDot      = document.getElementById('statusDot');
const statusText     = document.getElementById('statusText');
const imageCountBadge= document.getElementById('imageCountBadge');

// ── Helpers ────────────────────────────────────────────────────────────────

/** Update the status indicator */
function setStatus(state) {
  const labels = { idle: 'Idle', running: 'Running...', done: 'Done!', error: 'Error' };
  statusDot.className = `status-dot ${state}`;
  statusText.textContent = labels[state] || state;
}

/** Append a log entry to the log box */
function addLog(message, type = '') {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
  const entry = document.createElement('div');
  entry.className = 'log-entry';
  entry.innerHTML = `<span class="log-time">${time}</span><span class="log-msg ${type}">${message}</span>`;
  logBox.appendChild(entry);
  logBox.scrollTop = logBox.scrollHeight;
}

/** Parse prompts from textarea (trim + remove blank lines) */
function parsePrompts() {
  return promptInput.value
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 0);
}

/** Update prompt count badge */
function updatePromptCount() {
  const n = parsePrompts().length;
  promptCount.textContent = `${n} prompts`;
}

/** Set progress bar */
function setProgress(current, total) {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  progressFill.style.width = `${pct}%`;
  progressCounter.textContent = `${current} / ${total}`;
  progressPct.textContent = `${pct}%`;
}

/** Update image count badge on download button */
function updateImageBadge() {
  if (imageUrls.length > 0) {
    imageCountBadge.textContent = `${imageUrls.length} imgs`;
    imageCountBadge.classList.add('visible');
    btnDownload.disabled = false;
  } else {
    imageCountBadge.classList.remove('visible');
    btnDownload.disabled = true;
  }
}

/** Find Flow tab — handles locale paths like /ko/, /ja/, etc. */
async function findFlowTab() {
  return new Promise(resolve => {
    // Query all labs.google tabs, then JS-filter for any Flow URL variant
    chrome.tabs.query({ url: 'https://labs.google/*' }, tabs => {
      if (!tabs || !tabs.length) { resolve(null); return; }
      const flowTab = tabs.find(t =>
        t.url && /labs\.google\/fx(\/[a-z-]{2,5})?\/tools\/flow/i.test(t.url)
      );
      resolve(flowTab || null);
    });
  });
}

/** Check if Flow tab is open; show/hide warning accordingly */
async function checkFlowTab() {
  const tab = await findFlowTab();
  if (tab) {
    flowTabId = tab.id;
    warningBox.classList.add('hidden');
  } else {
    flowTabId = null;
    warningBox.classList.remove('hidden');
  }
}

// ── Event listeners ────────────────────────────────────────────────────────

/** Real-time prompt counter */
promptInput.addEventListener('input', updatePromptCount);

/** .txt file upload → insert into textarea */
fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    promptInput.value = e.target.result;
    updatePromptCount();
    addLog(`📂 File loaded: ${file.name} (${parsePrompts().length} prompts)`);
  };
  reader.readAsText(file, 'UTF-8');
  fileInput.value = ''; // reset so same file can be re-loaded
});

/** ▶ Start button */
btnStart.addEventListener('click', async () => {
  const prompts = parsePrompts();
  if (prompts.length === 0) {
    addLog('❌ Please enter at least one prompt.', 'error');
    return;
  }

  await checkFlowTab();
  if (!flowTabId) {
    addLog('❌ Google Flow tab not found. Please open Flow first.', 'error');
    return;
  }

  const waitTime = parseInt(waitTimeInput.value, 10) || 25;

  // Reset progress
  imageUrls = [];
  updateImageBadge();
  setProgress(0, prompts.length);
  setStatus('running');
  isRunning = true;
  btnStart.disabled = true;
  btnStop.disabled  = false;
  logBox.innerHTML  = '';
  addLog(`🚀 Started: ${prompts.length} prompts, wait ${waitTime}s`);

  try {
    chrome.tabs.sendMessage(flowTabId, {
      action:   'START',
      prompts:  prompts,
      waitTime: waitTime,
      model:    modelSelect.value,
    });
  } catch (err) {
    addLog(`❌ Failed to send to content.js: ${err.message}`, 'error');
    setStatus('error');
    resetButtons();
  }
});

/** ■ Stop button */
btnStop.addEventListener('click', async () => {
  await checkFlowTab();
  if (flowTabId) {
    chrome.tabs.sendMessage(flowTabId, { action: 'STOP' });
  }
  addLog('⏹ Stop requested — will exit after current prompt completes.', '');
  btnStop.disabled = true;
});

/** ↺ Reset button */
btnReset.addEventListener('click', () => {
  imageUrls = [];
  updateImageBadge();
  setProgress(0, 0);
  setStatus('idle');
  isRunning = false;
  resetButtons();
  logBox.innerHTML = '';
  addLog('↺ Reset complete.');
});

/** ⬇ Download button */
btnDownload.addEventListener('click', downloadAllImages);

// ── Message listener from content.js ──────────────────────────────────────

chrome.runtime.onMessage.addListener((msg) => {
  switch (msg.type) {

    case 'PROGRESS':
      setProgress(msg.current, msg.total);
      if (msg.log) addLog(msg.log);
      break;

    case 'IMAGE_COLLECTED':
      imageUrls.push(msg.url);
      updateImageBadge();
      addLog(`🖼 Image ${imageUrls.length} collected`, 'success');
      break;

    case 'DONE':
      setStatus('done');
      isRunning = false;
      resetButtons();
      addLog(`✅ Done! Total ${imageUrls.length} images collected`, 'success');
      setProgress(imageUrls.length, imageUrls.length);
      break;

    case 'ERROR':
      setStatus('error');
      isRunning = false;
      resetButtons();
      addLog(`❌ ${msg.message}`, 'error');
      break;

    case 'LOG':
      addLog(msg.message, msg.msgType || '');
      break;
  }
});

// ── Download all images as ZIP ─────────────────────────────────────────────

async function downloadAllImages() {
  if (imageUrls.length === 0) {
    addLog('❌ No images to download.', 'error');
    return;
  }

  btnDownload.disabled = true;
  addLog(`📦 Creating ZIP... (${imageUrls.length} images)`);

  try {
    // Dynamically load JSZip from CDN
    const JSZip = await loadJSZip();
    const zip   = new JSZip();

    for (let i = 0; i < imageUrls.length; i++) {
      const url = imageUrls[i];
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const ext  = blob.type.includes('png') ? 'png' : 'jpg';
        zip.file(`flow_image_${String(i + 1).padStart(3, '0')}.${ext}`, blob);
        addLog(`  ✓ Packing image ${i + 1}/${imageUrls.length}`);
      } catch (fetchErr) {
        addLog(`  ⚠ Image ${i + 1} fetch failed: ${fetchErr.message}`, 'error');
      }
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const zipUrl  = URL.createObjectURL(zipBlob);

    chrome.downloads.download(
      { url: zipUrl, filename: 'flow_images.zip', saveAs: false },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          addLog(`❌ Download failed: ${chrome.runtime.lastError.message}`, 'error');
        } else {
          addLog(`✅ flow_images.zip saved (ID: ${downloadId})`, 'success');
        }
        setTimeout(() => URL.revokeObjectURL(zipUrl), 5000);
      }
    );

  } catch (err) {
    addLog(`❌ ZIP creation failed: ${err.message}`, 'error');
  } finally {
    updateImageBadge();
  }
}

/** Dynamically load JSZip from CDN and return the constructor */
function loadJSZip() {
  return new Promise((resolve, reject) => {
    if (window.JSZip) { resolve(window.JSZip); return; }
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/jszip@3/dist/jszip.min.js';
    script.onload  = () => resolve(window.JSZip);
    script.onerror = () => reject(new Error('Failed to load JSZip CDN'));
    document.head.appendChild(script);
  });
}

// ── Utility ────────────────────────────────────────────────────────────────

function resetButtons() {
  btnStart.disabled = false;
  btnStop.disabled  = true;
}

// ── Init ───────────────────────────────────────────────────────────────────

(async () => {
  updatePromptCount();
  await checkFlowTab();
})();
