import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import {
  ALARM_NAMES,
  FIVE_HOURS_MS,
  LIMIT_RESET_BUFFER_MS,
  MSG,
  STATES,
  STORAGE_KEY,
} from "../src/shared/constants.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

function createMiniDom() {
  const docListeners = {};

  function makeNode(tagName = "div") {
    const node = {
      tagName: tagName.toUpperCase(),
      id: "",
      className: "",
      type: "",
      value: "",
      placeholder: "",
      title: "",
      disabled: false,
      hidden: false,
      style: {},
      attributes: {},
      children: [],
      parentNode: null,
      listeners: {},
      dispatchedEvents: [],
      clickedCount: 0,
      focused: false,
      _textContent: "",
      get textContent() {
        if (this.children.length > 0 && !this._textContent) {
          return this.children.map((c) => c.textContent).join("");
        }
        return this._textContent;
      },
      set textContent(v) {
        this._textContent = String(v ?? "");
        this.children = [];
      },
      get firstChild() {
        return this.children[0] || null;
      },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) {
          node.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      setAttribute(k, v) {
        node.attributes[k] = String(v);
        if (k === "id") node.id = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(node.attributes, k)
          ? node.attributes[k]
          : null;
      },
      addEventListener(type, fn) {
        node.listeners[type] = node.listeners[type] || [];
        node.listeners[type].push(fn);
      },
      dispatchEvent(ev) {
        node.dispatchedEvents.push(ev);
        const list = node.listeners[ev.type] || [];
        for (const fn of list) {
          fn(ev);
        }
        return true;
      },
      click() {
        node.clickedCount += 1;
        node.dispatchEvent({ type: "click", target: node });
      },
      focus() {
        node.focused = true;
      },
      contains(other) {
        if (other === node) return true;
        return node.children.some((c) => c.contains && c.contains(other));
      },
      getBoundingClientRect() {
        return { width: 120, height: 32 };
      },
      closest(sel) {
        let cur = node;
        while (cur) {
          if (sel.includes("#acp-root") && cur.id === "acp-root") return cur;
          if (sel.includes("[data-acp-ui]") && cur.attributes["data-acp-ui"]) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      classList: {
        add(...names) {
          const set = new Set(node.className.split(/\s+/).filter(Boolean));
          names.forEach((n) => set.add(n));
          node.className = [...set].join(" ");
        },
        remove(...names) {
          const removeSet = new Set(names);
          node.className = node.className
            .split(/\s+/)
            .filter((n) => n && !removeSet.has(n))
            .join(" ");
        },
        contains(name) {
          return node.className.split(/\s+/).includes(name);
        },
      },
    };
    return node;
  }

  function findById(rootNode, id) {
    if (!rootNode) return null;
    if (rootNode.id === id) return rootNode;
    for (const child of rootNode.children || []) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return null;
  }

  function findByClass(rootNode, cls) {
    const out = [];
    if (!rootNode) return out;
    if (rootNode.className && rootNode.className.split(/\s+/).includes(cls)) {
      out.push(rootNode);
    }
    for (const child of rootNode.children || []) {
      out.push(...findByClass(child, cls));
    }
    return out;
  }

  const body = makeNode("body");
  const selectorMap = {};

  const doc = {
    body,
    documentElement: body,
    readyState: "complete",
    selectorMap,
    createElement(tag) {
      return makeNode(tag);
    },
    createTextNode(text) {
      const textNode = makeNode("#text");
      textNode.textContent = text;
      return textNode;
    },
    getElementById(id) {
      return findById(body, id);
    },
    querySelectorAll(selector) {
      return selectorMap[selector] || [];
    },
    addEventListener(type, fn) {
      docListeners[type] = docListeners[type] || [];
      docListeners[type].push(fn);
    },
    findByClass(cls) {
      return findByClass(body, cls);
    },
  };

  return { doc, makeNode };
}

test("manifest.json is valid MV3 with matching asset/script/popup paths", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Auto Claude Prompt");
  assert.deepEqual(manifest.permissions, ["alarms", "storage", "tabs", "scripting"]);
  assert.deepEqual(manifest.host_permissions, ["https://claude.ai/*"]);
  assert.equal(manifest.background.service_worker, "src/background/service-worker.js");
  assert.equal(manifest.background.type, "module");
  assert.equal(manifest.action.default_popup, "src/popup/popup.html");

  const referencedPaths = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.action.default_icon),
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((cs) => [...cs.js, ...cs.css]),
  ];

  for (const relPath of referencedPaths) {
    assert.equal(
      fs.existsSync(path.join(ROOT, relPath)),
      true,
      `Missing file referenced in manifest.json: ${relPath}`
    );
  }
});

test("PNG icons have valid PNG signatures and IHDR dimensions matching manifest", () => {
  const expected = [
    ["assets/icon16.png", 16, 16],
    ["assets/icon48.png", 48, 48],
    ["assets/icon128.png", 128, 128],
  ];
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  for (const [relPath, expW, expH] of expected) {
    const buf = fs.readFileSync(path.join(ROOT, relPath));
    assert.ok(buf.length > 24, `${relPath} is unexpectedly small`);
    assert.equal(buf.subarray(0, 8).equals(pngSig), true, `${relPath} invalid PNG signature`);
    assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR", `${relPath} missing IHDR`);
    assert.equal(buf.readUInt32BE(16), expW, `${relPath} width mismatch`);
    assert.equal(buf.readUInt32BE(20), expH, `${relPath} height mismatch`);
  }
});

test("content scripts are classic-script compatible and no script uses innerHTML", () => {
  const contentFiles = [
    "src/content/claude-selectors.js",
    "src/content/claude-bridge.js",
  ];
  const allClientFiles = [...contentFiles, "src/popup/popup.js"];

  for (const relPath of contentFiles) {
    const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    assert.equal(
      /^\s*(?:import|export)\b/m.test(src),
      false,
      `${relPath} must not use top-level import/export`
    );
  }

  for (const relPath of allClientFiles) {
    const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    assert.equal(
      /\.innerHTML\b/.test(src),
      false,
      `${relPath} must not use innerHTML`
    );
  }

  // Execute both content scripts sequentially in a clean classic-script VM sandbox
  const sandbox = {
    globalThis: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Date,
    Event: class Event {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(
    fs.readFileSync(path.join(ROOT, "src/content/claude-selectors.js"), "utf8"),
    sandbox,
    { filename: "claude-selectors.js" }
  );
  vm.runInNewContext(
    fs.readFileSync(path.join(ROOT, "src/content/claude-bridge.js"), "utf8"),
    sandbox,
    { filename: "claude-bridge.js" }
  );

  assert.ok(sandbox.ACPSelectors);
  assert.ok(sandbox.ACPBridge);
  assert.equal(sandbox.ACPBridge.STORAGE_KEY, STORAGE_KEY);
  for (const [k, v] of Object.entries(sandbox.ACPBridge.MSG)) {
    assert.equal(MSG[k], v, `MSG.${k} mismatch between constants.js and claude-bridge.js`);
  }
});

test("popup.js uses cycleDurationMs for progress bar scaling and renders LIMIT_HIT vs COUNTDOWN labels", () => {
  const popupSrc = fs.readFileSync(path.join(ROOT, "src/popup/popup.js"), "utf8");
  assert.match(popupSrc, /cycleDurationMs/);
  assert.match(popupSrc, /Limit returns at /);
  assert.match(popupSrc, /Next prompt at /);

  // Verify popup UI rendering in a mini DOM with mocked chrome APIs
  const elementsById = new Map();
  const makeEl = (id) => {
    const el = {
      id,
      className: "",
      textContent: "",
      value: "",
      checked: false,
      disabled: false,
      style: {},
      attributes: {},
      listeners: {},
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k] ?? null;
      },
      addEventListener(type, fn) {
        this.listeners[type] = this.listeners[type] || [];
        this.listeners[type].push(fn);
      },
      focus() {},
      classList: {
        add() {},
        remove() {},
      },
    };
    elementsById.set(id, el);
    return el;
  };

  const now = Date.now();
  const twoHoursMs = 2 * 60 * 60 * 1000;
  const targetEndTime = now + 60 * 60 * 1000; // 1h remaining of 2h cycle => 50% progress

  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  const prevSetInterval = globalThis.setInterval;
  let capturedInterval = null;

  globalThis.document = {
    getElementById(id) {
      return elementsById.get(id) || makeEl(id);
    },
    querySelectorAll() {
      return [];
    },
  };
  globalThis.setInterval = (fn) => {
    capturedInterval = fn;
    return 1;
  };
  globalThis.chrome = {
    runtime: {
      async sendMessage(msg) {
        if (msg.type === MSG.GET_STATE) {
          return {
            ok: true,
            state: {
              status: STATES.LIMIT_HIT,
              targetEndTime,
              remainingMs: 60 * 60 * 1000,
              cycleDurationMs: twoHoursMs,
              autoEnabled: true,
              useCustomForAuto: false,
              customInstruction: "",
              showPageButton: true,
              limitHitCount: 1,
            },
            claudeTab: { connected: true, isStreaming: false },
          };
        }
        return { ok: true };
      },
    },
    storage: {
      local: { async get() { return {}; } },
      onChanged: { addListener() {} },
    },
  };

  return import(`../src/popup/popup.js?v=${Date.now()}`)
    .then(async () => {
      await new Promise((r) => setTimeout(r, 20));
      const progressFill = elementsById.get("progressFill");
      const progressBar = elementsById.get("progressBar");
      const nextTargetText = elementsById.get("nextTargetText");
      const statusPillText = elementsById.get("statusPillText");

      assert.equal(statusPillText.textContent, "Limit Hit - 5h Reset");
      assert.match(nextTargetText.textContent, /^Limit returns at /);
      assert.equal(progressFill.style.width, "50%");
      assert.equal(progressBar.getAttribute("aria-valuenow"), "50");
      assert.equal(typeof capturedInterval, "function");
    })
    .finally(() => {
      globalThis.document = prevDoc;
      globalThis.chrome = prevChrome;
      globalThis.setInterval = prevSetInterval;
    });
});

test("claude-bridge typeAndSend, checkClaudeTab, createLimitWatcher (with resetAt), and XSS-safe custom UI", async () => {
  globalThis.ACPSelectors = require("../src/content/claude-selectors.js");
  const bridge = require("../src/content/claude-bridge.js");

  // 1. typeAndSend with ProseMirror contenteditable + Send button
  const { doc, makeNode } = createMiniDom();
  const editor = makeNode("div");
  const sendBtn = makeNode("button");
  doc.selectorMap['div.ProseMirror[contenteditable="true"]'] = [editor];
  doc.selectorMap['button[data-testid="send-button"]'] = [sendBtn];

  const res1 = await bridge.typeAndSend("Continue with tests", doc);
  assert.equal(res1.ok, true);
  assert.equal(res1.method, "button");
  assert.equal(editor.focused, true);
  assert.equal(editor.textContent, "Continue with tests");
  assert.equal(sendBtn.clickedCount, 1);
  assert.ok(editor.dispatchedEvents.some((e) => e.type === "input"));

  // 2. checkClaudeTab reports hasInput, isStreaming, limitDetected
  const stopBtn = makeNode("button");
  doc.selectorMap['button[data-testid="stop-button"]'] = [stopBtn];
  const tabInfo = bridge.checkClaudeTab(doc);
  assert.deepEqual(tabInfo, {
    ok: true,
    hasInput: true,
    isStreaming: true,
    limitDetected: false,
    limitReason: null,
  });

  // 3. createLimitWatcher emits ACP_LIMIT_HIT with resetAt/matchedTimeText/matchedText,
  //    dedupes same patternId+resetAt, and fires again when resetAt changes
  const events = [];
  const watcher = bridge.createLimitWatcher(doc, (payload) => events.push(payload));
  watcher.evaluateNow();
  assert.equal(events.length, 0);

  const alertBanner = makeNode("div");
  alertBanner.setAttribute("role", "alert");
  alertBanner.textContent = "You are out of free messages until 5:10 AM";
  doc.selectorMap['[role="alert"]'] = [alertBanner];

  watcher.evaluateNow();
  watcher.evaluateNow(); // duplicate check while same banner & resetAt are visible
  assert.equal(events.length, 1);
  assert.equal(events[0].type, MSG.LIMIT_HIT);
  assert.equal(events[0].matchedTimeText, "5:10 AM");
  assert.equal(typeof events[0].resetAt, "number");
  assert.ok(events[0].resetAt > Date.now());
  assert.match(events[0].matchedText, /out of free messages/i);

  // Changing the reset time while banner stays visible triggers a new ACP_LIMIT_HIT
  alertBanner.textContent = "You are out of free messages until 6:30 PM";
  watcher.evaluateNow();
  assert.equal(events.length, 2);
  assert.equal(events[1].matchedTimeText, "6:30 PM");
  assert.notEqual(events[1].resetAt, events[0].resetAt);

  // Banner disappears -> new banner later triggers again
  doc.selectorMap['[role="alert"]'] = [];
  watcher.evaluateNow();
  doc.selectorMap['[role="alert"]'] = [alertBanner];
  watcher.evaluateNow();
  assert.equal(events.length, 3);
  watcher.stop();

  // 4. initCustomButtonUI: XSS payload handled safely via textContent, showPageButton toggle, Send Custom
  const ui = bridge.initCustomButtonUI(doc);
  assert.ok(ui);
  const xssPayload = '<img src=x onerror="alert(1)">Summarize';
  ui.applyState({ showPageButton: true, customInstruction: xssPayload });

  const previewEl = doc.findByClass("acp-saved-preview")[0];
  assert.ok(previewEl);
  assert.equal(previewEl.children.length, 0);
  assert.ok(previewEl.textContent.includes("<img src=x"));

  ui.applyState({ showPageButton: false, customInstruction: xssPayload });
  assert.equal(ui.root.classList.contains("acp-hidden"), true);

  ui.applyState({ showPageButton: true, customInstruction: "Proceed" });
  assert.equal(ui.root.classList.contains("acp-hidden"), false);

  const quickSendBtn = doc.findByClass("acp-quick-send")[0];
  assert.equal(quickSendBtn.disabled, false);
  quickSendBtn.click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(editor.textContent, "Proceed");
  assert.equal(sendBtn.clickedCount, 2);
});

test("service-worker.js end-to-end 5h countdown -> limit_hit with resetAt -> fallback 5h -> send again", async () => {
  const storageData = {};
  const alarms = new Map();
  const badgeHistory = [];
  const tabMessages = [];
  const listeners = {
    onInstalled: null,
    onStartup: null,
    onAlarm: null,
    onMessage: null,
  };

  let claudeTab = {
    id: 101,
    active: true,
    windowId: 1,
    url: "https://claude.ai/chat/abc",
    title: "Claude",
    lastAccessed: 1000,
  };

  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (typeof key === "string") {
            return { [key]: storageData[key] };
          }
          return { ...storageData };
        },
        async set(obj) {
          Object.assign(storageData, obj);
        },
      },
    },
    alarms: {
      async create(name, info) {
        alarms.set(name, info);
      },
      async clear(name) {
        alarms.delete(name);
      },
      onAlarm: {
        addListener(fn) {
          listeners.onAlarm = fn;
        },
      },
    },
    action: {
      async setBadgeText({ text }) {
        badgeHistory.push(text);
      },
      async setBadgeBackgroundColor() {},
    },
    windows: {
      async getLastFocused() {
        return { id: 1 };
      },
    },
    tabs: {
      async query() {
        return claudeTab ? [claudeTab] : [];
      },
      async sendMessage(tabId, payload) {
        tabMessages.push({ tabId, payload });
        if (payload.type === MSG.CHECK_CLAUDE_TAB) {
          return { ok: true, hasInput: true, isStreaming: false, limitDetected: false };
        }
        if (payload.type === MSG.TYPE_AND_SEND) {
          return { ok: true, method: "button" };
        }
        return { ok: false };
      },
    },
    scripting: {
      async insertCSS() {},
      async executeScript() {},
    },
    runtime: {
      onInstalled: {
        addListener(fn) {
          listeners.onInstalled = fn;
        },
      },
      onStartup: {
        addListener(fn) {
          listeners.onStartup = fn;
        },
      },
      onMessage: {
        addListener(fn) {
          listeners.onMessage = fn;
        },
      },
    },
  };

  await import("../src/background/service-worker.js");

  function dispatchRuntimeMessage(message, sender = {}) {
    return new Promise((resolve) => {
      const keepOpen = listeners.onMessage(message, sender, resolve);
      assert.equal(keepOpen, true);
    });
  }

  // 1. Initial GET_STATE
  const initial = await dispatchRuntimeMessage({ type: MSG.GET_STATE });
  assert.equal(initial.ok, true);
  assert.equal(initial.state.status, STATES.IDLE);
  assert.equal(initial.claudeTab.connected, true);

  // 2. Start 5h countdown
  const started = await dispatchRuntimeMessage({ type: MSG.START });
  assert.equal(started.ok, true);
  assert.equal(started.state.status, STATES.COUNTDOWN);
  assert.equal(started.state.cycleDurationMs, FIVE_HOURS_MS);
  assert.ok(alarms.has(ALARM_NAMES.COUNTDOWN_END));

  // 3. Simulate countdown reaching 0 and firing alarm
  storageData[STORAGE_KEY] = {
    ...storageData[STORAGE_KEY],
    targetEndTime: Date.now() - 10,
  };
  await listeners.onAlarm({ name: ALARM_NAMES.COUNTDOWN_END });
  await new Promise((r) => setTimeout(r, 30));

  const afterFirstSend = await dispatchRuntimeMessage({ type: MSG.GET_STATE });
  assert.equal(afterFirstSend.state.lastSentText, "Continue");
  assert.equal(afterFirstSend.state.status, STATES.COUNTDOWN);

  // 4. Content script reports ACP_LIMIT_HIT with a parsed resetAt (e.g. 4h 10m from now)
  const customResetAt = Date.now() + (4 * 60 + 10) * 60 * 1000;
  const limitWithResetRes = await dispatchRuntimeMessage(
    {
      type: MSG.LIMIT_HIT,
      reason: "Rate limit cooldown notice detected",
      matchedTimeText: "5:10 AM",
      resetAt: customResetAt,
    },
    { tab: { id: 101 } }
  );
  assert.equal(limitWithResetRes.ok, true);
  assert.equal(limitWithResetRes.state.status, STATES.LIMIT_HIT);
  assert.equal(limitWithResetRes.state.limitHitCount, 1);
  assert.equal(limitWithResetRes.state.targetEndTime, customResetAt + LIMIT_RESET_BUFFER_MS);
  assert.ok(
    limitWithResetRes.state.cycleDurationMs > 0 &&
      limitWithResetRes.state.cycleDurationMs <= (4 * 60 + 10) * 60 * 1000 + LIMIT_RESET_BUFFER_MS
  );
  assert.equal(alarms.get(ALARM_NAMES.COUNTDOWN_END)?.when, customResetAt + LIMIT_RESET_BUFFER_MS);
  assert.equal(badgeHistory.at(-1), "LIM");

  // 5. Content script reports ACP_LIMIT_HIT without resetAt -> 5h fallback
  const beforeFallback = Date.now();
  const limitFallbackRes = await dispatchRuntimeMessage(
    { type: MSG.LIMIT_HIT, reason: "5-hour limit reached", resetAt: null },
    { tab: { id: 101 } }
  );
  assert.equal(limitFallbackRes.ok, true);
  assert.equal(limitFallbackRes.state.status, STATES.LIMIT_HIT);
  assert.equal(limitFallbackRes.state.limitHitCount, 2);
  assert.equal(limitFallbackRes.state.cycleDurationMs, FIVE_HOURS_MS);
  assert.ok(limitFallbackRes.state.targetEndTime >= beforeFallback + FIVE_HOURS_MS - 50);

  // 6. Enable custom instruction for auto-continue & expire the post-limit countdown
  await dispatchRuntimeMessage({
    type: MSG.UPDATE_SETTINGS,
    settings: { useCustomForAuto: true, customInstruction: "Resume analysis" },
  });
  storageData[STORAGE_KEY] = {
    ...storageData[STORAGE_KEY],
    targetEndTime: Date.now() - 10,
  };
  await listeners.onAlarm({ name: ALARM_NAMES.COUNTDOWN_END });
  await new Promise((r) => setTimeout(r, 30));

  const afterSecondSend = await dispatchRuntimeMessage({ type: MSG.GET_STATE });
  assert.equal(afterSecondSend.state.lastSentText, "Resume analysis");
  assert.equal(afterSecondSend.state.status, STATES.COUNTDOWN);
  assert.equal(afterSecondSend.state.cycleDurationMs, FIVE_HOURS_MS);

  // 7. Send Custom Instruction immediately
  const customRes = await dispatchRuntimeMessage({
    type: MSG.SEND_CUSTOM,
    text: "Run final summary",
    save: true,
  });
  assert.equal(customRes.ok, true);
  assert.equal(customRes.state.lastSentText, "Run final summary");
  assert.equal(customRes.state.customInstruction, "Run final summary");
});
