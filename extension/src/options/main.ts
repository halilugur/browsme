import {
  formatScheduleSummary,
  type AccessScope,
  type BridgeTransportMode,
  type BrowsmeSettings,
  type ExtensionStateSnapshot,
  type PermissionMode
} from "@browsme/shared";
import { brandLogoSvg, icon } from "../ui/icons.js";
import { t as tl } from "../ui/i18n.js";
import { renderNativeSetupCard } from "../ui/nativeSetup.js";

let snapshot: ExtensionStateSnapshot | null = null;
let saveNotice = "";
let copiedSnippet = false;
// Unsaved edits on the page. Background STATE_UPDATED events arrive several times
// per agent tool call; re-rendering would silently discard what the user typed.
let dirty = false;

const GROUP_COLOR_HEX: Record<BrowsmeSettings["defaultGroupColor"], string> = {
  grey: "#64748b",
  blue: "#3b82f6",
  red: "#ef4444",
  yellow: "#eab308",
  green: "#22c55e",
  pink: "#ec4899",
  purple: "#a855f7",
  cyan: "#06b6d4",
  orange: "#f97316"
};

function sendMsg<T = unknown>(msg: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage(msg);
}

async function load(): Promise<void> {
  snapshot = await sendMsg<ExtensionStateSnapshot>({ type: "GET_STATE" });
  render();
}

async function savePatch(patch: Partial<BrowsmeSettings>): Promise<void> {
  await sendMsg({ type: "UPDATE_SETTINGS", settings: patch });
  saveNotice = tl("Settings saved");
  dirty = false;
  await load();
  setTimeout(() => {
    saveNotice = "";
    render();
  }, 2200);
}

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else node.setAttribute(k, v);
  }
  for (const ch of children) {
    node.append(typeof ch === "string" ? document.createTextNode(ch) : ch);
  }
  return node;
}

function makeSwitch(checked: boolean, onChange?: (val: boolean) => void): {
  input: HTMLInputElement;
  node: HTMLLabelElement;
} {
  const input = el("input", { type: "checkbox" });
  input.checked = checked;
  if (onChange) {
    input.addEventListener("change", () => onChange(input.checked));
  }
  const node = el("label", { class: "switch" }, input, el("span", { class: "switch-track" }));
  return { input, node };
}

function render(): void {
  const app = document.getElementById("app");
  if (!app || !snapshot) return;

  const s = snapshot.settings;
  const transportMode = s.bridge.transportMode ?? "native";
  const wsState = snapshot.bridgeStatus.websocket.state;
  const nativeState = snapshot.bridgeStatus.native.state;
  const nativeHttpUrl = snapshot.bridgeStatus.native.httpUrl;
  const wsOff = transportMode === "native" && wsState === "disconnected";
  const version = chrome.runtime?.getManifest?.()?.version ?? "1.0.0";

  // Left Sidebar
  const sidebar = el(
    "aside",
    { class: "sidebar" },
    el(
      "div",
      { class: "brand-block" },
      brandLogoSvg(36),
      el(
        "div",
        {},
        el("h1", { class: "brand-title" }, "Browsme"),
        el("div", { class: "brand-sub" }, `v${version} · Browser Runtime`)
      )
    ),
    el(
      "nav",
      { class: "side-nav" },
      el("a", { href: "#sec-scope" }, icon("tabs", 15), tl("Access & Tabs")),
      el("a", { href: "#sec-permissions" }, icon("shield", 15), tl("Permissions")),
      el("a", { href: "#sec-bridge" }, icon("bridge", 15), tl("Bridge & MCP")),
      el("a", { href: "#sec-indicators" }, icon("eye", 15), tl("Indicators & Idle")),
      el("a", { href: "#sec-backup" }, icon("clock", 15), tl("Schedules & Backup"))
    ),
    el(
      "div",
      { class: "side-status-card" },
      el(
        "div",
        { class: "status-line" },
        el("span", { class: "muted" }, "Native Host"),
        el(
          "span",
          { class: "status-tag" },
          el("span", { class: `dot ${nativeState === "connected" ? "ok" : nativeState === "unavailable" || nativeState === "error" ? "err" : ""}` }),
          nativeState
        )
      ),
      ...(nativeHttpUrl
        ? [el("div", { class: "muted mono", style: "font-size:10.5px;" }, nativeHttpUrl)]
        : []),
      el(
        "div",
        { class: "status-line" },
        el("span", { class: "muted" }, "WebSocket"),
        el(
          "span",
          { class: `status-tag${wsOff ? " muted" : ""}` },
          el("span", { class: `dot ${wsOff ? "" : wsState === "connected" ? "ok" : wsState === "error" ? "err" : ""}` }),
          wsOff ? "off" : wsState
        )
      )
    )
  );

  // 1. Access & Tabs
  let selectedScope: AccessScope = s.accessScope;
  let selectedColor: BrowsmeSettings["defaultGroupColor"] = s.defaultGroupColor;

  const scopeCardsWrap = el("div", { class: "grid-2" });
  const renderScopeCards = () => {
    scopeCardsWrap.replaceChildren(
      ...([
        ["all_tabs", tl("All Open Windows & Tabs"), tl("Full browser access while separating Browsme tabs into a group.")],
        ["tab_group", tl("Isolated Tab Group Only"), tl("Restricts Browsme strictly to tabs inside its managed group.")]
      ] as const).map(([val, title, desc]) => {
        const card = el(
          "div",
          { class: "radio-card", "data-selected": String(selectedScope === val) },
          el("div", { class: "radio-card-title" }, title, selectedScope === val ? icon("check", 14) : ""),
          el("div", { class: "radio-card-desc" }, desc)
        );
        card.addEventListener("click", () => {
          selectedScope = val;
          renderScopeCards();
        });
        return card;
      })
    );
  };
  renderScopeCards();

  const autoGroupSwitch = makeSwitch(s.autoGroupNewTabs);
  const ownTabsSwitch = makeSwitch((s.agentTabPolicy ?? "own_tabs") === "own_tabs");
  const groupTitle = el("input", { type: "text", value: s.defaultGroupTitle });

  const swatchRow = el("div", { class: "swatch-row" });
  const renderSwatches = () => {
    swatchRow.replaceChildren(
      ...(Object.keys(GROUP_COLOR_HEX) as Array<BrowsmeSettings["defaultGroupColor"]>).map((col) => {
        const btn = el("button", {
          type: "button",
          class: "swatch",
          title: col,
          "data-selected": String(selectedColor === col),
          style: `background:${GROUP_COLOR_HEX[col]};`
        });
        btn.addEventListener("click", () => {
          selectedColor = col;
          renderSwatches();
        });
        return btn;
      })
    );
  };
  renderSwatches();

  const saveScopeBtn = el("button", { class: "primary" }, icon("check", 14), tl("Save Access Settings"));
  saveScopeBtn.addEventListener("click", () => {
    void savePatch({
      accessScope: selectedScope,
      autoGroupNewTabs: autoGroupSwitch.input.checked,
      agentTabPolicy: ownTabsSwitch.input.checked ? "own_tabs" : "active_tab",
      defaultGroupTitle: groupTitle.value.trim() || "Browsme",
      defaultGroupColor: selectedColor
    });
  });

  const scopeCard = el(
    "section",
    { class: "card", id: "sec-scope" },
    el(
      "div",
      { class: "card-head" },
      el("h2", {}, icon("tabs", 16), tl("Access & Tab Grouping")),
      el("p", {}, tl("Control which tabs Browsme can reach and how newly opened tabs are organized."))
    ),
    scopeCardsWrap,
    el(
      "label",
      { class: "toggle-item" },
      el(
        "div",
        { class: "toggle-label" },
        el("strong", {}, tl("Agents work only in their own tabs")),
        el(
          "span",
          {},
          tl("Each agent session works only inside its own tab group named after it (e.g. \u201cClaude Code \u00b7 3fa2\u201d) and cannot see or touch your other tabs. To share a tab with an agent, drag it into that group; drag it out to take it back.")
        )
      ),
      ownTabsSwitch.node
    ),
    el(
      "label",
      { class: "toggle-item" },
      el(
        "div",
        { class: "toggle-label" },
        el("strong", {}, tl("Auto-group Browsme tabs")),
        el("span", {}, tl("Place newly opened tabs and popups into a dedicated colored tab group."))
      ),
      autoGroupSwitch.node
    ),
    el(
      "div",
      { class: "grid-2" },
      el("div", { class: "field" }, el("label", {}, tl("Group Title")), groupTitle),
      el("div", { class: "field" }, el("label", {}, tl("Group Color")), swatchRow)
    ),
    el("div", { class: "row" }, saveScopeBtn)
  );

  // 2. Permissions & Domain Rules
  let selectedPermMode: PermissionMode = s.permissionMode;
  const permCardsWrap = el("div", { class: "grid-3" });
  const renderPermCards = () => {
    permCardsWrap.replaceChildren(
      ...([
        ["autonomous", tl("Autonomous"), tl("Runs all tools immediately except blocked URLs.")],
        ["confirm_sensitive", tl("Confirm Sensitive"), tl("Prompts before JS eval, uploads, cookies, storage, or dialogs.")],
        ["ask_per_domain", tl("Ask Per Domain"), tl("Prompts once per domain until trusted.")]
      ] as const).map(([val, title, desc]) => {
        const card = el(
          "div",
          { class: "radio-card", "data-selected": String(selectedPermMode === val) },
          el("div", { class: "radio-card-title" }, title, selectedPermMode === val ? icon("check", 14) : ""),
          el("div", { class: "radio-card-desc" }, desc)
        );
        card.addEventListener("click", () => {
          selectedPermMode = val;
          renderPermCards();
        });
        return card;
      })
    );
  };
  renderPermCards();

  const blockedTa = el("textarea", {
    rows: "4",
    placeholder: "bank.example.com/*\n*.internal.corp/admin/*"
  });
  blockedTa.value = s.blockedUrlPatterns.join("\n");

  const allowedTa = el("textarea", {
    rows: "4",
    placeholder: "localhost/*\n127.0.0.1/*"
  });
  allowedTa.value = s.allowedUrlPatterns.join("\n");

  const savePermBtn = el("button", { class: "primary" }, icon("check", 14), tl("Save Permissions"));
  savePermBtn.addEventListener("click", () => {
    void savePatch({
      permissionMode: selectedPermMode,
      blockedUrlPatterns: parseLines(blockedTa.value),
      allowedUrlPatterns: parseLines(allowedTa.value)
    });
  });

  const clearGrantsBtn = el(
    "button",
    {},
    icon("trash", 13),
    tl("Clear Trusted Domains ({n})", { n: snapshot.grantedDomains.length })
  );
  clearGrantsBtn.addEventListener("click", async () => {
    await sendMsg({ type: "CLEAR_DOMAIN_GRANTS" });
    await load();
  });

  const permCard = el(
    "section",
    { class: "card", id: "sec-permissions" },
    el(
      "div",
      { class: "card-head" },
      el("h2", {}, icon("shield", 16), tl("Permissions & URL Guardrails")),
      el("p", {}, tl("Define approval prompts and wildcard host rules."))
    ),
    permCardsWrap,
    el(
      "div",
      { class: "grid-2" },
      el("div", { class: "field" }, el("label", {}, tl("Blocked URL Patterns")), blockedTa),
      el("div", { class: "field" }, el("label", {}, tl("Always Allowed Patterns")), allowedTa)
    ),
    el("div", { class: "row" }, savePermBtn, clearGrantsBtn)
  );

  // 3. External Bridge & Native Messaging
  let selectedTransport: BridgeTransportMode = s.bridge.transportMode ?? "native";
  const wsUrlInp = el("input", { type: "text", value: s.bridge.wsUrl });
  const wsTokenInp = el("input", {
    type: "password",
    value: s.bridge.authToken,
    placeholder: tl("Optional token")
  });
  const genTokenBtn = el("button", { type: "button" }, icon("refresh", 13), tl("Generate"));
  genTokenBtn.addEventListener("click", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    wsTokenInp.value = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    wsTokenInp.type = "text";
    dirty = true;
  });
  const autoConnSwitch = makeSwitch(s.bridge.autoConnect);
  const nativeHostInp = el("input", { type: "text", value: s.bridge.nativeHostName });

  const saveBridgeBtn = el("button", { class: "primary" }, icon("check", 14), tl("Save Bridge"));
  saveBridgeBtn.addEventListener("click", () => {
    void savePatch({
      bridge: {
        transportMode: selectedTransport,
        wsUrl: wsUrlInp.value.trim() || "ws://127.0.0.1:9229/browsme",
        authToken: wsTokenInp.value,
        autoConnect: autoConnSwitch.input.checked,
        nativeHostName: nativeHostInp.value.trim() || "com.browsme.host"
      }
    });
  });

  const connectBtn = el(
    "button",
    {},
    icon("bridge", 13),
    wsState === "connected" ? tl("Disconnect WebSocket") : tl("Connect WebSocket")
  );
  connectBtn.addEventListener("click", async () => {
    await sendMsg({
      type: wsState === "connected" ? "BRIDGE_DISCONNECT" : "BRIDGE_CONNECT"
    });
    await load();
  });

  const pingNativeBtn = el("button", {}, icon("refresh", 13), tl("Ping Native Host"));
  pingNativeBtn.addEventListener("click", async () => {
    await sendMsg({ type: "NATIVE_PING" });
    await load();
  });

  const transportCardsWrap = el("div", { class: "grid-3" });
  const bridgeDetailsWrap = el("div", { style: "display:flex;flex-direction:column;gap:12px;" });
  const bridgeActionsWrap = el("div", { class: "row" });

  const renderBridgeTransportUi = () => {
    transportCardsWrap.replaceChildren(
      ...([
        ["native", "Native Host", tl("Recommended. Embedded HTTP/CLI/MCP bridge on 127.0.0.1:9229 via Chrome stdio.")],
        ["websocket", "WebSocket", tl("Remote / Docker / standalone bridge daemon mode without Native Host.")],
        ["both", tl("Both"), tl("Run Native Host stdio alongside a standalone WebSocket connection.")]
      ] as Array<[BridgeTransportMode, string, string]>).map(([val, title, desc]) => {
        const card = el(
          "label",
          { class: "radio-card", "data-selected": String(selectedTransport === val) },
          el("input", { type: "radio", name: "bridge-transport", value: val }),
          el("span", { class: "radio-card-title" }, title, selectedTransport === val ? icon("check", 13) : ""),
          el("span", { class: "radio-card-desc" }, desc)
        );
        card.addEventListener("click", () => {
          selectedTransport = val;
          renderBridgeTransportUi();
        });
        return card;
      })
    );

    const detailNodes: HTMLElement[] = [];
    if (selectedTransport !== "websocket") {
      const nativeInfoText = snapshot?.bridgeStatus.native.lastError
        ? snapshot.bridgeStatus.native.lastError
        : nativeHttpUrl
          ? tl("Embedded HTTP / CLI / MCP endpoint listening at {url}", { url: nativeHttpUrl })
          : tl("Chrome starts com.browsme.host automatically and exposes http://127.0.0.1:9229.");
      detailNodes.push(
        el(
          "div",
          { class: "field" },
          el("label", {}, tl("Native Messaging Host")),
          nativeHostInp,
          el(
            "span",
            {
              class: "muted",
              style: snapshot?.bridgeStatus.native.lastError ? "color:var(--err);font-size:11.5px;" : "font-size:11.5px;"
            },
            nativeInfoText
          ),
          ...((): HTMLElement[] => {
            const card = renderNativeSetupCard(snapshot?.bridgeStatus.native.lastError);
            return card ? [card] : [];
          })()
        )
      );
    }

    if (selectedTransport !== "native") {
      detailNodes.push(
        el(
          "div",
          { class: "grid-2" },
          el("div", { class: "field" }, el("label", {}, tl("WebSocket Bridge URL")), wsUrlInp)
        ),
        el(
          "label",
          { class: "toggle-item" },
          el(
            "div",
            { class: "toggle-label" },
            el("strong", {}, tl("Auto-connect WebSocket on startup")),
            el("span", {}, tl("Enable when running a persistent external WebSocket daemon."))
          ),
          autoConnSwitch.node
        )
      );
    }

    detailNodes.push(
      el(
        "div",
        { class: "field" },
        el("label", {}, tl("API Token (HTTP / CLI / MCP / WebSocket)")),
        el("div", { class: "row" }, wsTokenInp, genTokenBtn),
        el(
          "span",
          { class: "muted", style: "font-size:11.5px;" },
          tl("When set, every local bridge request must send this token. Use it as BROWSME_TOKEN for the CLI and MCP server. Empty = any local process may control the browser.")
        )
      )
    );
    bridgeDetailsWrap.replaceChildren(...detailNodes);
    bridgeActionsWrap.replaceChildren(
      saveBridgeBtn,
      ...(selectedTransport !== "websocket" ? [pingNativeBtn] : []),
      ...(selectedTransport !== "native" ? [connectBtn] : [])
    );
  };
  renderBridgeTransportUi();

  const protocolExample = JSON.stringify(
    {
      type: "tool_request",
      id: "req-1",
      tool: "read_page",
      args: { filter: "interactive" }
    },
    null,
    2
  );
  const copySnippetBtn = el(
    "button",
    { type: "button", class: "copy-code-btn" },
    icon(copiedSnippet ? "check" : "copy", 12),
    copiedSnippet ? tl("Copied") : tl("Copy")
  );
  copySnippetBtn.addEventListener("click", () => {
    void navigator.clipboard.writeText(protocolExample);
    copiedSnippet = true;
    render();
    setTimeout(() => {
      copiedSnippet = false;
      render();
    }, 1500);
  });

  const bridgeCard = el(
    "section",
    { class: "card", id: "sec-bridge" },
    el(
      "div",
      { class: "card-head" },
      el("h2", {}, icon("bridge", 16), tl("External Bridge & Native Messaging")),
      el("p", {}, tl("Native Host serves the local HTTP/CLI/MCP bridge on http://127.0.0.1:9229 automatically without a separate daemon."))
    ),
    transportCardsWrap,
    bridgeDetailsWrap,
    bridgeActionsWrap,
    el(
      "div",
      { class: "field" },
      el("label", {}, tl("JSON-RPC Tool Request Envelope")),
      el("div", { class: "code-box" }, el("pre", {}, protocolExample), copySnippetBtn)
    )
  );

  // 4. Visual Indicators & Idle Cleanup
  const glowSw = makeSwitch(s.indicators.showGlowBorder);
  const bannerSw = makeSwitch(s.indicators.showStatusBanner ?? true);
  const cursorSw = makeSwitch(s.indicators.showPhantomCursor);
  const labelsSw = makeSwitch(s.indicators.showActionLabels);
  const redactSw = makeSwitch(s.indicators.redactSensitiveFields);

  const autoHideInp = el("input", {
    type: "number",
    min: "0",
    value: String(Math.round((s.indicators.autoHideAfterIdleMs ?? 30_000) / 1000))
  });
  const autoDetachInp = el("input", {
    type: "number",
    min: "0",
    value: String(s.indicators.autoDetachDebuggerSec ?? 60)
  });
  const autoCloseInp = el("input", {
    type: "number",
    min: "0",
    value: String(s.indicators.autoCloseAgentTabsSec ?? 0)
  });

  const saveVisualsBtn = el("button", { class: "primary" }, icon("check", 14), tl("Save Indicator Settings"));
  saveVisualsBtn.addEventListener("click", () => {
    const hideSec = Math.max(0, Number(autoHideInp.value) || 0);
    const detachSec = Math.max(0, Number(autoDetachInp.value) || 0);
    const closeSec = Math.max(0, Number(autoCloseInp.value) || 0);
    void savePatch({
      indicators: {
        showGlowBorder: glowSw.input.checked,
        showStatusBanner: bannerSw.input.checked,
        showPhantomCursor: cursorSw.input.checked,
        showActionLabels: labelsSw.input.checked,
        redactSensitiveFields: redactSw.input.checked,
        playNotificationSound: false,
        autoHideAfterIdleMs: hideSec * 1000,
        autoDetachDebuggerSec: detachSec,
        autoCloseAgentTabsSec: closeSec
      }
    });
  });

  const mkToggleRow = (title: string, desc: string, sw: HTMLLabelElement) =>
    el(
      "label",
      { class: "toggle-item" },
      el("div", { class: "toggle-label" }, el("strong", {}, title), el("span", {}, desc)),
      sw
    );

  const visualsCard = el(
    "section",
    { class: "card", id: "sec-indicators" },
    el(
      "div",
      { class: "card-head" },
      el("h2", {}, icon("eye", 16), tl("Visual Indicators & Idle Cleanup")),
      el("p", {}, tl("Configure on-page overlays and automatic detach/tab cleanup when automation finishes."))
    ),
    mkToggleRow("Viewport border glow", tl("Highlights active external automation around the page edge."), glowSw.node),
    mkToggleRow("Status banner pill", "Shows what the agent is doing (e.g. \u201cClicking\u201d) with a Stop button at the top of the page.", bannerSw.node),
    mkToggleRow("Phantom cursor & click ripples", tl("Animates cursor travel before clicks and scrolls."), cursorSw.node),
    mkToggleRow("Floating action labels", tl("Displays brief action captions near the cursor."), labelsSw.node),
    mkToggleRow("Redact sensitive inputs", tl("Masks passwords and OTP fields in the accessibility tree."), redactSw.node),
    el(
      "div",
      { class: "grid-3" },
      el("div", { class: "field" }, el("label", {}, tl("Auto-hide indicators (sec)")), autoHideInp),
      el("div", { class: "field" }, el("label", {}, tl("Auto-detach debugger (sec, 0=stay)")), autoDetachInp),
      el("div", { class: "field" }, el("label", {}, tl("Auto-close agent tabs (sec, 0=stay)")), autoCloseInp)
    ),
    el("div", { class: "row" }, saveVisualsBtn)
  );

  // 5. Schedules & Backup
  const exportBtn = el("button", {}, icon("download", 14), tl("Export Settings JSON"));
  exportBtn.addEventListener("click", () => {
    // Never write the bridge auth token into a file that may be shared.
    const exported = {
      ...s,
      bridge: { ...s.bridge, authToken: s.bridge.authToken ? "<redacted>" : "" }
    };
    const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: "browsme-settings.json" });
    a.click();
    URL.revokeObjectURL(url);
  });

  const shortcutRows = snapshot.shortcuts.map((sc) => {
    const delBtn = el("button", { class: "danger" }, icon("trash", 12), tl("Delete"));
    delBtn.addEventListener("click", async () => {
      await sendMsg({ type: "SHORTCUT_DELETE", id: sc.id });
      await load();
    });
    const nextStr = sc.schedule?.nextRunAt
      ? ` · Next: ${new Date(sc.schedule.nextRunAt).toLocaleString()}`
      : "";
    return el(
      "div",
      { class: "shortcut-row" },
      el(
        "div",
        {},
        el("strong", {}, sc.name),
        el("div", { class: "muted" }, `${sc.steps.length} steps · ${formatScheduleSummary(sc.schedule)}${nextStr}`)
      ),
      delBtn
    );
  });

  const backupCard = el(
    "section",
    { class: "card", id: "sec-backup" },
    el(
      "div",
      { class: "card-head" },
      el("h2", {}, icon("clock", 16), tl("Scheduled Shortcuts & Backup")),
      el("p", {}, tl("{n} saved workflow shortcut(s).", { n: snapshot.shortcuts.length }))
    ),
    ...shortcutRows,
    el("div", { class: "row" }, exportBtn)
  );

  const mainCol = el(
    "div",
    { class: "content" },
    el(
      "header",
      { class: "page-header" },
      el("h1", {}, tl("Extension Settings")),
      el("p", {}, tl("Configure browser access boundaries, security policies, local bridge connectivity, and idle behavior."))
    ),
    scopeCard,
    permCard,
    bridgeCard,
    visualsCard,
    backupCard
  );

  const layout = el("div", { class: "layout" }, sidebar, mainCol);
  if (saveNotice) {
    layout.append(el("div", { class: "toast" }, icon("check", 14), saveNotice));
  }

  app.replaceChildren(layout);
}

document.addEventListener("input", (e) => {
  if ((e.target as HTMLElement | null)?.closest?.(".content")) dirty = true;
});
document.addEventListener(
  "click",
  (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest?.(".radio-card, .swatch")) dirty = true;
  },
  true
);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== "STATE_UPDATED") return;
  if (dirty) return;
  void load();
});

void load();
