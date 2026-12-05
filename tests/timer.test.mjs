import test from "node:test";
import assert from "node:assert/strict";

import {
  ALARM_NAMES,
  DEFAULT_CONTINUE_PROMPT,
  DEFAULT_STATE,
  FIVE_HOURS_MS,
  LIMIT_RESET_BUFFER_MS,
  MAX_COUNTDOWN_MS,
  MSG,
  STATES,
  STORAGE_KEY,
  createDefaultState,
} from "../src/shared/constants.js";
import {
  completeAutoSend,
  completeManualSend,
  formatBadgeText,
  formatDurationHMS,
  getRemainingMs,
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
} from "../src/background/timer.js";

test("shared constants match expected contract values", () => {
  assert.equal(FIVE_HOURS_MS, 5 * 60 * 60 * 1000);
  assert.equal(MAX_COUNTDOWN_MS, 24 * 60 * 60 * 1000);
  assert.equal(DEFAULT_CONTINUE_PROMPT, "Continue");
  assert.equal(STORAGE_KEY, "acp_state");

  assert.deepEqual(STATES, {
    IDLE: "idle",
    COUNTDOWN: "countdown",
    SENDING: "sending",
    LIMIT_HIT: "limit_hit",
    PAUSED: "paused",
  });

  assert.deepEqual(MSG, {
    GET_STATE: "ACP_GET_STATE",
    START: "ACP_START",
    PAUSE: "ACP_PAUSE",
    RESET_5H: "ACP_RESET_5H",
    SEND_NOW: "ACP_SEND_NOW",
    SEND_CUSTOM: "ACP_SEND_CUSTOM",
    UPDATE_SETTINGS: "ACP_UPDATE_SETTINGS",
    TYPE_AND_SEND: "ACP_TYPE_AND_SEND",
    LIMIT_HIT: "ACP_LIMIT_HIT",
    CHECK_CLAUDE_TAB: "ACP_CHECK_CLAUDE_TAB",
  });

  assert.deepEqual(Object.keys(DEFAULT_STATE), [
    "status",
    "targetEndTime",
    "remainingMs",
    "cycleDurationMs",
    "autoEnabled",
    "useCustomForAuto",
    "customInstruction",
    "showPageButton",
    "lastSentAt",
    "lastSentText",
    "lastError",
    "limitHitCount",
    "claudeTabId",
  ]);
  assert.equal(DEFAULT_STATE.cycleDurationMs, FIVE_HOURS_MS);
  assert.deepEqual(createDefaultState(), DEFAULT_STATE);
  assert.ok(ALARM_NAMES.COUNTDOWN_END);
  assert.ok(ALARM_NAMES.BADGE_TICK);
});

test("normalizeState handles invalid inputs, bounds remainingMs/cycleDurationMs up to 24h, and preserves valid fields", () => {
  assert.deepEqual(normalizeState(null), DEFAULT_STATE);
  assert.deepEqual(normalizeState("bad"), DEFAULT_STATE);

  const eightHoursMs = 8 * 60 * 60 * 1000;
  const normalized = normalizeState({
    status: "bogus",
    targetEndTime: Infinity,
    remainingMs: eightHoursMs,
    cycleDurationMs: MAX_COUNTDOWN_MS + 10_000,
    autoEnabled: 1,
    useCustomForAuto: 0,
    customInstruction: "Summarize and continue",
    showPageButton: false,
    lastSentAt: 1700000000000,
    lastSentText: "Continue",
    lastError: "oops",
    limitHitCount: -3.7,
    claudeTabId: 42,
  });

  assert.equal(normalized.status, STATES.IDLE);
  assert.equal(normalized.targetEndTime, null);
  assert.equal(normalized.remainingMs, eightHoursMs);
  assert.equal(normalized.cycleDurationMs, MAX_COUNTDOWN_MS);
  assert.equal(normalized.autoEnabled, true);
  assert.equal(normalized.useCustomForAuto, false);
  assert.equal(normalized.customInstruction, "Summarize and continue");
  assert.equal(normalized.showPageButton, false);
  assert.equal(normalized.lastSentAt, 1700000000000);
  assert.equal(normalized.lastSentText, "Continue");
  assert.equal(normalized.lastError, "oops");
  assert.equal(normalized.limitHitCount, 0);
  assert.equal(normalized.claudeTabId, 42);

  const negativeRemaining = normalizeState({
    remainingMs: -500,
    cycleDurationMs: 0,
    limitHitCount: 3.9,
    claudeTabId: 1.5,
  });
  assert.equal(negativeRemaining.remainingMs, 0);
  assert.equal(negativeRemaining.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(negativeRemaining.limitHitCount, 3);
  assert.equal(negativeRemaining.claudeTabId, null);

  const overMax = normalizeState({ remainingMs: MAX_COUNTDOWN_MS + 5000 });
  assert.equal(overMax.remainingMs, MAX_COUNTDOWN_MS);
});

test("5-hour countdown -> 0 -> send -> limit-hit -> 5h reset -> 0 -> send again flow", () => {
  const t0 = 1_700_000_000_000;

  // 1. Start 5-hour countdown
  let state = startCountdown(createDefaultState(), t0);
  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.autoEnabled, true);
  assert.equal(state.targetEndTime, t0 + FIVE_HOURS_MS);
  assert.equal(state.remainingMs, FIVE_HOURS_MS);
  assert.equal(state.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(isActiveCountdown(state), true);

  // Mid-way check
  assert.equal(getRemainingMs(state, t0 + 60_000), FIVE_HOURS_MS - 60_000);
  assert.equal(shouldFireCountdown(state, t0 + FIVE_HOURS_MS - 1), false);

  // 2. Countdown reaches 0 -> markSending -> send -> completeAutoSend
  const t1 = t0 + FIVE_HOURS_MS;
  assert.equal(shouldFireCountdown(state, t1), true);
  state = markSending(state);
  assert.equal(state.status, STATES.SENDING);
  assert.equal(getRemainingMs(state, t1), 0);

  const prompt1 = resolveAutoPrompt(state);
  assert.equal(prompt1, DEFAULT_CONTINUE_PROMPT);

  state = completeAutoSend(state, {
    ok: true,
    text: prompt1,
    claudeTabId: 10,
    now: t1,
  });
  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.targetEndTime, t1 + FIVE_HOURS_MS);
  assert.equal(state.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(state.lastSentAt, t1);
  assert.equal(state.lastSentText, "Continue");
  assert.equal(state.lastError, null);

  // 3. Claude usage limit is hit without resetAt -> falls back to 5 hours
  const t2 = t1 + 15 * 60 * 1000;
  state = handleLimitHit(state, t2);
  assert.equal(state.status, STATES.LIMIT_HIT);
  assert.equal(isActiveCountdown(state), true);
  assert.equal(state.autoEnabled, true);
  assert.equal(state.limitHitCount, 1);
  assert.equal(state.targetEndTime, t2 + FIVE_HOURS_MS);
  assert.equal(state.remainingMs, FIVE_HOURS_MS);
  assert.equal(state.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(formatBadgeText(state, t2), "LIM");

  // Still counting down from 5 hours toward 0
  assert.equal(shouldFireCountdown(state, t2 + FIVE_HOURS_MS - 1000), false);
  assert.equal(getRemainingMs(state, t2 + 3_600_000), FIVE_HOURS_MS - 3_600_000);

  // 4. Post-limit-hit countdown reaches 0 -> sends again (using custom instruction if enabled)
  state = updateSettings(
    state,
    { useCustomForAuto: true, customInstruction: "  Proceed with next step  " },
    t2 + 10_000
  );
  assert.equal(state.status, STATES.LIMIT_HIT);
  assert.equal(resolveAutoPrompt(state), "Proceed with next step");

  const t3 = t2 + FIVE_HOURS_MS;
  assert.equal(shouldFireCountdown(state, t3), true);

  state = markSending(state);
  state = completeAutoSend(state, {
    ok: true,
    text: resolveAutoPrompt(state),
    claudeTabId: 10,
    now: t3,
  });
  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.targetEndTime, t3 + FIVE_HOURS_MS);
  assert.equal(state.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(state.lastSentAt, t3);
  assert.equal(state.lastSentText, "Proceed with next step");
  assert.equal(state.limitHitCount, 1);
});

test("handleLimitHit targets parsed resetAt when valid and falls back to 5h when invalid", () => {
  const t0 = 1_700_000_000_000;
  const fourHoursTenMinMs = (4 * 60 + 10) * 60 * 1000;
  const resetAt = t0 + fourHoursTenMinMs;

  // Valid resetAt (e.g. 1:00 AM -> 5:10 AM) targets resetAt + LIMIT_RESET_BUFFER_MS
  const expectedTarget = resetAt + LIMIT_RESET_BUFFER_MS;
  const expectedDuration = fourHoursTenMinMs + LIMIT_RESET_BUFFER_MS;
  let state = handleLimitHit(createDefaultState(), t0, { resetAt });
  assert.equal(state.status, STATES.LIMIT_HIT);
  assert.equal(state.targetEndTime, expectedTarget);
  assert.equal(state.remainingMs, expectedDuration);
  assert.equal(state.cycleDurationMs, expectedDuration);
  assert.equal(state.autoEnabled, true);
  assert.equal(state.limitHitCount, 1);
  assert.equal(getRemainingMs(state, t0 + 60_000), expectedDuration - 60_000);
  assert.equal(shouldFireCountdown(state, resetAt), false);
  assert.equal(shouldFireCountdown(state, expectedTarget - 1), false);
  assert.equal(shouldFireCountdown(state, expectedTarget), true);

  // Pause & resume preserves custom cycleDurationMs
  state = pauseCountdown(state, t0 + 60_000);
  assert.equal(state.status, STATES.PAUSED);
  assert.equal(state.remainingMs, expectedDuration - 60_000);
  assert.equal(state.cycleDurationMs, expectedDuration);

  state = startCountdown(state, t0 + 120_000);
  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.cycleDurationMs, expectedDuration);
  assert.equal(state.targetEndTime, t0 + 120_000 + expectedDuration - 60_000);

  // Invalid resetAt values fall back to FIVE_HOURS_MS
  const invalidCases = [
    null,
    undefined,
    NaN,
    t0,
    t0 - 1000,
    t0 + MAX_COUNTDOWN_MS + 1,
  ];
  for (const badResetAt of invalidCases) {
    const fallback = handleLimitHit(createDefaultState(), t0, { resetAt: badResetAt });
    assert.equal(fallback.targetEndTime, t0 + FIVE_HOURS_MS);
    assert.equal(fallback.remainingMs, FIVE_HOURS_MS);
    assert.equal(fallback.cycleDurationMs, FIVE_HOURS_MS);
    assert.equal(fallback.limitHitCount, 1);
  }
});

test("pauseCountdown and resume preserve remainingMs; resetCountdown5h resets to 5h", () => {
  const t0 = 1_700_000_000_000;
  let state = startCountdown(createDefaultState(), t0);

  const tPause = t0 + 2 * 60 * 60 * 1000; // 2h elapsed, 3h left
  state = pauseCountdown(state, tPause);
  assert.equal(state.status, STATES.PAUSED);
  assert.equal(state.autoEnabled, false);
  assert.equal(state.targetEndTime, null);
  assert.equal(state.remainingMs, 3 * 60 * 60 * 1000);
  assert.equal(state.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(formatBadgeText(state, tPause), "OFF");

  const tResume = tPause + 10 * 60 * 1000;
  state = startCountdown(state, tResume);
  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.autoEnabled, true);
  assert.equal(state.targetEndTime, tResume + 3 * 60 * 60 * 1000);
  assert.equal(state.cycleDurationMs, FIVE_HOURS_MS);

  const tReset = tResume + 5_000;
  const resetRunning = resetCountdown5h(state, tReset, { autoStart: true });
  assert.equal(resetRunning.status, STATES.COUNTDOWN);
  assert.equal(resetRunning.targetEndTime, tReset + FIVE_HOURS_MS);
  assert.equal(resetRunning.remainingMs, FIVE_HOURS_MS);
  assert.equal(resetRunning.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(resetRunning.autoEnabled, true);

  const resetIdle = resetCountdown5h(state, tReset, { autoStart: false });
  assert.equal(resetIdle.status, STATES.IDLE);
  assert.equal(resetIdle.targetEndTime, null);
  assert.equal(resetIdle.remainingMs, FIVE_HOURS_MS);
  assert.equal(resetIdle.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(resetIdle.autoEnabled, false);
});

test("completeAutoSend failure and completeManualSend behavior", () => {
  const t0 = 1_700_000_000_000;
  let state = startCountdown(createDefaultState(), t0);

  // Manual send preserves active countdown targetEndTime
  const tManual = t0 + 5_000;
  state = completeManualSend(state, {
    ok: true,
    text: "Custom prompt",
    claudeTabId: 7,
    now: tManual,
  });
  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.targetEndTime, t0 + FIVE_HOURS_MS);
  assert.equal(state.lastSentAt, tManual);
  assert.equal(state.lastSentText, "Custom prompt");
  assert.equal(state.claudeTabId, 7);

  // Manual send failure records error without stopping countdown
  state = completeManualSend(state, {
    ok: false,
    error: "No Claude tab",
    now: tManual + 1000,
  });
  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.lastError, "No Claude tab");

  // Auto send failure stops countdown and records error
  state = markSending(state);
  state = completeAutoSend(state, {
    ok: false,
    error: "Tab closed",
    now: t0 + FIVE_HOURS_MS,
  });
  assert.equal(state.status, STATES.IDLE);
  assert.equal(state.autoEnabled, false);
  assert.equal(state.targetEndTime, null);
  assert.equal(state.cycleDurationMs, FIVE_HOURS_MS);
  assert.equal(state.lastError, "Tab closed");
});

test("updateSettings filters disallowed keys and syncs autoEnabled toggle", () => {
  const t0 = 1_700_000_000_000;
  let state = updateSettings(
    createDefaultState(),
    {
      autoEnabled: true,
      useCustomForAuto: true,
      customInstruction: "Check tests",
      showPageButton: false,
      limitHitCount: 999, // disallowed
      status: STATES.LIMIT_HIT, // disallowed
    },
    t0
  );

  assert.equal(state.status, STATES.COUNTDOWN);
  assert.equal(state.autoEnabled, true);
  assert.equal(state.useCustomForAuto, true);
  assert.equal(state.customInstruction, "Check tests");
  assert.equal(state.showPageButton, false);
  assert.equal(state.limitHitCount, 0);
  assert.equal(state.targetEndTime, t0 + FIVE_HOURS_MS);

  state = updateSettings(state, { autoEnabled: false }, t0 + 10_000);
  assert.equal(state.status, STATES.PAUSED);
  assert.equal(state.autoEnabled, false);
  assert.equal(state.remainingMs, FIVE_HOURS_MS - 10_000);
});

test("resolveAutoPrompt falls back to Continue when custom is disabled or blank", () => {
  assert.equal(
    resolveAutoPrompt({ useCustomForAuto: false, customInstruction: "Do X" }),
    "Continue"
  );
  assert.equal(
    resolveAutoPrompt({ useCustomForAuto: true, customInstruction: "   " }),
    "Continue"
  );
  assert.equal(
    resolveAutoPrompt({ useCustomForAuto: true, customInstruction: "  Do X  " }),
    "Do X"
  );
});

test("formatBadgeText and formatDurationHMS", () => {
  const t0 = 1_700_000_000_000;
  assert.equal(formatBadgeText(createDefaultState(), t0), "OFF");
  assert.equal(formatBadgeText({ status: STATES.SENDING }, t0), "...");
  assert.equal(
    formatBadgeText({ status: STATES.LIMIT_HIT, targetEndTime: t0 + FIVE_HOURS_MS }, t0),
    "LIM"
  );
  assert.equal(
    formatBadgeText({ status: STATES.COUNTDOWN, targetEndTime: t0 + 4 * 3_600_000 }, t0),
    "4h"
  );
  assert.equal(
    formatBadgeText({ status: STATES.COUNTDOWN, targetEndTime: t0 + 45 * 60_000 }, t0),
    "45m"
  );
  assert.equal(
    formatBadgeText({ status: STATES.COUNTDOWN, targetEndTime: t0 + 15_000 }, t0),
    "1m"
  );
  assert.equal(
    formatBadgeText({ status: STATES.COUNTDOWN, targetEndTime: t0 }, t0),
    "0m"
  );

  assert.equal(formatDurationHMS(FIVE_HOURS_MS), "05:00:00");
  assert.equal(formatDurationHMS(3661_000), "01:01:01");
  assert.equal(formatDurationHMS(-100), "00:00:00");
});
