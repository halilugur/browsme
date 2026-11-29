---
name: browsme
description: >-
  Control the user's own logged-in Chrome browser locally via the Browsme MV3
  extension and Native Messaging bridge (http://127.0.0.1:9229 / browsme CLI /
  browsme-mcp). Use proactively whenever the user asks to open a site, act in
  their authenticated web accounts (GitHub, Gmail, YouTube, cloud consoles,
  dashboards), inspect pages, capture screenshots/GIFs/PDFs, or test UI in
  their real browser instead of launching a fresh unauthenticated browser.
license: Apache-2.0
---

# Browsme — Live Chrome Automation Skill

Use Browsme when you need to control **the user's active Google Chrome browser**
(preserving their signed-in sessions, cookies, tabs, and extensions) instead of
spawning an isolated headless/sandbox browser.

## 1. Check Availability First

Before automating, verify that the local Browsme bridge (`http://127.0.0.1:9229`)
is reachable and connected to the Chrome extension:

```bash
curl -s http://127.0.0.1:9229/api/status
```

Expect `"connected": true` and `"transport": "native"` (or `"websocket"`). If
`"authRequired": true`, send `Authorization: Bearer $BROWSME_TOKEN` on every call
(the user sets the token in Browsme Options → Bridge & MCP). If
unreachable or `"connected": false`, ask the user to reload Browsme in
`chrome://extensions` or click **Native** in the Browsme Side Panel.

## 2. How to Call Browsme Tools

Every tool accepts JSON arguments over the local HTTP API or via the `browsme` CLI:

```bash
# HTTP API (recommended for scripts/curl)
curl -s -X POST http://127.0.0.1:9229/api/tool \
  -H "Content-Type: application/json" \
  -d '{"tool":"read_page","args":{"tabId":123,"filter":"interactive"}}'

# MCP over HTTP is also available at http://127.0.0.1:9229/mcp

# Workspace CLI (inside a Browsme checkout)
node bridge/dist/cli.js <toolName> '{"arg":"value"}'
```

## 3. Recommended Automation Loop

1. **Work only in your own session tab.** Browsme gives your session a tab group named after it (e.g. `Claude Code · 3fa2`) and never lets a call without `tabId` touch the user's tabs — such calls fail with `tab_not_found` until you have a tab. Start with `navigate {url}` (opens your tab automatically) or `tabs_create`; `tabs_context` marks `YOUR TAB`. Only pass another tab's `tabId` when the user explicitly asks you to work on that tab. Set `BROWSME_SESSION` to choose the group name.
   **Create your own tab quietly** so the user's personal tabs and window focus remain untouched (`active` defaults to `false`; only pass `"active":true` if the user explicitly asks to switch to the tab):
   ```json
   {"tool":"tabs_create","args":{"url":"https://example.com","active":false}}
   ```
2. **Wait briefly & inspect interactive elements** (`read_page` returns stable `ref_N` handles and viewport coordinates):
   ```json
   {"tool":"read_page","args":{"tabId":123,"filter":"interactive"}}
   ```
   Use `find` (`{"tool":"find","args":{"tabId":123,"query":"Create repository"}}`) when looking for a specific button/input, or `get_page_text` to read prose.
3. **Interact reliably**:
   - Fill React/Vue inputs with `form_input`: `{"tool":"form_input","args":{"tabId":123,"ref":"ref_5","value":"my-value"}}`
   - Upload local files without size limits via `file_upload` with `paths` (attached directly via CDP `DOM.setFileInputFiles`):
     `{"tool":"file_upload","args":{"tabId":123,"ref":"ref_9","paths":["/path/to/file.zip"]}}`
     You can also target inputs with CSS `selector` or drag-and-drop onto `coordinate: [x, y]` (or pass inline base64 `files`, automatically chunked over Native Messaging).
   - Click, type, press keys, scroll, wait, or screenshot with `computer`:
     - Click by ref: `{"tool":"computer","args":{"tabId":123,"action":"left_click","ref":"ref_8"}}`
     - Click by coordinate: `{"tool":"computer","args":{"tabId":123,"action":"left_click","coordinate":[520,340]}}`
     - Click by CSS selector (durable across reloads): `{"tool":"computer","args":{"tabId":123,"action":"left_click","selector":"button[type=submit]"}}`
     - Not sure where to click? Take a set-of-marks screenshot and click the listed ref: `{"tool":"computer","args":{"tabId":123,"action":"screenshot","annotate":true}}`
     - Drag cards/files in HTML5 drag-and-drop UIs with `left_click_drag` (completed via CDP drag interception).
     - For exact roles/names (ARIA-heavy apps), use `{"tool":"read_page","args":{"tabId":123,"source":"accessibility","filter":"interactive"}}`; its `ax_N` refs work in every tool that takes `ref`.
     - Wait: `{"tool":"computer","args":{"tabId":123,"action":"wait","duration":1.5}}`
     - Verify visually when needed: `{"tool":"computer","args":{"tabId":123,"action":"screenshot","scale":1}}`
4. **Always close tabs you opened when finished**:
   - Call `tabs_close` (`{"tabId":123}` or `{"closeAgentTabs":true}`) as soon as your task completes so leftover automation tabs do not accumulate — **unless** the user explicitly asked to keep the page open to read, watch, or listen to it.
5. **Respect the user taking over**: if a call returns `errorCode: "paused"`, the user pressed **Take over**; wait and retry later instead of working around it. If a click output says a file picker was suppressed, use `file_upload` on that input.
6. **Stop gracefully when blocked**:
   - If a site requires sign-in, 2FA, payment confirmation, or a CAPTCHA/anti-bot gate, **never attempt to bypass it**. Pause and ask the user to complete that step in Chrome, then continue after they confirm.

## 4. Available Tool Categories (38 Tools)

- **Interaction:** `computer` (`screenshot` also supports `fullPage: true`, element `ref`/`selector`, and `annotate: true` set-of-marks), `browser_batch`, `wait_for` (`selector`, `text`, `url`, `networkIdle`), `clipboard` (`read`/`write`)
- **DOM & JS:** `read_page`, `find`, `form_input`, `get_page_text`, `javascript_tool`, `extract_table`
- **Navigation & Tabs:** `navigate`, `tabs_context`, `tabs_create`, `tabs_close`, `tabs_activate`, `tabs_group`, `resize_window`, `emulate_device`, `list_frames` (always pass explicit `tabId`; agents never need `tabs_activate` for background work; use `form_input` for `<select>` rather than clicking it)
- **Diagnostics:** `read_console_messages`, `read_network_requests`, `read_network_response`, `network_intercept`, `handle_dialog`
- **Media & Files:** `gif_creator`, `file_upload`, `upload_image`, `page_pdf`
- **Browser Data:** `cookies_manage`, `storage_manage`, `downloads_manage` (`wait` blocks until a download finishes), `history_search`, `bookmarks_manage`
- **Workflows & Scheduling:** `workflow_recorder`, `shortcuts_list`, `shortcuts_execute`, `shortcuts_save`, `shortcuts_delete`
