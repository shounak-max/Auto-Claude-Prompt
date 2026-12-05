import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

const selectors = require("../src/content/claude-selectors.js");

function makeMockElement({
  id = "",
  tagName = "div",
  attrs = {},
  textContent = "",
  style = {},
  hidden = false,
  rect = { width: 200, height: 40 },
  closestMap = {},
  parentElement = null,
} = {}) {
  return {
    id,
    tagName: tagName.toUpperCase(),
    hidden,
    style,
    textContent,
    parentElement,
    parentNode: parentElement,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    getBoundingClientRect() {
      return rect;
    },
    closest(selector) {
      for (const [key, val] of Object.entries(closestMap)) {
        if (selector.includes(key) && val) {
          return val;
        }
      }
      return null;
    },
  };
}

function makeMockDoc(selectorMap = {}) {
  return {
    querySelectorAll(selector) {
      return selectorMap[selector] || [];
    },
  };
}

test("claude-selectors.js loads cleanly as a classic MV3 script without module syntax", () => {
  const src = fs.readFileSync(path.join(ROOT, "src/content/claude-selectors.js"), "utf8");
  assert.equal(/^\s*(?:import|export)\b/m.test(src), false);

  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "claude-selectors.js" });

  assert.ok(sandbox.ACPSelectors);
  assert.equal(typeof sandbox.ACPSelectors.detectLimitInText, "function");
  assert.equal(typeof sandbox.ACPSelectors.parseLimitResetTime, "function");
  assert.equal(typeof sandbox.ACPSelectors.findLimitBanner, "function");
  assert.equal(typeof sandbox.ACPSelectors.findPromptInput, "function");
  assert.equal(typeof sandbox.ACPSelectors.findSendButton, "function");
  assert.equal(typeof sandbox.ACPSelectors.isStreaming, "function");
});

test("parseLimitResetTime parses local reset times and rolls forward +1 day when <= now", () => {
  // 2026-12-06 01:00:00 local time
  const now1am = new Date(2026, 11, 6, 1, 0, 0, 0).getTime();

  const res510 = selectors.parseLimitResetTime(
    "You are out of free messages until 5:10 AM",
    now1am
  );
  assert.ok(res510);
  assert.equal(res510.matchedTimeText, "5:10 AM");
  assert.equal(res510.resetAt, new Date(2026, 11, 6, 5, 10, 0, 0).getTime());
  assert.equal(res510.durationMs, (4 * 60 + 10) * 60 * 1000);

  const res6am = selectors.parseLimitResetTime("Limit resets at 6 AM", now1am);
  assert.ok(res6am);
  assert.equal(res6am.matchedTimeText, "6 AM");
  assert.equal(res6am.resetAt, new Date(2026, 11, 6, 6, 0, 0, 0).getTime());

  const res6pm = selectors.parseLimitResetTime("Usage returns at 6:00 PM", now1am);
  assert.ok(res6pm);
  assert.equal(res6pm.matchedTimeText, "6:00 PM");
  assert.equal(res6pm.resetAt, new Date(2026, 11, 6, 18, 0, 0, 0).getTime());

  const res24h = selectors.parseLimitResetTime("Available at 17:30", now1am);
  assert.ok(res24h);
  assert.equal(res24h.matchedTimeText, "17:30");
  assert.equal(res24h.resetAt, new Date(2026, 11, 6, 17, 30, 0, 0).getTime());

  const resBackAt = selectors.parseLimitResetTime("Claude will be back at 5:10 AM", now1am);
  assert.ok(resBackAt);
  assert.equal(resBackAt.resetAt, new Date(2026, 11, 6, 5, 10, 0, 0).getTime());

  // 12:00 AM midnight & 12:30 PM noon handling
  const resMidnight = selectors.parseLimitResetTime("Try again at 12:00 AM", now1am);
  assert.ok(resMidnight);
  assert.equal(resMidnight.resetAt, new Date(2026, 11, 7, 0, 0, 0, 0).getTime());

  const resNoon = selectors.parseLimitResetTime("Available again at 12:30 PM", now1am);
  assert.ok(resNoon);
  assert.equal(resNoon.resetAt, new Date(2026, 11, 6, 12, 30, 0, 0).getTime());

  // Rollover: at 06:00 AM local time, "until 5:10 AM" rolls to next day (23h 10m later)
  const now6am = new Date(2026, 11, 6, 6, 0, 0, 0).getTime();
  const rolled = selectors.parseLimitResetTime(
    "You are out of free messages until 5:10 AM",
    now6am
  );
  assert.ok(rolled);
  assert.equal(rolled.resetAt, new Date(2026, 11, 7, 5, 10, 0, 0).getTime());
  assert.equal(rolled.durationMs, (23 * 60 + 10) * 60 * 1000);

  // Exact same minute rolls forward +1 day (24h)
  const exact510 = new Date(2026, 11, 6, 5, 10, 0, 0).getTime();
  const rolledExact = selectors.parseLimitResetTime("until 5:10 AM", exact510);
  assert.ok(rolledExact);
  assert.equal(rolledExact.resetAt, new Date(2026, 11, 7, 5, 10, 0, 0).getTime());
  assert.equal(rolledExact.durationMs, 24 * 60 * 60 * 1000);

  // Invalid / non-time inputs return null
  assert.equal(selectors.parseLimitResetTime("until 25:00", now1am), null);
  assert.equal(selectors.parseLimitResetTime("until 13:00 PM", now1am), null);
  assert.equal(selectors.parseLimitResetTime("available at 17", now1am), null);
  assert.equal(selectors.parseLimitResetTime("No limit time mentioned", now1am), null);
  assert.equal(selectors.parseLimitResetTime(null, now1am), null);
});

test("detectLimitInText matches Claude usage/rate/5-hour limit notices and attaches parsed reset info", () => {
  const now1am = new Date(2026, 11, 6, 1, 0, 0, 0).getTime();

  const withTime = selectors.detectLimitInText(
    "You are out of free messages until 5:10 AM",
    now1am
  );
  assert.equal(withTime.detected, true);
  assert.equal(withTime.matchedTimeText, "5:10 AM");
  assert.equal(withTime.resetAt, new Date(2026, 11, 6, 5, 10, 0, 0).getTime());
  assert.equal(withTime.resetDurationMs, (4 * 60 + 10) * 60 * 1000);

  const withoutTime = selectors.detectLimitInText("5-hour limit hit", now1am);
  assert.equal(withoutTime.detected, true);
  assert.equal(withoutTime.resetAt, null);
  assert.equal(withoutTime.matchedTimeText, null);
  assert.equal(withoutTime.resetDurationMs, null);

  const positives = [
    "You've reached your 5-hour usage limit.",
    "5-hour limit reached. Please wait before sending more messages.",
    "Message limit reached — your limit resets at 4:30 PM.",
    "Rate limit exceeded. Too many requests.",
    "You have hit your session limit. Resets in 45 minutes.",
    "Out of free messages until 8:00 PM.",
    "You are out of free messages until 5:10 AM",
    "Returns at 6 AM",
    "0 messages remaining.",
    "Upgrade to Claude Pro for higher usage and continue chatting.",
    "  Five hour\n  limit\t hit  ",
  ];

  for (const sample of positives) {
    const res = selectors.detectLimitInText(sample, now1am);
    assert.equal(res.detected, true, `Expected limit detection for: ${sample}`);
    assert.ok(res.reason);
    assert.ok(res.patternId);
    assert.ok(res.match);
  }
});

test("detectLimitInText ignores non-limit text and invalid inputs", () => {
  const negatives = [
    "",
    "   ",
    null,
    undefined,
    12345,
    "Here is a summary of your Python code.",
    "Let's discuss rate limiting architecture in distributed systems.",
    "Continue with the next step of the refactoring.",
  ];

  for (const sample of negatives) {
    const res = selectors.detectLimitInText(sample);
    assert.equal(res.detected, false, `Did not expect limit detection for: ${String(sample)}`);
    assert.equal(res.reason, null);
    assert.equal(res.resetAt, null);
  }
});

test("findPromptInput, findSendButton, and isStreaming respect visibility and skip extension UI", () => {
  const hiddenInput = makeMockElement({
    attrs: { "aria-hidden": "true" },
  });
  const zeroSizeInput = makeMockElement({
    rect: { width: 0, height: 0 },
  });
  const ownExtensionEl = makeMockElement({
    id: "acp-root",
    closestMap: { "#acp-root": true },
  });
  const visibleInput = makeMockElement();
  const visibleSendBtn = makeMockElement();
  const stopBtn = makeMockElement();

  const doc = makeMockDoc({
    'div.ProseMirror[contenteditable="true"]': [hiddenInput, zeroSizeInput, ownExtensionEl, visibleInput],
    'button[data-testid="send-button"]': [visibleSendBtn],
    'button[data-testid="stop-button"]': [stopBtn],
  });

  assert.equal(selectors.findPromptInput(doc), visibleInput);
  assert.equal(selectors.findSendButton(doc), visibleSendBtn);
  assert.equal(selectors.isStreaming(doc), true);

  const idleDoc = makeMockDoc({});
  assert.equal(selectors.findPromptInput(idleDoc), null);
  assert.equal(selectors.findSendButton(idleDoc), null);
  assert.equal(selectors.isStreaming(idleDoc), false);
});

test("findLimitBanner detects visible limit alerts and support-article link ancestors while ignoring chat bubbles and extension UI", () => {
  const now1am = new Date(2026, 11, 6, 1, 0, 0, 0).getTime();

  const ownBanner = makeMockElement({
    id: "acp-root",
    textContent: "5-hour limit reached",
    closestMap: { "#acp-root": true },
  });

  const chatBubbleNotice = makeMockElement({
    attrs: { class: "notice" },
    textContent: "The user asked about 5-hour limit reached errors.",
    closestMap: { ".font-claude-message": true },
  });

  const hugeElement = makeMockElement({
    attrs: { role: "dialog" },
    textContent: "5-hour limit reached. " + "x".repeat(650),
  });

  const realAlertBanner = makeMockElement({
    attrs: { role: "alert" },
    textContent: "You've reached your 5-hour limit. Limit resets at 5:00 PM.",
  });

  const docIgnoringBubbles = makeMockDoc({
    '[role="alert"]': [ownBanner],
    '[class*="notice" i]': [chatBubbleNotice],
    '[role="dialog"]': [hugeElement],
  });
  assert.equal(selectors.findLimitBanner(docIgnoringBubbles, now1am), null);

  const docWithBanner = makeMockDoc({
    '[role="alert"]': [ownBanner, realAlertBanner],
  });
  const found = selectors.findLimitBanner(docWithBanner, now1am);
  assert.ok(found);
  assert.equal(found.detected, true);
  assert.equal(found.element, realAlertBanner);
  assert.equal(found.matchedTimeText, "5:00 PM");
  assert.equal(found.resetAt, new Date(2026, 11, 6, 17, 0, 0, 0).getTime());

  // Container enclosing a[href*="11647753"] ("You are out of free messages until 5:10 AM")
  const bannerContainer = makeMockElement({
    tagName: "div",
    textContent: "You are out of free messages until 5:10 AM",
  });
  const helpAnchor = makeMockElement({
    tagName: "a",
    attrs: { href: "https://support.claude.com/articles/11647753-understanding-usage-and-length-limits" },
    textContent: "messages",
    parentElement: bannerContainer,
  });
  const anchorDoc = makeMockDoc({
    'a[href*="11647753"]': [helpAnchor],
  });
  const anchorFound = selectors.findLimitBanner(anchorDoc, now1am);
  assert.ok(anchorFound);
  assert.equal(anchorFound.element, bannerContainer);
  assert.equal(anchorFound.matchedTimeText, "5:10 AM");
  assert.equal(anchorFound.resetAt, new Date(2026, 11, 6, 5, 10, 0, 0).getTime());

  // Explicit [role="alert"] inside a message container is still honored
  const explicitAlertInsideMsg = makeMockElement({
    attrs: { role: "alert" },
    textContent: "Usage limit reached. Resets in 2 hours.",
    closestMap: { ".font-claude-message": true },
  });
  const explicitDoc = makeMockDoc({
    '[role="alert"]': [explicitAlertInsideMsg],
  });
  assert.equal(selectors.findLimitBanner(explicitDoc, now1am)?.element, explicitAlertInsideMsg);
});
