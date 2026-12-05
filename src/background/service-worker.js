import {
  ALARM_NAMES,
  MSG,
  STATES,
  STORAGE_KEY,
} from "../shared/constants.js";
import {
  completeAutoSend,
  completeManualSend,
  formatBadgeText,
  handleLimitHit,
  isActiveCountdown,
  markSending,
  normalizeState,
  pauseCountdown,
  resetCountdown5h,
  resolveAutoPrompt,
  shouldFireCountdown,
  startCountdown,
  updateSettings,
} from "./timer.js";

const CLAUDE_URL_PATTERN = "https://claude.ai/*";

const BADGE_COLORS = {
  [STATES.COUNTDOWN]: "#D97706",
  [STATES.LIMIT_HIT]: "#EF4444",
  [STATES.SENDING]: "#3B82F6",
  [STATES.PAUSED]: "#475569",
  [STATES.IDLE]: "#475569",
};

let stateQueue = Promise.resolve();

function withStateLock(fn) {
  const next = stateQueue.then(fn, fn);
  stateQueue = next.catch(() => {});
  return next;
}

async function loadState() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return normalizeState(result?.[STORAGE_KEY]);
}

async function saveState(state) {
  const normalized = normalizeState(state);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  await syncAlarmsAndBadge(normalized);
  return normalized;
}

async function updateBadge(state) {
  try {
    const text = formatBadgeText(state);
    const color = BADGE_COLORS[state.status] || "#475569";
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
  } catch {
    // Ignore badge errors if action API is unavailable in a test context.
  }
}

async function syncAlarmsAndBadge(state) {
  await updateBadge(state);

  if (isActiveCountdown(state) && typeof state.targetEndTime === "number") {
    const now = Date.now();
    const when = Math.max(now + 250, state.targetEndTime);
    await chrome.alarms.create(ALARM_NAMES.COUNTDOWN_END, { when });
    await chrome.alarms.create(ALARM_NAMES.BADGE_TICK, { periodInMinutes: 1 });
  } else {
    await chrome.alarms.clear(ALARM_NAMES.COUNTDOWN_END);
    await chrome.alarms.clear(ALARM_NAMES.BADGE_TICK);
  }
}

async function findClaudeTab(preferredTabId = null) {
  const tabs = await chrome.tabs.query({ url: CLAUDE_URL_PATTERN });
  if (!tabs || tabs.length === 0) {
    return null;
  }

  let focusedWindowId = null;
  try {
    const win = await chrome.windows.getLastFocused();
    focusedWindowId = win?.id ?? null;
  } catch {
    focusedWindowId = null;
  }

  const scored = [...tabs].sort((a, b) => {
    const aFocusedActive = a.active && a.windowId === focusedWindowId ? 1 : 0;
    const bFocusedActive = b.active && b.windowId === focusedWindowId ? 1 : 0;
    if (aFocusedActive !== bFocusedActive) {
      return bFocusedActive - aFocusedActive;
    }

    const aActive = a.active ? 1 : 0;
    const bActive = b.active ? 1 : 0;
    if (aActive !== bActive) {
      return bActive - aActive;
    }

    const aPreferred = preferredTabId != null && a.id === preferredTabId ? 1 : 0;
    const bPreferred = preferredTabId != null && b.id === preferredTabId ? 1 : 0;
    if (aPreferred !== bPreferred) {
      return bPreferred - aPreferred;
    }

    const aAccessed = typeof a.lastAccessed === "number" ? a.lastAccessed : 0;
    const bAccessed = typeof b.lastAccessed === "number" ? b.lastAccessed : 0;
    if (aAccessed !== bAccessed) {
      return bAccessed - aAccessed;
    }

    return (b.id || 0) - (a.id || 0);
  });

  return scored[0] || null;
}

async function ensureContentScriptAndSend(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (err) {
    // Tab may have been open before extension install/reload; inject scripts once and retry.
    try {
      await chrome.scripting.insertCSS({
        target: { tabId },
        files: ["src/content/custom-button.css"],
      });
    } catch {
      // Non-fatal if CSS injection fails or already present.
    }

    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["src/content/claude-selectors.js", "src/content/claude-bridge.js"],
    });

    return await chrome.tabs.sendMessage(tabId, payload);
  }
}

async function sendPromptToClaudeTab(text, preferredTabId = null) {
  const tab = await findClaudeTab(preferredTabId);
  if (!tab || typeof tab.id !== "number") {
    return {
      ok: false,
      claudeTabId: null,
      error: "No open claude.ai tab found. Open https://claude.ai first.",
    };
  }

  try {
    const response = await ensureContentScriptAndSend(tab.id, {
      type: MSG.TYPE_AND_SEND,
      text,
    });

    if (response && response.ok) {
      return { ok: true, claudeTabId: tab.id, error: null };
    }

    return {
      ok: false,
      claudeTabId: tab.id,
      error: response?.error || "Claude tab failed to send prompt",
    };
  } catch (err) {
    return {
      ok: false,
      claudeTabId: tab.id,
      error: err?.message || "Could not reach Claude tab content script",
    };
  }
}

async function checkClaudeTabStatus(preferredTabId = null) {
  const tab = await findClaudeTab(preferredTabId);
  if (!tab || typeof tab.id !== "number") {
    return {
      connected: false,
      tabId: null,
      url: null,
      title: null,
      hasInput: false,
      isStreaming: false,
      limitDetected: false,
    };
  }

  try {
    const info = await ensureContentScriptAndSend(tab.id, {
      type: MSG.CHECK_CLAUDE_TAB,
    });
    return {
      connected: Boolean(info?.ok ?? true),
      tabId: tab.id,
      url: tab.url || null,
      title: tab.title || null,
      hasInput: Boolean(info?.hasInput),
      isStreaming: Boolean(info?.isStreaming),
      limitDetected: Boolean(info?.limitDetected),
    };
  } catch {
    return {
      connected: false,
      tabId: tab.id,
      url: tab.url || null,
      title: tab.title || null,
      hasInput: false,
      isStreaming: false,
      limitDetected: false,
    };
  }
}

async function executeCountdownSend() {
  let promptText = "";
  let preferredTabId = null;

  const prepared = await withStateLock(async () => {
    const current = await loadState();
    if (!shouldFireCountdown(current, Date.now())) {
      return null;
    }
    promptText = resolveAutoPrompt(current);
    preferredTabId = current.claudeTabId;
    const sendingState = markSending(current);
    await saveState(sendingState);
    return sendingState;
  });

  if (!prepared) {
    return null;
  }

  const sendResult = await sendPromptToClaudeTab(promptText, preferredTabId);

  return await withStateLock(async () => {
    const latest = await loadState();
    // Preserve a concurrent LIMIT_HIT reset if the content script detected a limit mid-send.
    if (latest.status === STATES.LIMIT_HIT) {
      return { ok: sendResult.ok, state: latest, error: sendResult.error };
    }
    const next = completeAutoSend(latest, {
      ok: sendResult.ok,
      text: promptText,
      error: sendResult.error,
      claudeTabId: sendResult.claudeTabId,
      now: Date.now(),
    });
    const saved = await saveState(next);
    return { ok: sendResult.ok, state: saved, error: sendResult.error };
  });
}

async function initializeExtension() {
  await withStateLock(async () => {
    const existing = await chrome.storage.local.get(STORAGE_KEY);
    const state = normalizeState(existing?.[STORAGE_KEY]);
    await saveState(state);
  });

  const current = await loadState();
  if (shouldFireCountdown(current, Date.now())) {
    await executeCountdownSend();
  }
}

chrome.runtime.onInstalled.addListener(() => {
  initializeExtension().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  initializeExtension().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === ALARM_NAMES.COUNTDOWN_END) {
    executeCountdownSend().catch(() => {});
    return;
  }

  if (alarm?.name === ALARM_NAMES.BADGE_TICK) {
    (async () => {
      const state = await loadState();
      if (shouldFireCountdown(state, Date.now())) {
        await executeCountdownSend();
      } else {
        await updateBadge(state);
      }
    })().catch(() => {});
  }
});

async function handleMessage(message, sender) {
  if (!message || typeof message.type !== "string") {
    return { ok: false, error: "Invalid message" };
  }

  switch (message.type) {
    case MSG.GET_STATE: {
      const state = await loadState();
      const claudeTab = await checkClaudeTabStatus(state.claudeTabId);
      if (claudeTab.tabId !== state.claudeTabId) {
        const updated = await withStateLock(async () => {
          const latest = await loadState();
          return saveState({ ...latest, claudeTabId: claudeTab.tabId });
        });
        return { ok: true, state: updated, claudeTab };
      }
      return { ok: true, state, claudeTab };
    }

    case MSG.START: {
      const state = await withStateLock(async () => {
        const current = await loadState();
        return saveState(startCountdown(current, Date.now()));
      });
      return { ok: true, state };
    }

    case MSG.PAUSE: {
      const state = await withStateLock(async () => {
        const current = await loadState();
        return saveState(pauseCountdown(current, Date.now()));
      });
      return { ok: true, state };
    }

    case MSG.RESET_5H: {
      const state = await withStateLock(async () => {
        const current = await loadState();
        return saveState(
          resetCountdown5h(current, Date.now(), {
            autoStart: message.autoStart ?? true,
          })
        );
      });
      return { ok: true, state };
    }

    case MSG.UPDATE_SETTINGS: {
      const patch = message.settings || message.patch || message;
      const state = await withStateLock(async () => {
        const current = await loadState();
        return saveState(updateSettings(current, patch, Date.now()));
      });
      return { ok: true, state };
    }

    case MSG.LIMIT_HIT: {
      const senderTabId = sender?.tab?.id ?? null;
      const state = await withStateLock(async () => {
        const current = await loadState();
        const next = handleLimitHit(current, Date.now(), {
          resetAt: message.resetAt ?? null,
        });
        if (senderTabId != null) {
          next.claudeTabId = senderTabId;
        }
        return saveState(next);
      });
      return { ok: true, state };
    }

    case MSG.SEND_NOW: {
      const current = await loadState();
      const text =
        typeof message.text === "string" && message.text.trim().length > 0
          ? message.text.trim()
          : resolveAutoPrompt(current);
      const preferredTabId = sender?.tab?.id ?? current.claudeTabId;
      const sendResult = await sendPromptToClaudeTab(text, preferredTabId);

      const state = await withStateLock(async () => {
        const latest = await loadState();
        const next = completeManualSend(latest, {
          ok: sendResult.ok,
          text,
          error: sendResult.error,
          claudeTabId: sendResult.claudeTabId,
          now: Date.now(),
        });
        return saveState(next);
      });

      return { ok: sendResult.ok, state, error: sendResult.error };
    }

    case MSG.SEND_CUSTOM: {
      const current = await loadState();
      const rawText =
        typeof message.text === "string" ? message.text : current.customInstruction;
      const text = typeof rawText === "string" ? rawText.trim() : "";

      if (!text) {
        return {
          ok: false,
          state: current,
          error: "Custom instruction cannot be empty.",
        };
      }

      const preferredTabId = sender?.tab?.id ?? current.claudeTabId;
      const sendResult = await sendPromptToClaudeTab(text, preferredTabId);

      const state = await withStateLock(async () => {
        let latest = await loadState();
        if (message.save === true) {
          latest = updateSettings(latest, { customInstruction: text }, Date.now());
        }
        const next = completeManualSend(latest, {
          ok: sendResult.ok,
          text,
          error: sendResult.error,
          claudeTabId: sendResult.claudeTabId,
          now: Date.now(),
        });
        return saveState(next);
      });

      return { ok: sendResult.ok, state, error: sendResult.error };
    }

    case MSG.CHECK_CLAUDE_TAB: {
      const current = await loadState();
      const claudeTab = await checkClaudeTabStatus(current.claudeTabId);
      return { ok: true, ...claudeTab };
    }

    default:
      return { ok: false, error: `Unknown message type: ${message.type}` };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((res) => sendResponse(res))
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err?.message || "Unexpected service worker error",
      });
    });
  return true;
});
