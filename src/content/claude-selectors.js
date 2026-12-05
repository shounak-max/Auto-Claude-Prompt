/**
 * Heuristic DOM selectors and limit-detection patterns for https://claude.ai/*.
 *
 * NOTE: These selectors and text patterns are heuristic defaults pending live
 * DOM verification via BrowserOS neo on an active claude.ai session.
 *
 * Loaded by Chrome MV3 as a classic content script (no ES module import/export)
 * and exported via CommonJS when running under Node for unit tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ACPSelectors = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Heuristic defaults pending live verification via BrowserOS neo.
  const PROMPT_INPUT_SELECTORS = [
    'div.ProseMirror[contenteditable="true"]',
    '[data-testid="chat-input"]',
    'div[contenteditable="true"][role="textbox"]',
    'fieldset div[contenteditable="true"]',
    'div[contenteditable="true"][aria-label*="Claude" i]',
    'div[contenteditable="true"][aria-label*="Write" i]',
    'div[contenteditable="true"]',
    'textarea[data-testid="chat-input"]',
    'textarea[placeholder*="Claude" i]',
    'textarea'
  ];

  // Heuristic defaults pending live verification via BrowserOS neo.
  const SEND_BUTTON_SELECTORS = [
    'button[data-testid="send-button"]',
    'button[aria-label*="Send message" i]',
    'button[aria-label*="Send" i]',
    'fieldset button[type="submit"]',
    'form button[type="submit"]',
    'button[title*="Send" i]'
  ];

  // Heuristic defaults pending live verification via BrowserOS neo.
  const STOP_STREAMING_SELECTORS = [
    'button[data-testid="stop-button"]',
    'button[aria-label*="Stop generating" i]',
    'button[aria-label*="Stop response" i]',
    'button[aria-label*="Stop" i]',
    'button[title*="Stop" i]',
    '[data-is-streaming="true"]'
  ];

  const MAX_RESET_DURATION_MS = 24 * 60 * 60 * 1000;

  // Heuristic defaults pending live verification via BrowserOS neo.
  const LIMIT_BANNER_SELECTORS = [
    '[role="alert"]',
    '[role="status"]',
    '[role="dialog"]',
    '[data-testid*="limit" i]',
    '[data-testid*="rate" i]',
    '[data-testid*="banner" i]',
    '[data-testid*="toast" i]',
    '[data-testid*="error" i]',
    '.toast',
    '[class*="banner" i]',
    '[class*="alert" i]',
    '[class*="notice" i]',
    '[class*="warning" i]',
    'div:has(> a[href*="11647753"])',
    'p:has(> a[href*="11647753"])',
    'div:has(> a[href*="support.claude.com"])',
    'p:has(> a[href*="support.claude.com"])',
    'a[href*="11647753"]',
    'a[href*="support.claude.com"]',
    'fieldset',
    'form'
  ];

  const MESSAGE_CONTAINER_SELECTOR = [
    '[data-testid*="user-message" i]',
    '[data-testid*="assistant-message" i]',
    '[data-testid*="chat-message" i]',
    '.font-claude-message',
    '.font-user-message'
  ].join(', ');

  // Heuristic defaults pending live verification via BrowserOS neo.
  const LIMIT_PATTERNS = [
    {
      id: 'usage_or_5h_limit',
      reason: 'Usage or 5-hour limit message detected',
      regex: /\b(?:message|usage|rate|session|chat|weekly|daily|5[\s-]?hour|five[\s-]?hour)\s+limits?(?:\s+(?:reached|exceeded|hit))?\b/i
    },
    {
      id: 'limit_reached',
      reason: 'Limit reached message detected',
      regex: /\blimit\s+(?:reached|exceeded|hit)\b/i
    },
    {
      id: 'five_hour_window',
      reason: '5-hour usage window notice detected',
      regex: /\b(?:5[\s-]?hour|five[\s-]?hour)\s+(?:limit|cap|quota|window|reset)\b/i
    },
    {
      id: 'reached_your_limit',
      reason: 'Reached usage limit message detected',
      regex: /\b(?:reached|hit|exceeded)\s+(?:your|the)\s+(?:[a-z0-9-]+\s+){0,2}limits?\b/i
    },
    {
      id: 'resets_at_time',
      reason: 'Limit reset time notice detected',
      regex: /\b(?:(?:limit|usage|quota|messages?)\s+)?(?:resets?|returns?|available(?:\s+again)?|back)\s+(?:at|in)\s+(?:\d{1,2}(?::\d{2})?\s*(?:AM|PM|UTC|GMT|[a-z]{2,4})?|\d+\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?))\b/i
    },
    {
      id: 'try_again_later_limit',
      reason: 'Rate limit cooldown notice detected',
      regex: /\b(?:out\s+of\s+(?:free\s+)?messages|0\s+messages?\s+(?:left|remaining)|too\s+many\s+requests)\b/i
    },
    {
      id: 'upgrade_on_limit',
      reason: 'Upgrade prompt triggered by usage limit detected',
      regex: /\bupgrade\s+to\s+(?:claude\s+)?(?:pro|max|team|enterprise)\b.{0,100}\b(?:limits?|more\s+messages|higher\s+usage|continue)\b/i
    }
  ];

  /**
   * Checks whether an element is visible without failing on lightweight mock DOMs.
   * @param {Element|null|undefined} el
   * @returns {boolean}
   */
  function isElementVisible(el) {
    if (!el) return false;
    if (el.hidden === true) return false;

    if (typeof el.getAttribute === 'function') {
      if (el.getAttribute('aria-hidden') === 'true') return false;
      if (el.getAttribute('hidden') !== null) return false;
    }

    if (el.style) {
      if (el.style.display === 'none' || el.style.visibility === 'hidden' || el.style.opacity === '0') {
        return false;
      }
    }

    if (typeof globalThis !== 'undefined' && typeof globalThis.getComputedStyle === 'function') {
      try {
        const style = globalThis.getComputedStyle(el);
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
          return false;
        }
      } catch (_err) {
        // Ignore non-DOM element errors in test environments.
      }
    }

    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && rect.width === 0 && rect.height === 0) {
          return false;
        }
      } catch (_err) {
        // Ignore if mock element does not support layout measurement.
      }
    }

    return true;
  }

  /**
   * Returns true if the element belongs to Auto Claude Prompt's own injected UI.
   * @param {Element|null|undefined} el
   * @returns {boolean}
   */
  function isOwnExtensionElement(el) {
    if (!el) return false;
    if (typeof el.closest === 'function') {
      return Boolean(el.closest('[data-acp-ui], #acp-root'));
    }
    return Boolean(el.id === 'acp-root');
  }

  /**
   * Finds the first visible element matching an ordered list of selectors.
   * @param {Document|Element|null|undefined} doc
   * @param {string[]} selectors
   * @returns {Element|null}
   */
  function queryFirstVisible(doc, selectors) {
    if (!doc || typeof doc.querySelectorAll !== 'function' || !Array.isArray(selectors)) {
      return null;
    }

    for (let i = 0; i < selectors.length; i++) {
      const selector = selectors[i];
      let matches = [];
      try {
        matches = doc.querySelectorAll(selector);
      } catch (_err) {
        continue;
      }
      for (let j = 0; j < matches.length; j++) {
        const el = matches[j];
        if (!isOwnExtensionElement(el) && isElementVisible(el)) {
          return el;
        }
      }
    }
    return null;
  }

  /**
   * Finds the Claude prompt editor element.
   * @param {Document|null|undefined} doc
   * @returns {Element|null}
   */
  function findPromptInput(doc) {
    return queryFirstVisible(doc, PROMPT_INPUT_SELECTORS);
  }

  /**
   * Finds the Claude send button element.
   * @param {Document|null|undefined} doc
   * @returns {Element|null}
   */
  function findSendButton(doc) {
    return queryFirstVisible(doc, SEND_BUTTON_SELECTORS);
  }

  /**
   * Checks whether Claude is currently streaming/generating a response.
   * @param {Document|null|undefined} doc
   * @returns {boolean}
   */
  function isStreaming(doc) {
    return Boolean(queryFirstVisible(doc, STOP_STREAMING_SELECTORS));
  }

  const RESET_CLOCK_REGEX =
    /\b(?:until|resets?\s+at|returns?\s+at|available(?:\s+again)?\s+at|back\s+at|come\s+back\s+at|try\s+again\s+at)\s+(\d{1,2}(?::\d{2})?\s*(?:AM|PM)|\d{1,2}:\d{2})\b/i;

  /**
   * Parses a local reset clock time from a Claude limit notice (e.g. "until 5:10 AM",
   * "resets at 6 AM", "returns at 6:00 PM", "available at 17:30", "back at 5:10 AM").
   * Rolls forward +1 day in local time if today's occurrence is <= `now`.
   *
   * @param {string} text
   * @param {number} [now]
   * @returns {{ resetAt: number, matchedTimeText: string, durationMs: number }|null}
   */
  function parseLimitResetTime(text, now) {
    if (typeof text !== 'string') return null;
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) return null;

    const phraseMatch = normalized.match(RESET_CLOCK_REGEX);
    if (!phraseMatch || !phraseMatch[1]) {
      return null;
    }

    const matchedTimeText = phraseMatch[1].trim();
    const partsMatch = matchedTimeText.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (!partsMatch) {
      return null;
    }

    let hour = Number(partsMatch[1]);
    const minute = partsMatch[2] !== undefined ? Number(partsMatch[2]) : 0;
    const meridiem = partsMatch[3] ? partsMatch[3].toUpperCase() : null;

    if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) {
      return null;
    }

    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      if (meridiem === 'AM') {
        hour = hour === 12 ? 0 : hour;
      } else {
        hour = hour === 12 ? 12 : hour + 12;
      }
    } else {
      if (partsMatch[2] === undefined || hour < 0 || hour > 23) {
        return null;
      }
    }

    const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
    const candidate = new Date(nowMs);
    candidate.setHours(hour, minute, 0, 0);
    if (candidate.getTime() <= nowMs) {
      candidate.setDate(candidate.getDate() + 1);
    }

    const resetAt = candidate.getTime();
    const durationMs = resetAt - nowMs;
    if (!(durationMs > 0 && durationMs <= MAX_RESET_DURATION_MS)) {
      return null;
    }

    return {
      resetAt: resetAt,
      matchedTimeText: matchedTimeText,
      durationMs: durationMs
    };
  }

  /**
   * Pure text matcher for Claude rate-limit and 5-hour usage limit notices.
   * @param {string} text
   * @param {number} [now]
   * @returns {{ detected: boolean, reason: string|null, patternId: string|null, match: string|null, resetAt: number|null, matchedTimeText: string|null, resetDurationMs: number|null }}
   */
  function detectLimitInText(text, now) {
    if (typeof text !== 'string') {
      return {
        detected: false,
        reason: null,
        patternId: null,
        match: null,
        resetAt: null,
        matchedTimeText: null,
        resetDurationMs: null
      };
    }

    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return {
        detected: false,
        reason: null,
        patternId: null,
        match: null,
        resetAt: null,
        matchedTimeText: null,
        resetDurationMs: null
      };
    }

    for (let i = 0; i < LIMIT_PATTERNS.length; i++) {
      const entry = LIMIT_PATTERNS[i];
      const match = normalized.match(entry.regex);
      if (match) {
        const parsedReset = parseLimitResetTime(normalized, now);
        return {
          detected: true,
          reason: entry.reason,
          patternId: entry.id,
          match: match[0],
          resetAt: parsedReset ? parsedReset.resetAt : null,
          matchedTimeText: parsedReset ? parsedReset.matchedTimeText : null,
          resetDurationMs: parsedReset ? parsedReset.durationMs : null
        };
      }
    }

    return {
      detected: false,
      reason: null,
      patternId: null,
      match: null,
      resetAt: null,
      matchedTimeText: null,
      resetDurationMs: null
    };
  }

  /**
   * Checks whether an element is inside a chat message bubble rather than a UI banner.
   * @param {Element} el
   * @returns {boolean}
   */
  function isInsideChatMessage(el) {
    if (!el || typeof el.closest !== 'function') return false;
    try {
      return Boolean(el.closest(MESSAGE_CONTAINER_SELECTOR));
    } catch (_err) {
      return false;
    }
  }

  function tryMatchLimitElement(el, now) {
    if (!el || isOwnExtensionElement(el) || !isElementVisible(el)) {
      return null;
    }

    const isExplicitAlert =
      typeof el.getAttribute === 'function' &&
      (el.getAttribute('role') === 'alert' ||
        /limit|rate|banner|toast/i.test(el.getAttribute('data-testid') || ''));

    if (!isExplicitAlert && isInsideChatMessage(el)) {
      return null;
    }

    const rawText = typeof el.textContent === 'string' ? el.textContent : '';
    const text = rawText.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 600) {
      return null;
    }

    const detection = detectLimitInText(text, now);
    if (!detection.detected) {
      return null;
    }

    return {
      detected: true,
      element: el,
      reason: detection.reason,
      patternId: detection.patternId,
      text: text,
      matchedText: detection.match,
      resetAt: detection.resetAt,
      matchedTimeText: detection.matchedTimeText,
      resetDurationMs: detection.resetDurationMs
    };
  }

  /**
   * Scans the DOM for visible Claude rate-limit or 5-hour usage banners.
   * @param {Document|null|undefined} doc
   * @param {number} [now]
   */
  function findLimitBanner(doc, now) {
    if (!doc || typeof doc.querySelectorAll !== 'function') {
      return null;
    }

    const seen = new Set();

    for (let i = 0; i < LIMIT_BANNER_SELECTORS.length; i++) {
      const selector = LIMIT_BANNER_SELECTORS[i];
      let nodes = [];
      try {
        nodes = doc.querySelectorAll(selector);
      } catch (_err) {
        continue;
      }

      const isLinkSelector = selector.indexOf('a[href') === 0;

      for (let j = 0; j < nodes.length; j++) {
        const el = nodes[j];
        if (!el || seen.has(el)) continue;
        seen.add(el);

        const directMatch = tryMatchLimitElement(el, now);
        if (directMatch) {
          return directMatch;
        }

        // For help-article links (e.g. a[href*="11647753"]), the full limit notice
        // lives on an enclosing container element around the link.
        const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
        if (isLinkSelector || tag === 'A') {
          let ancestor = el.parentElement || el.parentNode || null;
          let depth = 0;
          while (ancestor && depth < 3) {
            const ancestorTag =
              typeof ancestor.tagName === 'string' ? ancestor.tagName.toUpperCase() : '';
            if (ancestorTag === 'BODY' || ancestorTag === 'HTML') {
              break;
            }
            if (!seen.has(ancestor)) {
              seen.add(ancestor);
              const ancestorMatch = tryMatchLimitElement(ancestor, now);
              if (ancestorMatch) {
                return ancestorMatch;
              }
            }
            ancestor = ancestor.parentElement || ancestor.parentNode || null;
            depth += 1;
          }
        }
      }
    }

    return null;
  }

  return {
    PROMPT_INPUT_SELECTORS: PROMPT_INPUT_SELECTORS,
    SEND_BUTTON_SELECTORS: SEND_BUTTON_SELECTORS,
    STOP_STREAMING_SELECTORS: STOP_STREAMING_SELECTORS,
    LIMIT_BANNER_SELECTORS: LIMIT_BANNER_SELECTORS,
    LIMIT_PATTERNS: LIMIT_PATTERNS,
    isElementVisible: isElementVisible,
    queryFirstVisible: queryFirstVisible,
    findPromptInput: findPromptInput,
    findSendButton: findSendButton,
    isStreaming: isStreaming,
    parseLimitResetTime: parseLimitResetTime,
    detectLimitInText: detectLimitInText,
    findLimitBanner: findLimitBanner
  };
});
