/**
 * Shared constants and message contracts for Auto Claude Prompt.
 *
 * Used directly as an ES module by:
 *   - src/background/service-worker.js (MV3 service_worker with "type": "module")
 *   - src/background/timer.js
 *   - src/popup/popup.js (<script type="module">)
 *   - Node.js unit tests
 *
 * Note for classic MV3 content scripts (src/content/claude-bridge.js,
 * src/content/claude-selectors.js): Chrome loads manifest content_scripts as
 * classic scripts, not ES modules. Content scripts should mirror these exact
 * string values (or import() dynamically if web_accessible_resources is used).
 */

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

export const MAX_COUNTDOWN_MS = 24 * 60 * 60 * 1000;

// Small grace buffer after a parsed clock reset time (e.g. "5:10 AM" -> 5:10:10 AM)
// so minor local/server clock skew never sends a second before Claude unlocks.
export const LIMIT_RESET_BUFFER_MS = 10 * 1000;

export const DEFAULT_CONTINUE_PROMPT = "Continue";

export const ALARM_NAMES = Object.freeze({
  COUNTDOWN_END: "acp_countdown_end",
  BADGE_TICK: "acp_badge_tick",
});

export const STATES = Object.freeze({
  IDLE: "idle",
  COUNTDOWN: "countdown",
  SENDING: "sending",
  LIMIT_HIT: "limit_hit",
  PAUSED: "paused",
});

export const MSG = Object.freeze({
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

export const STORAGE_KEY = "acp_state";

export const DEFAULT_STATE = Object.freeze({
  status: STATES.IDLE,
  targetEndTime: null,
  remainingMs: FIVE_HOURS_MS,
  cycleDurationMs: FIVE_HOURS_MS,
  autoEnabled: false,
  useCustomForAuto: false,
  customInstruction: "",
  showPageButton: true,
  lastSentAt: null,
  lastSentText: "",
  lastError: null,
  limitHitCount: 0,
  claudeTabId: null,
});

export function createDefaultState() {
  return { ...DEFAULT_STATE };
}
