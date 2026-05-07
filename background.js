/**
 * background.js — Flow Image Automator
 * Service worker that handles:
 *  1. Side panel behavior
 *  2. CDP (Chrome DevTools Protocol) trusted click/key/text simulation
 */

'use strict';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => console.error(error));

// ── CDP Trusted Input ──────────────────────────────────────────────────────
// Uses chrome.debugger to dispatch Input events at the browser level.
// These events have isTrusted: true and cannot be blocked by web apps.

/** Detach debugger from a tab (ignore errors) */
function detachDebugger(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.debugger.detach({ tabId }, () => {
        // Ignore errors (e.g., "not attached")
        if (chrome.runtime.lastError) { /* ignore */ }
        resolve();
      });
    } catch (e) {
      resolve();
    }
  });
}

/** Attach debugger to a tab (handles stale sessions) */
async function ensureAttached(tabId) {
  if (!tabId) {
    throw new Error('Invalid tabId: ' + tabId);
  }

  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      if (chrome.runtime.lastError) {
        const errMsg = chrome.runtime.lastError.message;
        if (errMsg.includes('Already attached')) {
          // Our extension is already attached — good
          resolve(true);
        } else if (errMsg.includes('Another debugger')) {
          // Stale session from previous service worker lifecycle — detach and retry
          console.log('Stale debugger detected, detaching and retrying...');
          detachDebugger(tabId).then(() => {
            // Retry after detach
            setTimeout(() => {
              chrome.debugger.attach({ tabId }, '1.3', () => {
                if (chrome.runtime.lastError) {
                  const retryErr = chrome.runtime.lastError.message;
                  if (retryErr.includes('Already attached')) {
                    resolve(true);
                  } else {
                    reject(new Error('Debugger retry failed: ' + retryErr));
                  }
                } else {
                  console.log('Debugger re-attached to tab', tabId);
                  resolve(true);
                }
              });
            }, 200);
          });
        } else {
          reject(new Error('Debugger attach failed: ' + errMsg));
        }
      } else {
        console.log('Debugger attached to tab', tabId);
        resolve(true);
      }
    });
  });
}

/** Send a CDP command */
function cdpSend(tabId, method, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

const delay = (ms) => new Promise(r => setTimeout(r, ms));

/** Perform a trusted mouse click at (x, y) viewport coordinates */
async function trustedClick(tabId, x, y) {
  const attached = await ensureAttached(tabId);
  if (!attached) throw new Error('Could not attach debugger');

  await cdpSend(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x, y,
    button: 'left',
    clickCount: 1,
  });

  await delay(50);

  await cdpSend(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x, y,
    button: 'left',
    clickCount: 1,
  });
}

/** Perform a trusted Enter key press */
async function trustedEnter(tabId) {
  const attached = await ensureAttached(tabId);
  if (!attached) throw new Error('Could not attach debugger');

  await cdpSend(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });

  await delay(30);

  await cdpSend(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
}

/** Perform trusted Select All (Ctrl+A / Cmd+A) */
async function trustedSelectAll(tabId) {
  const attached = await ensureAttached(tabId);
  if (!attached) throw new Error('Could not attach debugger');

  // Ctrl+A (works on both Mac and Windows for web pages)
  await cdpSend(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
    modifiers: 2, // Ctrl modifier (2 = Ctrl)
  });

  await delay(30);

  await cdpSend(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
    modifiers: 2,
  });
}

/** Perform trusted Backspace */
async function trustedBackspace(tabId) {
  const attached = await ensureAttached(tabId);
  if (!attached) throw new Error('Could not attach debugger');

  await cdpSend(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8,
  });

  await delay(30);

  await cdpSend(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8,
  });
}

/** Insert text as if typed by user (trusted) */
async function trustedInsertText(tabId, text) {
  const attached = await ensureAttached(tabId);
  if (!attached) throw new Error('Could not attach debugger');

  await cdpSend(tabId, 'Input.insertText', { text });
}

/**
 * Full trusted text injection sequence:
 *  1. Click the editor at (x, y) to focus it
 *  2. Select All (Ctrl+A) to select existing content
 *  3. Backspace to delete selection
 *  4. Insert new text via Input.insertText
 */
async function trustedTypeText(tabId, x, y, text) {
  const attached = await ensureAttached(tabId);
  if (!attached) throw new Error('Could not attach debugger');

  // Click to focus the editor
  await trustedClick(tabId, x, y);
  await delay(200);

  // Select all existing text
  await trustedSelectAll(tabId);
  await delay(100);

  // Delete selected text
  await trustedBackspace(tabId);
  await delay(100);

  // Insert new text
  await trustedInsertText(tabId, text);
}

// ── Message listener ───────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Content scripts always have sender.tab; side panel / popup do not.
  // Prefer sender.tab.id (auto-populated by Chrome) over msg.tabId.
  const tabId = sender?.tab?.id || msg.tabId;

  const cdpActions = ['TRUSTED_CLICK', 'TRUSTED_ENTER', 'TRUSTED_TYPE', 'TRUSTED_SELECT_ALL', 'TRUSTED_BACKSPACE', 'DETACH_DEBUGGER'];
  if (!tabId && cdpActions.includes(msg.action)) {
    console.error('No tabId available. sender:', sender, 'msg:', msg);
    sendResponse({ ok: false, error: 'No tab ID available' });
    return true;
  }

  if (msg.action === 'TRUSTED_CLICK') {
    trustedClick(tabId, msg.x, msg.y)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.action === 'TRUSTED_ENTER') {
    trustedEnter(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.action === 'TRUSTED_TYPE') {
    trustedTypeText(tabId, msg.x, msg.y, msg.text)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.action === 'TRUSTED_SELECT_ALL') {
    trustedSelectAll(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.action === 'TRUSTED_BACKSPACE') {
    trustedBackspace(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.action === 'DETACH_DEBUGGER') {
    try {
      chrome.debugger.detach({ tabId }, () => {
        sendResponse({ ok: true });
      });
    } catch (e) {
      sendResponse({ ok: false });
    }
    return true;
  }
});
