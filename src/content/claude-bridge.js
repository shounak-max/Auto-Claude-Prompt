/**
 * Content script bridge for https://claude.ai/*.
 *
 * Responsibilities:
 *  - Listen for ACP_TYPE_AND_SEND and ACP_CHECK_CLAUDE_TAB from the service worker.
 *  - Watch for Claude 5-hour / rate-limit banners (debounced MutationObserver +
 *    lightweight interval) and emit ACP_LIMIT_HIT once per limit occurrence.
 *  - Render a toggleable, unobtrusive floating Custom Instruction button & popover.
 *
 * Loaded as a classic MV3 content script after src/content/claude-selectors.js.
 */
(function (root, factory) {
  const selectors =
    (root && root.ACPSelectors) ||
    (typeof require === 'function' ? require('./claude-selectors.js') : null);
  const api = factory(selectors);
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ACPBridge = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (selectors) {
  'use strict';

  // Mirrored from src/shared/constants.js (MV3 content scripts run as classic scripts).
  const STORAGE_KEY = 'acp_state';
  const MSG = Object.freeze({
    GET_STATE: 'ACP_GET_STATE',
    UPDATE_SETTINGS: 'ACP_UPDATE_SETTINGS',
    SEND_CUSTOM: 'ACP_SEND_CUSTOM',
    TYPE_AND_SEND: 'ACP_TYPE_AND_SEND',
    LIMIT_HIT: 'ACP_LIMIT_HIT',
    CHECK_CLAUDE_TAB: 'ACP_CHECK_CLAUDE_TAB'
  });

  const SEND_POLL_TIMEOUT_MS = 1500;
  const SEND_POLL_INTERVAL_MS = 50;
  const LIMIT_DEBOUNCE_MS = 400;
  const LIMIT_INTERVAL_MS = 5000;

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function safeSendMessage(payload) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        const maybePromise = chrome.runtime.sendMessage(payload);
        if (maybePromise && typeof maybePromise.catch === 'function') {
          return maybePromise.catch(function () {
            return null;
          });
        }
        return Promise.resolve(maybePromise);
      }
    } catch (_err) {
      // Ignore invalidated extension context errors after extension reload.
    }
    return Promise.resolve(null);
  }

  /**
   * Dispatches standard input/change events so React and ProseMirror pick up edits.
   * @param {Element} el
   * @param {string} text
   * @param {boolean} includeBeforeInput
   */
  function dispatchInputEvents(el, text, includeBeforeInput) {
    if (includeBeforeInput) {
      try {
        el.dispatchEvent(
          new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertText',
            data: text
          })
        );
      } catch (_err) {
        // Ignore environments without InputEvent constructor.
      }
    }

    try {
      el.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: false,
          inputType: 'insertText',
          data: text
        })
      );
    } catch (_err) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /**
   * Moves the DOM selection caret to the end of `el`.
   * @param {Element} el
   * @param {Document} doc
   */
  function placeCaretAtEnd(el, doc) {
    const win = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
    if (!win || typeof win.getSelection !== 'function' || typeof doc.createRange !== 'function') {
      return;
    }
    try {
      const range = doc.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const selection = win.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
    } catch (_err) {
      // Ignore selection errors in headless/mock DOMs.
    }
  }

  /**
   * Replaces the contents of a Claude prompt editor (ProseMirror, contenteditable, or textarea).
   * @param {Element} el
   * @param {string} text
   * @param {Document} [doc]
   */
  function setEditorText(el, text, doc) {
    const targetDoc = doc || (el && el.ownerDocument) || document;
    if (typeof el.focus === 'function') {
      el.focus();
    }

    const tagName = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tagName === 'TEXTAREA' || tagName === 'INPUT') {
      const proto =
        tagName === 'TEXTAREA' && typeof HTMLTextAreaElement !== 'undefined'
          ? HTMLTextAreaElement.prototype
          : typeof HTMLInputElement !== 'undefined'
            ? HTMLInputElement.prototype
            : null;
      const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
      if (descriptor && typeof descriptor.set === 'function') {
        descriptor.set.call(el, text);
      } else {
        el.value = text;
      }
      dispatchInputEvents(el, text, false);
      return;
    }

    // Contenteditable / ProseMirror path.
    const win = (targetDoc && targetDoc.defaultView) || (typeof window !== 'undefined' ? window : null);
    if (win && typeof win.getSelection === 'function' && typeof targetDoc.createRange === 'function') {
      try {
        const range = targetDoc.createRange();
        range.selectNodeContents(el);
        const selection = win.getSelection();
        if (selection) {
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } catch (_err) {
        // Ignore selection errors.
      }
    }

    let insertedViaExecCommand = false;
    if (typeof targetDoc.execCommand === 'function') {
      try {
        targetDoc.execCommand('selectAll', false, null);
        targetDoc.execCommand('delete', false, null);
        const ok = targetDoc.execCommand('insertText', false, text);
        const normalizedCurrent = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const normalizedExpected = text.replace(/\s+/g, ' ').trim();
        if (ok && normalizedCurrent === normalizedExpected) {
          insertedViaExecCommand = true;
        }
      } catch (_err) {
        insertedViaExecCommand = false;
      }
    }

    if (!insertedViaExecCommand) {
      while (el.firstChild) {
        el.removeChild(el.firstChild);
      }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const p = targetDoc.createElement('p');
        if (lines[i].length === 0) {
          p.appendChild(targetDoc.createElement('br'));
        } else {
          p.textContent = lines[i];
        }
        el.appendChild(p);
      }
      placeCaretAtEnd(el, targetDoc);
      dispatchInputEvents(el, text, true);
    } else {
      placeCaretAtEnd(el, targetDoc);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function isButtonEnabled(btn) {
    if (!btn) return false;
    if (btn.disabled === true) return false;
    if (typeof btn.getAttribute === 'function' && btn.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    return true;
  }

  /**
   * Waits briefly for Claude's Send button to appear and become enabled after typing.
   * @param {Document} doc
   * @param {number} [timeoutMs]
   * @param {number} [intervalMs]
   * @returns {Promise<{ button: Element|null, disabledFound: boolean }>}
   */
  async function waitForEnabledSendButton(doc, timeoutMs, intervalMs) {
    const maxWait = typeof timeoutMs === 'number' ? timeoutMs : SEND_POLL_TIMEOUT_MS;
    const step = typeof intervalMs === 'number' ? intervalMs : SEND_POLL_INTERVAL_MS;
    const deadline = Date.now() + maxWait;
    let disabledFound = false;

    while (Date.now() <= deadline) {
      const btn = selectors ? selectors.findSendButton(doc) : null;
      if (btn) {
        if (isButtonEnabled(btn)) {
          return { button: btn, disabledFound: false };
        }
        disabledFound = true;
      }
      if (Date.now() >= deadline) break;
      await sleep(step);
    }

    return { button: null, disabledFound: disabledFound };
  }

  function dispatchEnterKey(el) {
    const eventInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    };
    try {
      el.dispatchEvent(new KeyboardEvent('keydown', eventInit));
      el.dispatchEvent(new KeyboardEvent('keypress', eventInit));
      el.dispatchEvent(new KeyboardEvent('keyup', eventInit));
    } catch (_err) {
      el.dispatchEvent(new Event('keydown', { bubbles: true, cancelable: true }));
    }
  }

  /**
   * Types `text` into the Claude prompt editor and submits it.
   * @param {string} text
   * @param {Document} [doc]
   * @returns {Promise<{ ok: boolean, error?: string, method?: string, limitDetected?: boolean }>}
   */
  async function typeAndSend(text, doc) {
    const targetDoc = doc || document;
    if (typeof text !== 'string' || text.trim().length === 0) {
      return { ok: false, error: 'Prompt text must be a non-empty string' };
    }

    const inputEl = selectors ? selectors.findPromptInput(targetDoc) : null;
    if (!inputEl) {
      const banner = selectors ? selectors.findLimitBanner(targetDoc) : null;
      if (banner) {
        return {
          ok: false,
          error: 'Claude usage limit reached: ' + banner.text,
          limitDetected: true
        };
      }
      return { ok: false, error: 'Claude prompt input not found on page' };
    }

    setEditorText(inputEl, text, targetDoc);

    const result = await waitForEnabledSendButton(targetDoc, SEND_POLL_TIMEOUT_MS, SEND_POLL_INTERVAL_MS);
    if (result.button) {
      result.button.click();
      return { ok: true, method: 'button' };
    }

    if (result.disabledFound) {
      const banner = selectors ? selectors.findLimitBanner(targetDoc) : null;
      if (banner) {
        return {
          ok: false,
          error: 'Claude usage limit reached: ' + banner.text,
          limitDetected: true
        };
      }
      return { ok: false, error: 'Claude send button remained disabled' };
    }

    // Fallback when no send button selector matches.
    dispatchEnterKey(inputEl);
    await sleep(100);
    return { ok: true, method: 'enter_fallback' };
  }

  /**
   * Inspects the current claude.ai page state for the popup and service worker.
   * @param {Document} [doc]
   */
  function checkClaudeTab(doc) {
    const targetDoc = doc || document;
    const hasInput = Boolean(selectors && selectors.findPromptInput(targetDoc));
    const streaming = Boolean(selectors && selectors.isStreaming(targetDoc));
    const banner = selectors ? selectors.findLimitBanner(targetDoc) : null;
    return {
      ok: true,
      hasInput: hasInput,
      isStreaming: streaming,
      limitDetected: Boolean(banner),
      limitReason: banner ? banner.reason : null
    };
  }

  /**
   * Creates a debounced limit-banner watcher that reports ACP_LIMIT_HIT once per banner.
   * @param {Document} doc
   * @param {(payload: { type: string, reason: string, text: string }) => void} onLimitHit
   */
  function createLimitWatcher(doc, onLimitHit) {
    let activeLimit = false;
    let lastSignature = null;
    let debounceTimer = null;
    let intervalId = null;
    let observer = null;

    function evaluateNow() {
      const banner = selectors ? selectors.findLimitBanner(doc) : null;
      if (!banner) {
        activeLimit = false;
        lastSignature = null;
        return;
      }

      const signature = (banner.patternId || 'limit') + ':' + (banner.resetAt != null ? banner.resetAt : '');
      if (activeLimit && signature === lastSignature) {
        return;
      }

      activeLimit = true;
      lastSignature = signature;
      onLimitHit({
        type: MSG.LIMIT_HIT,
        reason: banner.reason,
        text: banner.text,
        matchedText: banner.matchedText || banner.text,
        resetAt: banner.resetAt != null ? banner.resetAt : null,
        matchedTimeText: banner.matchedTimeText != null ? banner.matchedTimeText : null
      });
    }

    function scheduleCheck() {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(function () {
        debounceTimer = null;
        evaluateNow();
      }, LIMIT_DEBOUNCE_MS);
    }

    function start() {
      evaluateNow();
      const target = (doc && (doc.body || doc.documentElement)) || null;
      if (target && typeof MutationObserver === 'function') {
        observer = new MutationObserver(scheduleCheck);
        observer.observe(target, {
          childList: true,
          subtree: true,
          characterData: true
        });
      }
      intervalId = setInterval(evaluateNow, LIMIT_INTERVAL_MS);
    }

    function stop() {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    }

    return {
      start: start,
      stop: stop,
      evaluateNow: evaluateNow
    };
  }

  /**
   * Injects and manages the floating Custom Instruction button and popover on claude.ai.
   */
  function initCustomButtonUI(doc) {
    const targetDoc = doc || document;
    if (!targetDoc || targetDoc.getElementById('acp-root')) {
      return null;
    }

    let showPageButton = true;
    let savedInstruction = '';
    let isOpen = false;
    let statusTimer = null;

    const rootEl = targetDoc.createElement('div');
    rootEl.id = 'acp-root';
    rootEl.className = 'acp-root';
    rootEl.setAttribute('data-acp-ui', 'true');

    // Popover
    const popoverEl = targetDoc.createElement('div');
    popoverEl.className = 'acp-popover';
    popoverEl.setAttribute('role', 'dialog');
    popoverEl.setAttribute('aria-label', 'Custom Instruction');

    const headerEl = targetDoc.createElement('div');
    headerEl.className = 'acp-popover-header';

    const titleEl = targetDoc.createElement('h3');
    titleEl.className = 'acp-popover-title';
    const titleDot = targetDoc.createElement('span');
    titleDot.className = 'acp-fab-dot';
    titleEl.appendChild(titleDot);
    titleEl.appendChild(targetDoc.createTextNode('Custom Instruction'));

    const closeBtn = targetDoc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'acp-close-btn';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '\u00d7';

    headerEl.appendChild(titleEl);
    headerEl.appendChild(closeBtn);

    const textareaEl = targetDoc.createElement('textarea');
    textareaEl.className = 'acp-textarea';
    textareaEl.placeholder = 'Write a custom instruction to send to Claude...';
    textareaEl.setAttribute('aria-label', 'Custom instruction text');

    const actionsEl = targetDoc.createElement('div');
    actionsEl.className = 'acp-actions';

    const sendBtn = targetDoc.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'acp-btn acp-btn-primary';
    sendBtn.textContent = 'Send Custom Instruction';

    const saveBtn = targetDoc.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'acp-btn acp-btn-secondary';
    saveBtn.textContent = 'Save';

    actionsEl.appendChild(sendBtn);
    actionsEl.appendChild(saveBtn);

    const savedRowEl = targetDoc.createElement('div');
    savedRowEl.className = 'acp-saved-row';

    const savedPreviewEl = targetDoc.createElement('span');
    savedPreviewEl.className = 'acp-saved-preview';
    savedPreviewEl.textContent = 'Saved: (none)';

    const sendSavedBtn = targetDoc.createElement('button');
    sendSavedBtn.type = 'button';
    sendSavedBtn.className = 'acp-btn acp-btn-secondary';
    sendSavedBtn.textContent = 'Send Saved';
    sendSavedBtn.disabled = true;

    savedRowEl.appendChild(savedPreviewEl);
    savedRowEl.appendChild(sendSavedBtn);

    const statusEl = targetDoc.createElement('div');
    statusEl.className = 'acp-status';
    statusEl.setAttribute('aria-live', 'polite');

    popoverEl.appendChild(headerEl);
    popoverEl.appendChild(textareaEl);
    popoverEl.appendChild(actionsEl);
    popoverEl.appendChild(savedRowEl);
    popoverEl.appendChild(statusEl);

    // Floating pill
    const pillGroupEl = targetDoc.createElement('div');
    pillGroupEl.className = 'acp-pill-group';

    const fabBtn = targetDoc.createElement('button');
    fabBtn.type = 'button';
    fabBtn.className = 'acp-fab';
    fabBtn.setAttribute('aria-expanded', 'false');
    const fabDot = targetDoc.createElement('span');
    fabDot.className = 'acp-fab-dot';
    fabBtn.appendChild(fabDot);
    fabBtn.appendChild(targetDoc.createTextNode('Custom Prompt'));

    const quickSendBtn = targetDoc.createElement('button');
    quickSendBtn.type = 'button';
    quickSendBtn.className = 'acp-quick-send';
    quickSendBtn.textContent = 'Send Saved';
    quickSendBtn.disabled = true;

    pillGroupEl.appendChild(fabBtn);
    pillGroupEl.appendChild(quickSendBtn);

    rootEl.appendChild(popoverEl);
    rootEl.appendChild(pillGroupEl);

    function setStatus(message, tone) {
      if (statusTimer !== null) {
        clearTimeout(statusTimer);
        statusTimer = null;
      }
      statusEl.textContent = message || '';
      statusEl.className = 'acp-status' + (tone ? ' acp-status-' + tone : '');
      if (message) {
        statusTimer = setTimeout(function () {
          statusEl.textContent = '';
          statusEl.className = 'acp-status';
        }, 3500);
      }
    }

    function setOpen(nextOpen) {
      isOpen = Boolean(nextOpen);
      if (isOpen) {
        popoverEl.classList.add('acp-open');
        fabBtn.setAttribute('aria-expanded', 'true');
        if (!textareaEl.value && savedInstruction) {
          textareaEl.value = savedInstruction;
        }
        textareaEl.focus();
      } else {
        popoverEl.classList.remove('acp-open');
        fabBtn.setAttribute('aria-expanded', 'false');
      }
    }

    function applyState(state) {
      if (!state || typeof state !== 'object') return;
      if (typeof state.showPageButton === 'boolean') {
        showPageButton = state.showPageButton;
      }
      if (typeof state.customInstruction === 'string') {
        savedInstruction = state.customInstruction;
      }

      if (showPageButton) {
        rootEl.classList.remove('acp-hidden');
      } else {
        rootEl.classList.add('acp-hidden');
        setOpen(false);
      }

      const trimmedSaved = savedInstruction.trim();
      const hasSaved = trimmedSaved.length > 0;
      sendSavedBtn.disabled = !hasSaved;
      quickSendBtn.disabled = !hasSaved;

      if (hasSaved) {
        const preview = trimmedSaved.length > 36 ? trimmedSaved.slice(0, 36) + '...' : trimmedSaved;
        savedPreviewEl.textContent = 'Saved: ' + preview;
        savedPreviewEl.title = savedInstruction;
        quickSendBtn.title = '1-Click Send: ' + preview;
        quickSendBtn.classList.remove('acp-hidden');
      } else {
        savedPreviewEl.textContent = 'Saved: (none)';
        savedPreviewEl.title = '';
        quickSendBtn.title = 'Save a custom instruction first';
        quickSendBtn.classList.add('acp-hidden');
      }
    }

    async function persistCustomInstruction(instruction) {
      savedInstruction = instruction;
      applyState({ showPageButton: showPageButton, customInstruction: instruction });
      await safeSendMessage({
        type: MSG.UPDATE_SETTINGS,
        settings: { customInstruction: instruction }
      });
    }

    async function handleSendText(text, saveAfter) {
      const trimmed = typeof text === 'string' ? text.trim() : '';
      if (!trimmed) {
        setOpen(true);
        setStatus('Enter a custom instruction first.', 'warn');
        return;
      }

      sendBtn.disabled = true;
      quickSendBtn.disabled = true;
      sendSavedBtn.disabled = true;
      setStatus('Sending...', '');

      try {
        if (saveAfter) {
          await persistCustomInstruction(text);
        }
        const res = await typeAndSend(text, targetDoc);
        if (res && res.ok) {
          setStatus('Sent to Claude.', 'ok');
        } else {
          setOpen(true);
          setStatus((res && res.error) || 'Failed to send.', 'error');
        }
      } catch (err) {
        setOpen(true);
        setStatus(err && err.message ? err.message : 'Unexpected send error.', 'error');
      } finally {
        sendBtn.disabled = false;
        applyState({ showPageButton: showPageButton, customInstruction: savedInstruction });
      }
    }

    fabBtn.addEventListener('click', function () {
      setOpen(!isOpen);
    });

    closeBtn.addEventListener('click', function () {
      setOpen(false);
    });

    sendBtn.addEventListener('click', function () {
      handleSendText(textareaEl.value, true);
    });

    saveBtn.addEventListener('click', async function () {
      const val = textareaEl.value;
      await persistCustomInstruction(val);
      setStatus(val.trim() ? 'Saved custom instruction.' : 'Cleared saved instruction.', 'ok');
    });

    sendSavedBtn.addEventListener('click', function () {
      handleSendText(savedInstruction, false);
    });

    quickSendBtn.addEventListener('click', function () {
      handleSendText(savedInstruction, false);
    });

    textareaEl.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        handleSendText(textareaEl.value, true);
      } else if (event.key === 'Escape') {
        setOpen(false);
      }
    });

    targetDoc.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && isOpen) {
        setOpen(false);
      }
    });

    targetDoc.addEventListener('click', function (event) {
      if (isOpen && event.target && !rootEl.contains(event.target)) {
        setOpen(false);
      }
    });

    const mountTarget = targetDoc.body || targetDoc.documentElement;
    if (mountTarget) {
      mountTarget.appendChild(rootEl);
    }

    // Load initial state from storage and listen for updates from popup/background.
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      try {
        chrome.storage.local.get(STORAGE_KEY, function (items) {
          if (items && items[STORAGE_KEY]) {
            applyState(items[STORAGE_KEY]);
          } else {
            applyState({ showPageButton: true, customInstruction: '' });
          }
        });
      } catch (_err) {
        applyState({ showPageButton: true, customInstruction: '' });
      }

      if (chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function') {
        chrome.storage.onChanged.addListener(function (changes, areaName) {
          if (areaName === 'local' && changes && changes[STORAGE_KEY] && changes[STORAGE_KEY].newValue) {
            applyState(changes[STORAGE_KEY].newValue);
          }
        });
      }
    } else {
      applyState({ showPageButton: true, customInstruction: '' });
    }

    return {
      root: rootEl,
      applyState: applyState,
      setOpen: setOpen
    };
  }

  function bootstrap() {
    if (typeof document === 'undefined' || typeof chrome === 'undefined' || !chrome.runtime) {
      return;
    }
    if (typeof globalThis !== 'undefined') {
      if (globalThis.__acpBridgeBootstrapped) {
        return;
      }
      globalThis.__acpBridgeBootstrapped = true;
    }

    if (chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
      chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
        if (!message || typeof message.type !== 'string') {
          return false;
        }

        if (message.type === MSG.CHECK_CLAUDE_TAB) {
          sendResponse(checkClaudeTab(document));
          return false;
        }

        if (message.type === MSG.TYPE_AND_SEND) {
          typeAndSend(message.text, document)
            .then(function (result) {
              sendResponse(result);
            })
            .catch(function (err) {
              sendResponse({
                ok: false,
                error: err && err.message ? err.message : 'Failed to type and send'
              });
            });
          return true;
        }

        return false;
      });
    }

    const startFeatures = function () {
      const watcher = createLimitWatcher(document, function (payload) {
        safeSendMessage(payload);
      });
      watcher.start();
      initCustomButtonUI(document);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startFeatures, { once: true });
    } else {
      startFeatures();
    }
  }

  bootstrap();

  return {
    MSG: MSG,
    STORAGE_KEY: STORAGE_KEY,
    setEditorText: setEditorText,
    waitForEnabledSendButton: waitForEnabledSendButton,
    typeAndSend: typeAndSend,
    checkClaudeTab: checkClaudeTab,
    createLimitWatcher: createLimitWatcher,
    initCustomButtonUI: initCustomButtonUI
  };
});
