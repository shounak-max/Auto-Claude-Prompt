<div align="center">
  <img src="assets/icon128.png" alt="Auto Claude Prompt logo" width="96" height="96" />
  <h1>Auto Claude Prompt</h1>
  <p><strong>Run "Unlimited-Feel" Claude Sessions — Auto-Resume the Exact Second Your Limit Resets.</strong></p>
  <p>
    Tired of hitting <em>"You are out of free messages until 5:10 AM"</em> right in the middle of a long task?<br />
    <strong>Auto Claude Prompt</strong> watches your open <code>claude.ai</code> tab, locks onto the exact limit-return time (or 5-hour window), counts down in the background, and automatically sends <code>Continue</code> — or your own custom instruction — the moment Claude comes back.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome Manifest V3" />
    <img src="https://img.shields.io/badge/Build-Zero%20Dependencies-10B981?style=for-the-badge" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Tests-21%2F21%20Passing-D97757?style=for-the-badge&logo=node.js&logoColor=white" alt="21/21 Tests Passing" />
    <img src="https://img.shields.io/badge/Privacy-100%25%20Local-1F2937?style=for-the-badge" alt="100% Local" />
  </p>
</div>

---

## Why Auto Claude Prompt?

Free and Pro Claude users know the pain: you start a deep coding, writing, or research session overnight or during the workday, step away, and come back hours later to find Claude paused on a 5-hour message limit.

Instead of losing hours waiting to click **"Continue"** manually, **Auto Claude Prompt** turns your browser into a hands-free loop:

- **Never miss a reset window again** — Leave a task running before bed or between meetings; the extension wakes up right when your quota returns and keeps Claude moving.
- **Exact reset-time locking** — When Claude displays a notice like *"You are out of free messages until 5:10 AM"*, the timer targets **5:10 AM** (+ a 10-second grace buffer so it sends right after the limit clears, rolling over midnight if needed) instead of blindly waiting a full 5 hours.
- **5-hour fallback & continuous cycling** — If no clock time is shown, it resets to a **5:00:00** countdown, sends your prompt at `00:00:00`, and repeats cleanly.
- **Custom Instruction quick-send** — Send any custom prompt (`"Summarize & Continue"`, `"Proceed with next step"`, or your own multi-line instruction) from the popup **or** directly via a sleek floating button inside `claude.ai`.

> [!NOTE]
> **100% Compliant & Local:** This extension does **not** bypass Anthropic's rate limits, spoof accounts, or touch external servers. It simply automates typing your follow-up prompt in your own open Chrome tab once your official usage window resets.

---

## How It Works

```mermaid
flowchart LR
    A["Countdown Active<br/>(5:00:00 or Target Time)"] -->|"Hits 00:00:00"| B["Find Open claude.ai Tab"]
    B -->|"Type & Send"| C["Send 'Continue' or<br/>Custom Instruction"]
    C -->|"New 5h Cycle"| A
    D["Claude Limit Banner Detected<br/>e.g. 'until 5:10 AM'"] -->|"Parse Reset Time<br/>(or 5h Fallback)"| E["Lock Target Time &<br/>Count Down to Reset"]
    E -->|"Hits 00:00:00"| B
```

1. **Smart Limit Detection** (`src/content/claude-selectors.js` + `src/content/claude-bridge.js`)
   - Watches `https://claude.ai/*` using a debounced `MutationObserver` and lightweight checks.
   - Recognizes Claude limit notices including *"You are out of free messages until 5:10 AM"*, *"resets at 6 AM"*, *"returns at 6:00 PM"*, *"available at 17:30"*, and limit support-link containers.
   - Extracts the exact local reset timestamp (rolling forward +1 day when a reset time crosses midnight) and notifies the background service worker.
2. **Sleep-Proof MV3 Countdown** (`src/background/timer.js` + `src/background/service-worker.js`)
   - Uses `chrome.alarms` and `chrome.storage.local` so the timer keeps ticking accurately even when Chrome puts the service worker to sleep or you close the popup.
   - Displays live status on the extension icon badge (`4h`, `45m`, `LIM`, `OFF`).
3. **Custom Instruction Controls** (`src/popup/` + floating `claude.ai` button)
   - Write and save custom instructions with quick preset chips (`Continue`, `Summarize & Continue`, `Proceed with next step`).
   - Trigger **Send Custom Instruction** on demand from the extension popup or toggle the unobtrusive floating **Custom Prompt** button directly inside `claude.ai`.

---

## Quick Start (30 Seconds)

No build tools, no `npm install`, no API keys required.

1. **Clone or download** this repository:
   ```bash
   git clone https://github.com/<your-username>/Auto-Claude-Prompt.git
   ```
2. Open Chrome (or Brave / Edge / Arc) and navigate to:
   ```text
   chrome://extensions
   ```
3. Toggle **Developer mode** **ON** (top-right corner).
4. Click **Load unpacked** and select the `Auto Claude Prompt` folder.
5. Pin **Auto Claude Prompt** to your toolbar, open [claude.ai](https://claude.ai), and click **Start 5h** (or let it auto-lock the next time you hit a limit).

---

## Key Features at a Glance

| Feature | Details |
|---|---|
| **Exact Reset Targeting** | Parses `"until 5:10 AM"`, `"resets at 6 AM"`, `"returns at 6:00 PM"`, `"available at 17:30"` and counts down to that exact local time |
| **5-Hour Fallback Loop** | Defaults to a `05:00:00` countdown when no clock time is shown and restarts after every auto-send |
| **Custom Instruction Button** | One-click **Send Custom Instruction** button in the popup + optional floating button on `claude.ai` |
| **Auto-Continue Toggle** | Choose between sending `"Continue"` or your saved custom instruction when the timer hits zero |
| **MV3 Alarm Persistence** | Powered by `chrome.alarms` + `chrome.storage.local` — survives popup closes and service worker idle |
| **Zero-XSS Architecture** | Strict `textContent` DOM rendering (zero `innerHTML` usage across all scripts) |
| **Zero Dependencies** | Pure HTML, CSS, and vanilla JavaScript — ready to load unpacked |

---

## Project Structure

```text
Auto Claude Prompt/
├── manifest.json                     # Chrome Extension Manifest V3 config
├── assets/                           # Extension SVG & PNG icons (16, 48, 128)
├── src/
│   ├── shared/constants.js           # Shared state schema, message types, & limits
│   ├── background/
│   │   ├── timer.js                  # Pure, testable countdown & limit-reset state machine
│   │   └── service-worker.js         # MV3 alarms, tab discovery, storage & badge sync
│   ├── content/
│   │   ├── claude-selectors.js       # Claude.ai DOM selectors & reset-time parser
│   │   ├── claude-bridge.js          # Prompt typer, limit observer, & floating button
│   │   └── custom-button.css         # Scoped Claude-themed floating UI styles
│   └── popup/
│       ├── popup.html                # Extension popup layout
│       ├── popup.css                 # Dark warm slate/amber theme
│       └── popup.js                  # Live timer UI, presets, & custom instruction sender
└── tests/                            # Node built-in test suite (21 tests)
    ├── timer.test.mjs
    ├── claude-selectors.test.mjs
    └── contracts-and-bridge.test.mjs
```

---

## Running Tests

Requires Node.js (built-in `node:test`, zero external packages):

```bash
node --test tests/timer.test.mjs tests/claude-selectors.test.mjs tests/contracts-and-bridge.test.mjs
```

---

## Privacy & Security

- **Zero network calls:** All timers, custom instructions, and settings stay strictly inside `chrome.storage.local`.
- **Minimal permissions:** Only requests `alarms`, `storage`, `tabs`, `scripting`, and host access scoped exclusively to `https://claude.ai/*`.
- **Safe DOM handling:** Built without `eval` or `innerHTML` anywhere in the extension.

---

## Contributing

Claude.ai's UI evolves over time! If Anthropic changes a DOM selector or limit banner phrasing, PRs updating `src/content/claude-selectors.js` and `tests/claude-selectors.test.mjs` are always welcome.

If this extension saved you from waking up to a stalled Claude chat, **drop a star on the repo** to help others find it!
