import {
  DEFAULT_CONTINUE_PROMPT,
  FIVE_HOURS_MS,
  LIMIT_RESET_BUFFER_MS,
  MAX_COUNTDOWN_MS,
  STATES,
  createDefaultState,
} from "../shared/constants.js";

const ALLOWED_SETTINGS_KEYS = new Set([
  "autoEnabled",
  "useCustomForAuto",
  "customInstruction",
  "showPageButton",
]);

/**
 * Normalizes a persisted or partial state object against DEFAULT_STATE.
 */
export function normalizeState(rawState) {
  const base = createDefaultState();
  if (!rawState || typeof rawState !== "object") {
    return base;
  }

  const validStatuses = new Set(Object.values(STATES));
  const status = validStatuses.has(rawState.status) ? rawState.status : base.status;
  const targetEndTime =
    typeof rawState.targetEndTime === "number" && Number.isFinite(rawState.targetEndTime)
      ? rawState.targetEndTime
      : null;

  let remainingMs = base.remainingMs;
  if (typeof rawState.remainingMs === "number" && Number.isFinite(rawState.remainingMs)) {
    remainingMs = Math.max(0, Math.min(MAX_COUNTDOWN_MS, rawState.remainingMs));
  }

  let cycleDurationMs = base.cycleDurationMs;
  if (
    typeof rawState.cycleDurationMs === "number" &&
    Number.isFinite(rawState.cycleDurationMs) &&
    rawState.cycleDurationMs > 0
  ) {
    cycleDurationMs = Math.min(MAX_COUNTDOWN_MS, rawState.cycleDurationMs);
  }

  return {
    status,
    targetEndTime,
    remainingMs,
    cycleDurationMs,
    autoEnabled: Boolean(rawState.autoEnabled),
    useCustomForAuto: Boolean(rawState.useCustomForAuto),
    customInstruction:
      typeof rawState.customInstruction === "string" ? rawState.customInstruction : "",
    showPageButton:
      typeof rawState.showPageButton === "boolean" ? rawState.showPageButton : base.showPageButton,
    lastSentAt:
      typeof rawState.lastSentAt === "number" && Number.isFinite(rawState.lastSentAt)
        ? rawState.lastSentAt
        : null,
    lastSentText: typeof rawState.lastSentText === "string" ? rawState.lastSentText : "",
    lastError: typeof rawState.lastError === "string" ? rawState.lastError : null,
    limitHitCount:
      typeof rawState.limitHitCount === "number" && Number.isFinite(rawState.limitHitCount)
        ? Math.max(0, Math.floor(rawState.limitHitCount))
        : 0,
    claudeTabId:
      typeof rawState.claudeTabId === "number" && Number.isInteger(rawState.claudeTabId)
        ? rawState.claudeTabId
        : null,
  };
}

/**
 * Returns true when the state represents an active 5-hour countdown
 * (normal countdown or post-limit-hit 5h reset countdown).
 */
export function isActiveCountdown(state) {
  return state.status === STATES.COUNTDOWN || state.status === STATES.LIMIT_HIT;
}

/**
 * Computes remaining milliseconds for the countdown at the given timestamp.
 */
export function getRemainingMs(state, now = Date.now()) {
  if (state.status === STATES.SENDING) {
    return 0;
  }
  if (isActiveCountdown(state) && typeof state.targetEndTime === "number") {
    return Math.max(0, state.targetEndTime - now);
  }
  return Math.max(0, typeof state.remainingMs === "number" ? state.remainingMs : FIVE_HOURS_MS);
}

/**
 * Returns true if an active countdown has reached or passed its targetEndTime.
 */
export function shouldFireCountdown(state, now = Date.now()) {
  return (
    isActiveCountdown(state) &&
    typeof state.targetEndTime === "number" &&
    now >= state.targetEndTime
  );
}

/**
 * Resolves which prompt text to send when the 5-hour timer fires or Send Now is clicked.
 */
export function resolveAutoPrompt(state) {
  if (
    state.useCustomForAuto &&
    typeof state.customInstruction === "string" &&
    state.customInstruction.trim().length > 0
  ) {
    return state.customInstruction.trim();
  }
  return DEFAULT_CONTINUE_PROMPT;
}

/**
 * Starts or resumes the 5-hour countdown.
 */
export function startCountdown(state, now = Date.now()) {
  const current = normalizeState(state);

  if (isActiveCountdown(current) && typeof current.targetEndTime === "number" && current.targetEndTime > now) {
    return {
      ...current,
      status: STATES.COUNTDOWN,
      autoEnabled: true,
      remainingMs: current.targetEndTime - now,
      lastError: null,
    };
  }

  const isResuming =
    current.status === STATES.PAUSED &&
    current.remainingMs > 0 &&
    current.remainingMs <= MAX_COUNTDOWN_MS;
  const duration = isResuming ? current.remainingMs : FIVE_HOURS_MS;
  const cycleDurationMs = isResuming
    ? Math.max(current.cycleDurationMs, duration)
    : FIVE_HOURS_MS;

  return {
    ...current,
    status: STATES.COUNTDOWN,
    targetEndTime: now + duration,
    remainingMs: duration,
    cycleDurationMs,
    autoEnabled: true,
    lastError: null,
  };
}

/**
 * Pauses an active countdown, preserving remainingMs and cycleDurationMs.
 */
export function pauseCountdown(state, now = Date.now()) {
  const current = normalizeState(state);
  const remaining = getRemainingMs(current, now);
  const hasRemaining = remaining > 0;

  return {
    ...current,
    status: STATES.PAUSED,
    targetEndTime: null,
    remainingMs: hasRemaining ? remaining : FIVE_HOURS_MS,
    cycleDurationMs: hasRemaining ? current.cycleDurationMs : FIVE_HOURS_MS,
    autoEnabled: false,
  };
}

/**
 * Resets the countdown back to 5 hours (FIVE_HOURS_MS).
 * By default starts counting down immediately toward 0.
 */
export function resetCountdown5h(state, now = Date.now(), options = {}) {
  const current = normalizeState(state);
  const { autoStart = true } = options;

  if (!autoStart) {
    return {
      ...current,
      status: STATES.IDLE,
      targetEndTime: null,
      remainingMs: FIVE_HOURS_MS,
      cycleDurationMs: FIVE_HOURS_MS,
      autoEnabled: false,
      lastError: null,
    };
  }

  return {
    ...current,
    status: STATES.COUNTDOWN,
    targetEndTime: now + FIVE_HOURS_MS,
    remainingMs: FIVE_HOURS_MS,
    cycleDurationMs: FIVE_HOURS_MS,
    autoEnabled: true,
    lastError: null,
  };
}

/**
 * Handles a Claude usage/rate limit detection:
 * increments limitHitCount and targets options.resetAt + LIMIT_RESET_BUFFER_MS
 * when valid (0 < resetAt - now <= 24h), otherwise falls back to 5 hours (FIVE_HOURS_MS),
 * and starts counting down toward 0.
 */
export function handleLimitHit(state, now = Date.now(), options = {}) {
  const current = normalizeState(state);
  const opts = options && typeof options === "object" ? options : {};
  const hasValidResetAt =
    typeof opts.resetAt === "number" &&
    Number.isFinite(opts.resetAt) &&
    opts.resetAt > now &&
    opts.resetAt - now <= MAX_COUNTDOWN_MS;

  const bufferMs =
    typeof opts.bufferMs === "number" && Number.isFinite(opts.bufferMs) && opts.bufferMs >= 0
      ? opts.bufferMs
      : LIMIT_RESET_BUFFER_MS;
  const effectiveResetAt = hasValidResetAt
    ? Math.min(now + MAX_COUNTDOWN_MS, opts.resetAt + bufferMs)
    : now + FIVE_HOURS_MS;

  const duration = effectiveResetAt - now;
  const targetEndTime = effectiveResetAt;

  return {
    ...current,
    status: STATES.LIMIT_HIT,
    targetEndTime,
    remainingMs: duration,
    cycleDurationMs: duration,
    autoEnabled: true,
    limitHitCount: current.limitHitCount + 1,
    lastError: null,
  };
}

/**
 * Transitions state to SENDING when the countdown expires.
 */
export function markSending(state) {
  const current = normalizeState(state);
  return {
    ...current,
    status: STATES.SENDING,
    targetEndTime: null,
    remainingMs: 0,
    lastError: null,
  };
}

/**
 * Completes an automatic countdown-triggered send.
 * On success with autoEnabled, restarts the 5-hour countdown for the next cycle.
 * On failure, stops countdown and records lastError.
 */
export function completeAutoSend(state, result = {}) {
  const current = normalizeState(state);
  const {
    ok = false,
    text = "",
    error = null,
    claudeTabId = current.claudeTabId,
    now = Date.now(),
  } = result;

  if (ok) {
    if (current.autoEnabled) {
      return {
        ...current,
        status: STATES.COUNTDOWN,
        targetEndTime: now + FIVE_HOURS_MS,
        remainingMs: FIVE_HOURS_MS,
        cycleDurationMs: FIVE_HOURS_MS,
        autoEnabled: true,
        lastSentAt: now,
        lastSentText: text,
        lastError: null,
        claudeTabId,
      };
    }

    return {
      ...current,
      status: STATES.IDLE,
      targetEndTime: null,
      remainingMs: FIVE_HOURS_MS,
      cycleDurationMs: FIVE_HOURS_MS,
      autoEnabled: false,
      lastSentAt: now,
      lastSentText: text,
      lastError: null,
      claudeTabId,
    };
  }

  return {
    ...current,
    status: STATES.IDLE,
    targetEndTime: null,
    remainingMs: FIVE_HOURS_MS,
    cycleDurationMs: FIVE_HOURS_MS,
    autoEnabled: false,
    lastError: error || "Failed to send prompt to Claude tab",
    claudeTabId,
  };
}

/**
 * Records the result of a manual send (Send Now / Send Custom Instruction)
 * without disrupting any active or paused countdown timer.
 */
export function completeManualSend(state, result = {}) {
  const current = normalizeState(state);
  const {
    ok = false,
    text = "",
    error = null,
    claudeTabId = current.claudeTabId,
    now = Date.now(),
  } = result;

  if (ok) {
    return {
      ...current,
      lastSentAt: now,
      lastSentText: text,
      lastError: null,
      claudeTabId,
    };
  }

  return {
    ...current,
    lastError: error || "Failed to send prompt to Claude tab",
    claudeTabId,
  };
}

/**
 * Applies user settings updates and adjusts countdown state if autoEnabled changed.
 */
export function updateSettings(state, patch = {}, now = Date.now()) {
  let next = normalizeState(state);
  if (!patch || typeof patch !== "object") {
    return next;
  }

  const prevAutoEnabled = next.autoEnabled;
  for (const [key, value] of Object.entries(patch)) {
    if (!ALLOWED_SETTINGS_KEYS.has(key)) {
      continue;
    }
    if (key === "customInstruction") {
      next.customInstruction = typeof value === "string" ? value : "";
    } else if (key === "useCustomForAuto" || key === "showPageButton" || key === "autoEnabled") {
      next[key] = Boolean(value);
    }
  }

  if (Object.hasOwn(patch, "autoEnabled") && next.autoEnabled !== prevAutoEnabled) {
    next = next.autoEnabled ? startCountdown(next, now) : pauseCountdown(next, now);
  }

  return next;
}

/**
 * Formats extension badge text ("4h", "45m", "LIM", "OFF", "...").
 */
export function formatBadgeText(state, now = Date.now()) {
  const current = normalizeState(state);

  if (current.status === STATES.SENDING) {
    return "...";
  }
  if (current.status === STATES.LIMIT_HIT) {
    return "LIM";
  }
  if (!isActiveCountdown(current)) {
    return "OFF";
  }

  const remaining = getRemainingMs(current, now);
  if (remaining <= 0) {
    return "0m";
  }
  const hourMs = 60 * 60 * 1000;
  const minMs = 60 * 1000;
  if (remaining >= hourMs) {
    return `${Math.floor(remaining / hourMs)}h`;
  }
  if (remaining >= minMs) {
    return `${Math.floor(remaining / minMs)}m`;
  }
  return "1m";
}

/**
 * Formats milliseconds into HH:MM:SS.
 */
export function formatDurationHMS(ms) {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":");
}
