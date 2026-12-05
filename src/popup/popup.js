import {
  DEFAULT_CONTINUE_PROMPT,
  FIVE_HOURS_MS,
  MSG,
  STATES,
  STORAGE_KEY,
  createDefaultState,
} from "../shared/constants.js";

const PRESET_VALUES = [
  "Continue",
  "Summarize & Continue",
  "Proceed with next step",
];

const els = {
  tabBadge: document.getElementById("tabBadge"),
  tabBadgeText: document.getElementById("tabBadgeText"),
  statusPill: document.getElementById("statusPill"),
  statusPillText: document.getElementById("statusPillText"),
  nextTargetText: document.getElementById("nextTargetText"),
  countdownDisplay: document.getElementById("countdownDisplay"),
  autoModeTag: document.getElementById("autoModeTag"),
  progressBar: document.getElementById("progressBar"),
  progressFill: document.getElementById("progressFill"),
  startPauseBtn: document.getElementById("startPauseBtn"),
  resetBtn: document.getElementById("resetBtn"),
  sendNowBtn: document.getElementById("sendNowBtn"),
  customInstructionInput: document.getElementById("customInstructionInput"),
  saveIndicator: document.getElementById("saveIndicator"),
  sendCustomBtn: document.getElementById("sendCustomBtn"),
  useCustomForAutoToggle: document.getElementById("useCustomForAutoToggle"),
  showPageButtonToggle: document.getElementById("showPageButtonToggle"),
  feedbackBanner: document.getElementById("feedbackBanner"),
  feedbackText: document.getElementById("feedbackText"),
  lastSentText: document.getElementById("lastSentText"),
  limitCountText: document.getElementById("limitCountText"),
  presetChips: Array.from(document.querySelectorAll(".chip[data-preset]")),
};

let currentState = createDefaultState();
let currentTabStatus = null;
let savedCustomInstruction = "";
let hasUnsavedEdits = false;
let saveDebounceTimer = null;
let feedbackTimer = null;
let armedPreset = null;
let armResetTimer = null;
let lastObservedError = null;
let isActionBusy = false;

function formatDuration(ms) {
  const safeMs = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const totalSeconds = Math.ceil(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds]
    .map((unit) => String(unit).padStart(2, "0"))
    .join(":");
}

function formatTimeShort(ts) {
  if (typeof ts !== "number" || !Number.isFinite(ts)) {
    return "";
  }
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function formatLastSent(ts) {
  if (typeof ts !== "number" || !Number.isFinite(ts)) {
    return "Never";
  }
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  } catch {
    return "Recently";
  }
}

function isActiveCountdownStatus(status) {
  return status === STATES.COUNTDOWN || status === STATES.LIMIT_HIT;
}

function resolveCycleDurationMs(state) {
  return typeof state?.cycleDurationMs === "number" &&
    Number.isFinite(state.cycleDurationMs) &&
    state.cycleDurationMs > 0
    ? state.cycleDurationMs
    : FIVE_HOURS_MS;
}

function computeRemainingMs(state) {
  if (state.status === STATES.SENDING) {
    return 0;
  }
  if (isActiveCountdownStatus(state.status) && typeof state.targetEndTime === "number") {
    return Math.max(0, state.targetEndTime - Date.now());
  }
  const cycleDuration = resolveCycleDurationMs(state);
  if (typeof state.remainingMs === "number" && Number.isFinite(state.remainingMs)) {
    return Math.max(0, Math.min(cycleDuration, state.remainingMs));
  }
  return cycleDuration;
}

function showFeedback(message, kind = "info", durationMs = 3500) {
  if (!message) {
    return;
  }
  if (feedbackTimer) {
    clearTimeout(feedbackTimer);
    feedbackTimer = null;
  }
  els.feedbackBanner.className = `feedback feedback-${kind}`;
  els.feedbackText.textContent = message;

  if (durationMs > 0) {
    feedbackTimer = setTimeout(() => {
      els.feedbackBanner.className = "feedback hidden";
      els.feedbackText.textContent = "";
    }, durationMs);
  }
}

function clearArmedPreset() {
  armedPreset = null;
  if (armResetTimer) {
    clearTimeout(armResetTimer);
    armResetTimer = null;
  }
  for (const chip of els.presetChips) {
    chip.classList.remove("chip-armed");
  }
}

function renderTabStatus(tabStatus) {
  if (tabStatus && tabStatus.connected) {
    els.tabBadge.className = "badge badge-connected";
    els.tabBadgeText.textContent = tabStatus.isStreaming
      ? "Connected · Generating"
      : "Connected";
    return;
  }

  if (tabStatus && tabStatus.tabId != null) {
    els.tabBadge.className = "badge badge-disconnected";
    els.tabBadgeText.textContent = "Claude tab loading";
    return;
  }

  els.tabBadge.className = "badge badge-disconnected";
  els.tabBadgeText.textContent = "No Claude tab";
}

function renderCountdown(state) {
  const remaining = computeRemainingMs(state);
  els.countdownDisplay.textContent = formatDuration(remaining);

  const cycleDuration = resolveCycleDurationMs(state);
  const elapsed = Math.max(0, Math.min(cycleDuration, cycleDuration - remaining));
  const pct = cycleDuration > 0 ? Math.round((elapsed / cycleDuration) * 100) : 0;
  els.progressFill.style.width = `${pct}%`;
  els.progressBar.setAttribute("aria-valuenow", String(pct));

  if (state.status === STATES.SENDING) {
    els.nextTargetText.textContent = "Sending prompt…";
  } else if (isActiveCountdownStatus(state.status) && typeof state.targetEndTime === "number") {
    const targetClock = formatTimeShort(state.targetEndTime);
    if (state.status === STATES.LIMIT_HIT) {
      els.nextTargetText.textContent = targetClock
        ? `Limit returns at ${targetClock}`
        : "Limit active";
    } else {
      els.nextTargetText.textContent = targetClock
        ? `Next prompt at ${targetClock}`
        : "Running";
    }
  } else if (state.status === STATES.PAUSED) {
    els.nextTargetText.textContent = "Paused";
  } else {
    els.nextTargetText.textContent = "Ready (5h cycle)";
  }
}

function renderStatusPill(status) {
  switch (status) {
    case STATES.COUNTDOWN:
      els.statusPill.className = "pill pill-countdown";
      els.statusPillText.textContent = "Counting Down";
      break;
    case STATES.LIMIT_HIT:
      els.statusPill.className = "pill pill-limit";
      els.statusPillText.textContent = "Limit Hit - 5h Reset";
      break;
    case STATES.SENDING:
      els.statusPill.className = "pill pill-sending";
      els.statusPillText.textContent = "Sending";
      break;
    case STATES.PAUSED:
      els.statusPill.className = "pill pill-paused";
      els.statusPillText.textContent = "Paused";
      break;
    default:
      els.statusPill.className = "pill pill-idle";
      els.statusPillText.textContent = "Idle";
      break;
  }
}

function renderState(nextState) {
  currentState = { ...createDefaultState(), ...(nextState || {}) };

  renderStatusPill(currentState.status);
  renderCountdown(currentState);

  const isSending = currentState.status === STATES.SENDING;
  const active = isActiveCountdownStatus(currentState.status);

  if (active) {
    els.startPauseBtn.textContent = "Pause";
  } else if (currentState.status === STATES.PAUSED) {
    els.startPauseBtn.textContent = "Resume";
  } else {
    els.startPauseBtn.textContent = "Start 5h";
  }

  els.startPauseBtn.disabled = isSending || isActionBusy;
  els.resetBtn.disabled = isSending || isActionBusy;
  els.sendNowBtn.disabled = isSending || isActionBusy;
  els.sendCustomBtn.disabled = isSending || isActionBusy;

  const hasCustomText =
    typeof currentState.customInstruction === "string" &&
    currentState.customInstruction.trim().length > 0;
  els.autoModeTag.textContent =
    currentState.useCustomForAuto && hasCustomText ? "Auto: Custom" : "Auto: Continue";

  els.useCustomForAutoToggle.checked = Boolean(currentState.useCustomForAuto);
  els.showPageButtonToggle.checked = Boolean(currentState.showPageButton);

  const incomingInstruction =
    typeof currentState.customInstruction === "string" ? currentState.customInstruction : "";
  savedCustomInstruction = incomingInstruction;

  if (!hasUnsavedEdits && els.customInstructionInput.value !== incomingInstruction) {
    els.customInstructionInput.value = incomingInstruction;
  }

  els.lastSentText.textContent = `Last sent: ${formatLastSent(currentState.lastSentAt)}`;
  els.limitCountText.textContent = `Limit resets: ${Number(currentState.limitHitCount || 0)}`;

  if (currentState.lastError && currentState.lastError !== lastObservedError) {
    lastObservedError = currentState.lastError;
    showFeedback(currentState.lastError, "error", 5000);
  } else if (!currentState.lastError) {
    lastObservedError = null;
  }
}

async function sendRuntimeMessage(payload) {
  try {
    const response = await chrome.runtime.sendMessage(payload);
    if (!response) {
      return { ok: false, error: "No response from extension background worker." };
    }
    return response;
  } catch (err) {
    return {
      ok: false,
      error: err?.message || "Failed to communicate with extension background.",
    };
  }
}

async function refreshTabStatus() {
  const res = await sendRuntimeMessage({ type: MSG.CHECK_CLAUDE_TAB });
  if (res && res.ok) {
    currentTabStatus = res;
    renderTabStatus(res);
  }
}

async function loadInitialState() {
  const res = await sendRuntimeMessage({ type: MSG.GET_STATE });
  if (res && res.ok && res.state) {
    renderState(res.state);
    if (res.claudeTab) {
      currentTabStatus = res.claudeTab;
      renderTabStatus(res.claudeTab);
    } else {
      await refreshTabStatus();
    }
    return;
  }

  // Fallback to storage directly if worker hasn't responded yet
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    if (stored && stored[STORAGE_KEY]) {
      renderState(stored[STORAGE_KEY]);
    }
  } catch {
    // Ignore storage fallback error
  }
  if (res && res.error) {
    showFeedback(res.error, "error");
  }
}

async function saveSettings(patch, quiet = true) {
  const res = await sendRuntimeMessage({
    type: MSG.UPDATE_SETTINGS,
    settings: patch,
  });

  if (res && res.ok && res.state) {
    if (Object.prototype.hasOwnProperty.call(patch, "customInstruction")) {
      hasUnsavedEdits = false;
      els.saveIndicator.textContent = "Saved";
      setTimeout(() => {
        if (!hasUnsavedEdits && els.saveIndicator.textContent === "Saved") {
          els.saveIndicator.textContent = "";
        }
      }, 1500);
    }
    renderState(res.state);
    return true;
  }

  if (!quiet && res?.error) {
    showFeedback(res.error, "error");
  }
  return false;
}

function scheduleCustomInstructionSave() {
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
  }
  els.saveIndicator.textContent = "Saving…";
  saveDebounceTimer = setTimeout(() => {
    saveDebounceTimer = null;
    saveSettings({ customInstruction: els.customInstructionInput.value }, true);
  }, 300);
}

async function flushCustomInstructionSave() {
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  if (hasUnsavedEdits) {
    await saveSettings({ customInstruction: els.customInstructionInput.value }, true);
  }
}

async function handleStartPauseClick() {
  if (isActionBusy) return;
  isActionBusy = true;
  renderState(currentState);

  const active = isActiveCountdownStatus(currentState.status);
  const type = active ? MSG.PAUSE : MSG.START;
  const res = await sendRuntimeMessage({ type });

  isActionBusy = false;
  if (res && res.ok && res.state) {
    renderState(res.state);
    showFeedback(active ? "Countdown paused." : "5-hour countdown started.", "info", 2200);
  } else {
    renderState(currentState);
    showFeedback(res?.error || "Could not update timer state.", "error");
  }
}

async function handleResetClick() {
  if (isActionBusy) return;
  isActionBusy = true;
  renderState(currentState);

  const res = await sendRuntimeMessage({ type: MSG.RESET_5H, autoStart: true });

  isActionBusy = false;
  if (res && res.ok && res.state) {
    renderState(res.state);
    showFeedback("Timer reset to 05:00:00 and running.", "info", 2500);
  } else {
    renderState(currentState);
    showFeedback(res?.error || "Could not reset timer.", "error");
  }
}

async function handleSendNowClick() {
  if (isActionBusy) return;
  await flushCustomInstructionSave();
  isActionBusy = true;
  renderState(currentState);

  const res = await sendRuntimeMessage({ type: MSG.SEND_NOW });

  isActionBusy = false;
  if (res && res.state) {
    renderState(res.state);
  } else {
    renderState(currentState);
  }

  if (res && res.ok) {
    const usedText = res.state?.lastSentText || DEFAULT_CONTINUE_PROMPT;
    showFeedback(`Sent "${usedText}" to Claude.`, "success");
    refreshTabStatus();
  } else {
    showFeedback(res?.error || "Failed to send prompt to Claude.", "error", 4500);
    refreshTabStatus();
  }
}

async function handleSendCustomClick() {
  if (isActionBusy) return;
  const text = els.customInstructionInput.value.trim();

  if (!text) {
    els.customInstructionInput.focus();
    showFeedback("Enter a custom instruction before sending.", "error", 3000);
    return;
  }

  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  hasUnsavedEdits = false;
  clearArmedPreset();

  isActionBusy = true;
  renderState(currentState);

  const res = await sendRuntimeMessage({
    type: MSG.SEND_CUSTOM,
    text,
    save: true,
  });

  isActionBusy = false;
  if (res && res.state) {
    renderState(res.state);
  } else {
    renderState(currentState);
  }

  if (res && res.ok) {
    showFeedback("Custom instruction sent to Claude!", "success");
    refreshTabStatus();
  } else {
    showFeedback(res?.error || "Failed to send custom instruction.", "error", 4500);
    refreshTabStatus();
  }
}

function handlePresetClick(preset, chipEl) {
  const currentTrimmed = els.customInstructionInput.value.trim();
  const safeToReplace =
    currentTrimmed === "" ||
    PRESET_VALUES.includes(currentTrimmed) ||
    armedPreset === preset;

  if (!safeToReplace) {
    clearArmedPreset();
    armedPreset = preset;
    chipEl.classList.add("chip-armed");
    showFeedback("Custom text present — click preset again to replace.", "info", 3800);
    armResetTimer = setTimeout(() => {
      clearArmedPreset();
    }, 3800);
    return;
  }

  clearArmedPreset();
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  els.customInstructionInput.value = preset;
  hasUnsavedEdits = false;
  saveSettings({ customInstruction: preset }, true);
  showFeedback(`Preset loaded: "${preset}"`, "info", 1800);
}

function bindEvents() {
  els.startPauseBtn.addEventListener("click", handleStartPauseClick);
  els.resetBtn.addEventListener("click", handleResetClick);
  els.sendNowBtn.addEventListener("click", handleSendNowClick);
  els.sendCustomBtn.addEventListener("click", handleSendCustomClick);

  els.customInstructionInput.addEventListener("input", () => {
    clearArmedPreset();
    hasUnsavedEdits = els.customInstructionInput.value !== savedCustomInstruction;
    scheduleCustomInstructionSave();
  });

  els.customInstructionInput.addEventListener("blur", () => {
    flushCustomInstructionSave();
  });

  els.useCustomForAutoToggle.addEventListener("change", () => {
    saveSettings({ useCustomForAuto: els.useCustomForAutoToggle.checked }, false);
  });

  els.showPageButtonToggle.addEventListener("change", () => {
    saveSettings({ showPageButton: els.showPageButtonToggle.checked }, false);
  });

  for (const chip of els.presetChips) {
    chip.addEventListener("click", () => {
      const preset = chip.getAttribute("data-preset") || "";
      if (preset) {
        handlePresetClick(preset, chip);
      }
    });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[STORAGE_KEY] && changes[STORAGE_KEY].newValue) {
      renderState(changes[STORAGE_KEY].newValue);
    }
  });
}

async function init() {
  bindEvents();
  await loadInitialState();
  setInterval(() => {
    renderCountdown(currentState);
  }, 1000);
}

init();
