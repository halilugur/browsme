# Browsme Privacy Policy

**Last Updated:** 2026-11-29

Browsme is a local-first Chrome extension built for browser inspection, workflow automation, and local developer tooling. Protecting your privacy is foundational to its design.

## 1. Zero Data Collection & Zero Telemetry

- Browsme does **not** collect, transmit, sell, or share any personal data, browsing history, page content, screenshots, cookies, form values, or usage analytics to any remote server or third party.
- There are **no** ads, **no** tracking pixels, **no** third-party analytics SDKs, and **no** cloud accounts.

## 2. Where Data Lives

All data accessed or created by Browsme remains **exclusively on your local computer**:

- **Chrome Local Storage (`chrome.storage.local`):** Stores your extension preferences (including the optional local API token), URL allow/block patterns, trusted domains, and saved workflows/shortcuts locally in your browser profile.
- **Chrome Session Storage (`chrome.storage.session`):** Keeps the execution log in memory only, so it survives extension service-worker restarts; it is erased when the browser quits and is never synced. You can export or clear it in the Side Panel.
- **Clipboard:** The clipboard is read or written only when the `clipboard` tool is explicitly invoked; its contents are returned to the caller and never stored or transmitted elsewhere.
- **Settings export** never includes the API token.
- **Loopback / Localhost (`127.0.0.1`) & Native Messaging (`stdio`):** External CLI, MCP, or script integrations only communicate over Chrome Native Messaging (`com.browsme.host`) or a user-configured local WebSocket endpoint (`ws://127.0.0.1:9229/browsme`). Browsme never makes outbound connections to remote servers.
- **Sensitive Input & Log Redaction:** Password/OTP inputs are masked in accessibility tree snapshots and workflow recordings (`{{password}}`), and common secret parameters (`token`, `code`, `authorization`, `api_key`) are redacted from network request diagnostics.

## 3. Permissions & User Control

Every browser capability is invoked strictly when triggered by you in the Side Panel, by a schedule you configured, or through a local bridge session you authorized. You can restrict access to a dedicated `Browsme` tab group, require per-domain or sensitive-tool confirmation, and clear execution logs or trusted domains at any time from **Options** or by uninstalling the extension.

## 4. Open Source Verification & Contact

Browsme is open source under the Apache License 2.0:
https://github.com/halilugur/browsme

Questions or privacy inquiries can be opened as an issue at:
https://github.com/halilugur/browsme/issues
