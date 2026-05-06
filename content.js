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
      await waitForImageGeneration(waitTime);

      sendProgress(i, prompts.length, `[${i + 1}/${prompts.length}] Collecting image...`);
      const url = await collectImage();

      collectedImages.push(url);
      sendImageCollected(url);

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
 * Uses the React native setter trick to bypass synthetic events.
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
    // ── Slate.js injection ───────────────────────────────────────────────
    // DO NOT use document.execCommand('insertText'). It mutates the DOM directly,
    // placing text inside the `data-slate-zero-width` placeholder node, but
    // Slate's internal React state ignores it, leaving the Generate button disabled.
    // Instead, we MUST simulate the events Slate listens to (paste / beforeinput).

    // Step 1: Activate editor and focus
    el.click();
    el.focus();
    await sleep(200);

    // Step 2: Simulate a native Paste event. Slate's React onPaste handler
    // intercepts this, reads the DataTransfer, and securely updates its state.
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true
    });
    el.dispatchEvent(pasteEvent);
    sendLog('Slate: paste event dispatched');
    await sleep(200);

    // Step 3: Check if Slate updated the DOM properly (zero-width node should be gone
    // or text should be inside a data-slate-string node).
    if (!el.innerHTML.includes('data-slate-string="true"')) {
      sendLog('Slate: paste failed, trying beforeinput event fallback');
      
      // Fallback: Simulate typing via beforeinput (React 17+ native event for inputs)
      const beforeInputEvent = new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: text,
        bubbles: true,
        cancelable: true
      });
      el.dispatchEvent(beforeInputEvent);

      // And a standard input event just in case
      el.dispatchEvent(new InputEvent('input', {
        inputType: 'insertText',
        data: text,
        bubbles: true,
      }));
    }
  }

  // Final reconciliation delay
  await sleep(500);
}


// ── clickGenerateButton ────────────────────────────────────────────────────

/**
 * Find and click the Generate / Submit button in Google Flow.
 *
 * Strategy:
 *  1. Find the prompt textarea
 *  2. Walk up the DOM to find its form/container
 *  3. Look for the nearest enabled button in that container
 *  4. Fallback: send Enter keypress on the textarea (most prompt UIs accept this)
 */
async function clickGenerateButton() {
  // Wait up to 2 seconds for the generate button to become enabled
  // (Slate updates the button state after it processes the input)
  const generateBtn = await waitForGenerateButton(2000);

  if (generateBtn) {
    sendLog('Clicked generate button (arrow_forward)');
    generateBtn.click();
    await sleep(500);
    return;
  }

  // Fallback: find arrow_forward button even if disabled, and click it anyway
  const allBtns = Array.from(document.querySelectorAll('button'));
  const anyArrow = allBtns.find(btn => {
    if (!btn.offsetParent) return false;
    const iconEl = btn.querySelector('i');
    return iconEl && iconEl.textContent.trim() === 'arrow_forward';
  });
  if (anyArrow) {
    sendLog('Found generate button (might be disabled) -> trying click');
    anyArrow.click();
    await sleep(500);
    return;
  }

  // Last resort: Enter key on the prompt element
  const inputEl = findPromptElement();
  if (inputEl) {
    sendLog('Enter 키 fallback');
    inputEl.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true, key: 'Enter', code: 'Enter', keyCode: 13,
    }));
    await sleep(500);
    return;
  }

  throw new Error('Generate button not found.');
}

/**
 * Wait up to `timeoutMs` for the arrow_forward generate button to be enabled.
 */
function waitForGenerateButton(timeoutMs) {
  return new Promise(resolve => {
    const deadline = Date.now() + timeoutMs;

    function check() {
      const btns = Array.from(document.querySelectorAll('button'));
      const btn = btns.find(b => {
        if (b.disabled || !b.offsetParent) return false;
        const icon = b.querySelector('i');
        return icon && icon.textContent.trim() === 'arrow_forward';
      });
      if (btn) { resolve(btn); return; }
      if (Date.now() >= deadline) { resolve(null); return; }
      setTimeout(check, 100);
    }
    check();
  });
}



/**
 * Return the prompt textarea/contenteditable element if present.
 */
function findPromptElement() {
  // Priority 1: Slate.js editor (Google Flow uses Slate)
  const slateEl = document.querySelector('[data-slate-editor="true"]');
  if (slateEl && slateEl.offsetParent) {
    sendLog('입력창 발견: Slate.js 에디터');
    return slateEl;
  }

  // Priority 2: All rendered textarea / contenteditable elements
  const candidates = Array.from(document.querySelectorAll(
    'textarea, input[type="text"], [contenteditable="true"], [contenteditable=""]'
  )).filter(el => {
    if (!el.offsetParent) return false;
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
function findNearbySubmitButton(inputEl) {
  // Walk up max 6 levels
  let node = inputEl;
  for (let depth = 0; depth < 6; depth++) {
    node = node.parentElement;
    if (!node || node === document.body) break;

    let buttons;
    try {
      buttons = Array.from(node.querySelectorAll('button'));
    } catch (_) { continue; }

    // Filter out disabled buttons and destructive buttons (delete/close icons)
    const candidates = buttons.filter(btn => {
      if (btn.disabled) return false;
      const label = (btn.getAttribute('aria-label') || '').toLowerCase();
      const text  = (btn.innerText || '').toLowerCase();
      // Exclude buttons that are clearly navigation/delete/close
      const excluded = ['delete', 'close', 'edit', '삭제', '닫기', '수정', 'cancel', '취소', 'new project', '새 프로젝트'];
      if (excluded.some(x => label.includes(x) || text.includes(x))) return false;
      return true;
    });

    if (candidates.length === 1) {
      // Only one eligible button in this container — very likely the submit
      return candidates[0];
    }

    if (candidates.length > 1) {
      // Prefer a button with a send/arrow icon text (material icons)
      const iconNames = ['send', 'arrow_forward', 'play_arrow', 'chevron_right', 'east', 'publish', 'start'];
      const iconBtn = candidates.find(btn => {
        const iconEl = btn.querySelector('i');
        return iconEl && iconNames.some(name => iconEl.textContent?.trim() === name);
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
