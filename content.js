/**
 * content.js — Flow Image Automator
 * Injected into https://labs.google/fx/tools/flow*
 * Handles the core automation loop: inject prompt → click generate → wait → collect image.
 *
 * NOTE: Google Flow uses React, so we bypass synthetic event handling
 * via the native HTMLTextAreaElement setter technique.
 */

'use strict';

// ── State ──────────────────────────────────────────────────────────────────
let isRunning = false;
let shouldStop = false;
let collectedImages = [];

// ── Message handler ────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'START') {
    if (isRunning) {
      sendResponse({ ok: false, reason: 'Already running' });
      return;
    }
    // Store tabId for CDP trusted click (sent from popup.js)
    if (msg.tabId) {
      window.__flowAutomatorTabId = msg.tabId;
    }
    runAutomation(msg.prompts, msg.waitTime || 25);
    sendResponse({ ok: true });
  }

  if (msg.action === 'STOP') {
    shouldStop = true;
    sendResponse({ ok: true });
  }
});

// ── Main automation loop ───────────────────────────────────────────────────

async function runAutomation(prompts, waitTime) {
  isRunning   = true;
  shouldStop  = false;
  collectedImages = [];

  // Guard: must be inside a project page, not the listing page
  const isProjectPage = /\/tools\/flow\/project\//i.test(location.pathname);
  if (!isProjectPage) {
    sendError('Please open a project page. Click a project from the list or click "New project".');
    isRunning = false;
    return;
  }

  for (let i = 0; i < prompts.length; i++) {
    if (shouldStop) {
      sendLog('⏹ Stopped.');
      break;
    }

    try {
      sendProgress(i, prompts.length, `[${i + 1}/${prompts.length}] Entering prompt...`);
      await injectPrompt(prompts[i]);

      sendProgress(i, prompts.length, `[${i + 1}/${prompts.length}] Clicking Generate button...`);
      await clickGenerateButton();

      sendProgress(i, prompts.length, `[${i + 1}/${prompts.length}] Waiting for image generation... (max ${waitTime}s)`);
      const newImageUrl = await waitForImageGeneration(waitTime);

      sendProgress(i, prompts.length, `[${i + 1}/${prompts.length}] Collecting image...`);
      // Prefer the URL from MutationObserver; fall back to DOM scan
      const url = newImageUrl || await collectImage();

      if (!collectedImages.includes(url)) {
        collectedImages.push(url);
        sendImageCollected(url);
      } else {
        sendLog('⚠ Duplicate image skipped (same URL as previous)');
      }

      // Cool-down before next prompt
      await sleep(1500);

    } catch (err) {
      sendError(`[${i + 1}/${prompts.length}] Error: ${err.message}`);
      // Continue with next prompt instead of stopping entirely
      await sleep(2000);
    }
  }

  isRunning = false;
  sendDone();
}

// ── injectPrompt ──────────────────────────────────────────────────────────

/**
 * Inject text into the Flow prompt input field.
 * Uses ClipboardEvent paste for Slate.js (which correctly updates Slate's
 * internal React state), and native setter for textarea/input elements.
 * NOTE: CDP is NOT used here because Input.insertText only updates the DOM,
 * not Slate's internal state, causing "enter a prompt" errors.
 */
async function injectPrompt(text) {
  const el = findPromptElement();
  if (!el) throw new Error('Prompt input field not found. Check selectors.');

  sendLog(`Found input field: <${el.tagName}> slate=${el.dataset.slateEditor || 'no'}`);

  // Step 1: click + focus the editor
  el.click();
  el.focus();
  await sleep(200);

  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    // React native setter bypass for textarea/input
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    nativeSetter.call(el, text);
    el.dispatchEvent(new Event('input',  { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));

  } else {
    // ── Slate.js injection via paste event ─────────────────────────────
    // Slate's onPaste handler reads the DataTransfer and updates its
    // internal state correctly, unlike CDP Input.insertText.
    el.click();
    el.focus();
    await sleep(200);

    // Clear existing content via CDP Select All + Backspace (trusted)
    await clearEditorViaCDP();
    await sleep(300);

    // Re-focus after clearing
    el.click();
    el.focus();
    await sleep(200);

    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    el.dispatchEvent(pasteEvent);
    sendLog('Slate: paste event dispatched');
    await sleep(300);

    // Verify Slate accepted the paste
    if (!el.innerHTML.includes('data-slate-string="true"')) {
      sendLog('Slate: paste may have failed, trying beforeinput fallback');
      el.dispatchEvent(new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: text,
        bubbles: true,
        cancelable: true,
        composed: true,
      }));
      el.dispatchEvent(new InputEvent('input', {
        inputType: 'insertText',
        data: text,
        bubbles: true,
        composed: true,
      }));
    }
  }

  // Wait for Slate to reconcile
  await sleep(500);
}

/**
 * Clear the Slate editor content using CDP Ctrl+A + Backspace.
 * This ensures the editor is empty before injecting new text.
 */
async function clearEditorViaCDP() {
  return new Promise((resolve) => {
    // Select All
    chrome.runtime.sendMessage({ action: 'TRUSTED_SELECT_ALL' }, () => {
      setTimeout(() => {
        // Backspace to delete selected text
        chrome.runtime.sendMessage({ action: 'TRUSTED_BACKSPACE' }, () => {
          resolve();
        });
      }, 100);
    });
  });
}


// ── clickGenerateButton ────────────────────────────────────────────────────

/**
 * Send a trusted click via CDP (Chrome DevTools Protocol).
 * The background service worker uses chrome.debugger to dispatch
 * Input.dispatchMouseEvent, which produces isTrusted: true events.
 */
async function trustedClickViaBackground(element) {
  const rect = element.getBoundingClientRect();
  const x = Math.round(rect.left + rect.width / 2);
  const y = Math.round(rect.top + rect.height / 2);

  sendLog(`Sending trusted CDP click at (${x}, ${y})`);

  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { action: 'TRUSTED_CLICK', tabId: getCurrentTabId(), x, y },
      (response) => {
        if (chrome.runtime.lastError) {
          sendLog('CDP click message error: ' + chrome.runtime.lastError.message);
          resolve(false);
        } else if (response && response.ok) {
          sendLog('CDP trusted click dispatched successfully');
          resolve(true);
        } else {
          sendLog('CDP click failed: ' + (response?.error || 'unknown'));
          resolve(false);
        }
      }
    );
  });
}

/**
 * Send a trusted Enter key via CDP.
 */
async function trustedEnterViaBackground() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { action: 'TRUSTED_ENTER', tabId: getCurrentTabId() },
      (response) => {
        if (chrome.runtime.lastError) {
          resolve(false);
        } else {
          resolve(response && response.ok);
        }
      }
    );
  });
}

/** Get the current tab ID by asking the background */
function getCurrentTabId() {
  // Content scripts don't have direct access to tab ID,
  // but we stored it from the START message
  return window.__flowAutomatorTabId || 0;
}

/**
 * Find and click the Generate / Submit button in Google Flow.
 * Uses CDP for trusted (isTrusted: true) clicks.
 */
async function clickGenerateButton() {
  const inputEl = findPromptElement();
  const generateBtn = await waitForGenerateButton(2000, inputEl);

  if (!generateBtn) {
    throw new Error('Generate button not found.');
  }

  sendLog('Attempting trusted CDP click on generate button...');

  // Primary: CDP trusted click
  const success = await trustedClickViaBackground(generateBtn);

  if (!success) {
    // Fallback: try Enter key via CDP
    sendLog('CDP click failed, trying trusted Enter key...');
    if (inputEl) {
      inputEl.focus();
      await sleep(100);
    }
    const enterOk = await trustedEnterViaBackground();
    if (!enterOk) {
      // Last resort: plain DOM click (unlikely to work but try anyway)
      sendLog('CDP Enter failed, trying plain DOM click fallback');
      generateBtn.click();
    }
  }

  await sleep(500);
}

/**
 * Wait up to `timeoutMs` for the generate button to be enabled.
 */
function waitForGenerateButton(timeoutMs, inputEl) {
  return new Promise(resolve => {
    const deadline = Date.now() + timeoutMs;

    function check() {
      if (inputEl) {
        const btn = findNearbySubmitButton(inputEl, false);
        if (btn) {
          resolve(btn);
          return;
        }
      }
      
      // Global fallback if findNearby fails completely
      const allBtns = Array.from(document.querySelectorAll('button, [role="button"]'));
      const btn = allBtns.find(b => {
        if (b.disabled || b.getAttribute('aria-disabled') === 'true' || !isVisible(b)) return false;
        const icon = b.querySelector('i, span');
        // Match the provided DOM snippet: <span style="...">만들기</span> or <i ...>arrow_forward</i>
        const txt = (icon?.textContent || b.textContent || '').trim();
        return ['arrow_forward', 'send', 'start', 'auto_awesome', '만들기', 'create'].some(k => txt.includes(k));
      });
      
      if (btn) {
        resolve(btn);
        return;
      }

      if (Date.now() >= deadline) { resolve(null); return; }
      setTimeout(check, 100);
    }
    check();
  });
}



/**
 * Return the prompt textarea/contenteditable element if present.
 */
function isVisible(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findPromptElement() {
  // Priority 1: Slate.js editor (Google Flow uses Slate)
  const slateEl = document.querySelector('[data-slate-editor="true"]');
  if (slateEl && isVisible(slateEl)) {
    sendLog('입력창 발견: Slate.js 에디터');
    return slateEl;
  }

  // Priority 2: All rendered textarea / contenteditable elements
  const candidates = Array.from(document.querySelectorAll(
    'textarea, input[type="text"], [contenteditable="true"], [contenteditable=""]'
  )).filter(el => {
    if (!isVisible(el)) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 80 && rect.height > 10;
  });

  if (!candidates.length) return null;

  // Return the bottom-most visible element (prompt bar is always at the bottom)
  candidates.sort((a, b) =>
    b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom
  );

  return candidates[0];
}



/**
 * Given a prompt input element, walk up the DOM to find the
 * closest sibling or ancestor button that looks like a submit button.
 * Flow's UI typically places the send button right next to the textarea.
 */
function findNearbySubmitButton(inputEl, includeDisabled = false) {
  // Walk up max 10 levels
  let node = inputEl;
  for (let depth = 0; depth < 10; depth++) {
    node = node.parentElement;
    if (!node || node === document.body) break;

    let buttons;
    try {
      buttons = Array.from(node.querySelectorAll('button, [role="button"]'));
    } catch (_) { continue; }

    // Filter out destructive buttons (delete/close icons) and disabled buttons if requested
    const candidates = buttons.filter(btn => {
      if (!isVisible(btn)) return false;
      if (!includeDisabled && (btn.disabled || btn.getAttribute('aria-disabled') === 'true')) return false;
      
      const label = (btn.getAttribute('aria-label') || '').toLowerCase();
      const text  = (btn.innerText || '').toLowerCase();
      // Exclude buttons that are clearly navigation/delete/close
      const excluded = ['delete', 'close', 'edit', '삭제', '닫기', '수정', 'cancel', '취소', 'new project', '새 프로젝트', 'clear'];
      if (excluded.some(x => label.includes(x) || text.includes(x))) return false;
      return true;
    });

    if (candidates.length === 1) {
      // Only one eligible button in this container — very likely the submit
      return candidates[0];
    }

    if (candidates.length > 1) {
      // Prefer a button with a send/arrow icon text (material icons)
      const iconNames = ['send', 'arrow_forward', 'play_arrow', 'chevron_right', 'east', 'publish', 'start', 'auto_awesome'];
      const iconBtn = candidates.find(btn => {
        const iconEl = btn.querySelector('i, span, svg');
        return iconEl && (
          iconNames.some(name => iconEl.textContent?.trim() === name || (iconEl.innerHTML && iconEl.innerHTML.includes(name)))
        );
      });
      if (iconBtn) return iconBtn;

      // Prefer the last button in the row (submit buttons are typically rightmost)
      return candidates[candidates.length - 1];
    }
  }
  return null;
}

// ── waitForImageGeneration ────────────────────────────────────────────────

/**
 * Wait for a new image to appear in the DOM using MutationObserver.
 * Resolves with the image src URL or rejects on timeout.
 */
function waitForImageGeneration(waitTimeSeconds) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + waitTimeSeconds * 1000;

    const timeout = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timeout: image not generated within ${waitTimeSeconds}s`));
    }, waitTimeSeconds * 1000);

    // Snapshot existing images so we detect truly NEW ones
    const existingImgs = new Set(
      Array.from(document.querySelectorAll('img')).map(img => img.src)
    );

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!node || node.nodeType !== 1) continue;

          // Check if the added node itself is an img
          const imgs = node.nodeName === 'IMG'
            ? [node]
            : Array.from(node.querySelectorAll ? node.querySelectorAll('img') : []);

          for (const img of imgs) {
            const src = img.src || '';
            if (!existingImgs.has(src) && isGeneratedImage(src)) {
              clearTimeout(timeout);
              observer.disconnect();
              resolve(src);
              return;
            }
          }
        }

        // Also check attribute changes on existing imgs (src swap)
        if (mutation.type === 'attributes' && mutation.target.nodeName === 'IMG') {
          const img = mutation.target;
          const src = img.src || '';
          if (!existingImgs.has(src) && isGeneratedImage(src)) {
            clearTimeout(timeout);
            observer.disconnect();
            resolve(src);
            return;
          }
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  });
}

/** Determine if an img src looks like a generated image */
function isGeneratedImage(src) {
  if (!src || src.startsWith('data:') ) return false;
  return (
    src.includes('/fx/api/') ||
    src.includes('media.getMediaUrlRedirect') ||
    src.includes('googleusercontent.com') ||
    src.includes('usercontent.google') ||
    src.startsWith('blob:') ||
    src.includes('generated') ||
    src.includes('image/') ||
    /\.(jpg|jpeg|png|webp)(\?|$)/i.test(src)
  );
}

// ── collectImage ──────────────────────────────────────────────────────────

/**
 * After generation completes, grab the most recent generated image URL.
 */
async function collectImage() {
  await sleep(800); // let the DOM stabilise

  // 1. Prefer Flow's new internal media API URLs
  let imgs = Array.from(document.querySelectorAll('img[src*="/fx/api/"]'));
  if (!imgs.length) {
    imgs = Array.from(document.querySelectorAll('img[src*="media.getMediaUrlRedirect"]'));
  }
  
  // 2. Fallback to old googleusercontent CDN or blob URLs
  if (!imgs.length) {
    imgs = Array.from(document.querySelectorAll('img[src*="googleusercontent"], img[src^="blob:"]'));
  }
  
  // 3. Broader fallback: all visible images with meaningful size
  if (!imgs.length) {
    imgs = Array.from(document.querySelectorAll('img')).filter(img => {
      return img.naturalWidth > 100 && img.naturalHeight > 100 && img.src;
    });
  }

  if (!imgs.length) throw new Error('Generated image not found in DOM.');

  // Filter out images we've already collected
  const newImgs = imgs.filter(img => !collectedImages.includes(img.src));

  if (newImgs.length > 0) {
    // Return the first uncollected image (Google Flow prepends new images to the top)
    return newImgs[0].src;
  }

  // Fallback if all are somehow collected
  return imgs[0].src;
}

// ── Messaging helpers ─────────────────────────────────────────────────────

/**
 * Check if the extension context is still valid.
 * Returns false when the extension has been reloaded/disabled mid-run.
 */
function isContextValid() {
  try {
    // Accessing chrome.runtime.id throws if context is invalidated
    return !!(chrome.runtime && chrome.runtime.id);
  } catch (_) {
    return false;
  }
}

/** Safe sendMessage: silently drops the message if context is gone */
function safeSend(payload) {
  if (!isContextValid()) {
    // Extension was reloaded — abort the current run
    shouldStop = true;
    isRunning  = false;
    return;
  }
  try {
    chrome.runtime.sendMessage(payload).catch(() => {});
  } catch (_) {
    shouldStop = true;
    isRunning  = false;
  }
}

function sendProgress(current, total, log) {
  safeSend({ type: 'PROGRESS', current, total, log });
}

function sendImageCollected(url) {
  safeSend({ type: 'IMAGE_COLLECTED', url });
}

function sendDone() {
  safeSend({ type: 'DONE' });
}

function sendError(message) {
  safeSend({ type: 'ERROR', message });
}

function sendLog(message, msgType = '') {
  safeSend({ type: 'LOG', message, msgType });
}

// ── Utility ────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
