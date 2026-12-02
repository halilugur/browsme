# Chrome Web Store Submission Pack

Ready-to-paste fields and assets for submitting **Browsme** on the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).

---

## 1. Build the Verified Upload Zip

```bash
npm run package:extension
```

This checks `manifest.json` rules (`manifest_version: 3`, name <= 45 chars, description <= 132 chars, icon files present, no `.DS_Store`/`.map`), normalizes file permissions (`0644`), and produces:

- `release/browsme-v1.0.0.zip` (with `manifest.json` at the root of the archive)

---

## 2. Store Listing Copy

- **Name:** `Browsme`
- **Short Summary (128 / 132 chars):**
  `Local Chrome MV3 browser automation with Native/WebSocket bridge, CDP control, DOM & a11y tools, diagnostics, and GIF recording.`
- **Category:** `Productivity` or `Developer Tools`
- **Language:** `English` (with additional locales optional later)
- **Homepage URL:** `https://halilugur.github.io/browsme/`
- **Support URL:** `https://halilugur.github.io/browsme/support.html`
- **Privacy Policy URL:** `https://halilugur.github.io/browsme/privacy.html`
- **Detailed Description (ready to paste):**
  ```text
  Browsme is a local-first Chrome automation workbench and DevTools Protocol toolkit designed for developers, QA engineers, and local AI/MCP workflows.

  Everything runs strictly inside your browser and on your local machine — zero cloud servers, zero telemetry, and zero tracking.

  Key Capabilities:
  • Interactive Side Panel: Run 32 structured browser tools directly from Chrome without any external server.
  • Live Workflow Recorder & Scheduled Shortcuts: Record clicks, typing (passwords masked), and navigation into repeatable flows scheduled with chrome.alarms.
  • Inspector & Diagnostics: View tabs, child frames, console logs, network requests (sensitive tokens redacted), and JS dialogs.
  • Visual Safety Controls: Separate automated tabs into a color-coded Browsme tab group, inspect target coordinates before approval, set domain allow/block wildcard rules, and auto-close idle automation tabs.
  • Media & Export: Record annotated animated GIFs or export any tab to PDF.
  • Optional Local CLI / MCP Bridge: Connect your own local scripts or MCP clients over Chrome Native Messaging (com.browsme.host) or localhost WebSocket.

  Open source (Apache-2.0): https://github.com/halilugur/browsme
  ```

---

## 3. Privacy Practices Tab

- **Single Purpose Description:**
  `Browsme provides a local browser automation, inspection, workflow recording, and DevTools diagnostics workspace directly within Chrome's Side Panel and optional localhost Native/WebSocket bridge.`
- **Does your extension use remote code?**
  - **No, I am not using remote code.** (All JavaScript, CSS, and `gif.js` / `gif.worker.js` are bundled locally inside `extension/dist`.)
- **Permission Justifications (1:1 with `manifest.json`):**
  - **`sidePanel`:** Renders Browsme's primary Side Panel workspace for inspecting tabs, running tools, managing workflows, and approving pending actions.
  - **`storage` & `unlimitedStorage`:** Saves user preferences, URL guardrails, trusted domains, recorded shortcuts, execution logs, and temporary screenshot/GIF frame buffers locally in Chrome.
  - **`activeTab`, `tabs`, `tabGroups`:** Reads active tab metadata, switches/creates/closes tabs during automation, and separates automated tabs into the user-configured `Browsme` tab group.
  - **`scripting` & `webNavigation`:** Injects Browsme's accessibility tree helper, in-page visual focus border/cursor overlay, and workflow event recorder across frames and navigations.
  - **`debugger`:** Synthesizes trusted mouse/keyboard input, evaluates user/agent expressions, captures full screenshots/PDFs, and monitors console/network diagnostics via `chrome.debugger`.
  - **`alarms` & `notifications`:** Runs user-scheduled shortcut workflows at chosen intervals and shows approval prompts (with Allow once / Deny buttons) when a sensitive action needs confirmation.
  - **`offscreen`:** Processes multi-frame animated GIF rendering (`gif.js`) and clipboard access for the explicit `clipboard` tool in a compliant MV3 offscreen document.
  - **`clipboardRead`:** Used only by Browsme's explicit "clipboard" tool with action "read", which the user (or a local automation script the user connected) invokes to read text that a web page placed on the clipboard, e.g. after clicking a site's "Copy" button for an API key or share link. The clipboard is never read automatically or in the background. The text is returned only to the local caller (Side Panel or the user's local bridge on 127.0.0.1); it is not stored and never sent to any remote server.
  - **`clipboardWrite`:** Used only by Browsme's explicit "clipboard" tool with action "write", which the user (or a local automation script the user connected) invokes to put plain text on the clipboard so it can be pasted into pages or apps that block synthetic typing. Browsme never writes to the clipboard on its own. The text comes from the user's own request; nothing is collected, stored or transmitted to any remote server.
  - **`nativeMessaging`:** Communicates strictly locally over Chrome `stdio` with the user-installed `com.browsme.host` local bridge binary.
  - **`downloads`, `cookies`, `history`, `bookmarks`:** Implements the explicit user-invocable tools (`downloads_manage`, `cookies_manage`, `history_search`, `bookmarks_manage`) listed in the Side Panel and tool catalog.
  - **`host_permissions` (`<all_urls>`):** Allows users to inspect and automate any site they actively work on, governed by Browsme's configurable allow/block URL patterns and per-domain approval modes.
- **Data Usage Certification:**
  - Check none of the data collection boxes (`Browsme does not collect or transmit user data to any remote server`).
  - Certify all 3 policy compliance checkboxes.

---

## 4. Reviewer Testing Instructions (Copy-Paste for Store Review)

```text
No account, external server, or Native Messaging binary is required to test Browsme.

1. Install the extension and click the Browsme toolbar icon (or press Cmd+E / Ctrl+E) to open the Side Panel.
2. Open any public webpage (e.g., https://example.com).
3. In the Side Panel -> Tools tab, select "read_page" or click "Capture" in the top bar to take a screenshot of the active tab.
4. Switch to the "Inspect" tab to view open tabs, console logs, network activity, and JS dialogs.
5. Switch to the "Flows" tab to record a short click/navigation workflow and replay it as a shortcut.
6. Click the Settings (gear) icon to review Access Scope, Permission Modes, URL allow/block rules, and Indicator settings.

Note: Native Messaging (com.browsme.host) and localhost WebSocket (127.0.0.1:9229) are optional developer integrations documented in the open-source README; if absent, the Side Panel still operates 100% standalone.
```

---

## 5. Graphic Assets Checklist

- **Store Icon (`128x128` PNG):** Ready at `extension/public/icons/icon-128.png`
- **Screenshots (`1280x800` or `640x400` PNG/JPEG, min 1 required, max 5 recommended):**
  1. Side Panel **Tools** tab inspecting a page with Neon Cyan overlay visible
  2. Side Panel **Inspect** tab (Tabs / Console / Network)
  3. **Options** 2-column workspace showing Transport Mode & Guardrails
  4. **Flows** tab with Workflow Recorder & Calendar Scheduler

---

## 6. Automated Publishing from GitHub Actions (`release.yml`)

After uploading `release/browsme-v1.0.0.zip` manually the first time in Chrome Web Store Developer Console (to claim your Extension ID), future `v*` tag pushes can upload and publish automatically once you add these 4 GitHub Repository Secrets (**Settings → Secrets and variables → Actions**):

- `CWS_EXTENSION_ID` — 32-character Extension ID from Chrome Web Store Developer Dashboard
- `CWS_CLIENT_ID` — Google Cloud OAuth 2.0 Desktop/Web Client ID (with Chrome Web Store API enabled)
- `CWS_CLIENT_SECRET` — OAuth Client Secret
- `CWS_REFRESH_TOKEN` — OAuth Refresh Token for scope `https://www.googleapis.com/auth/chromewebstore`
