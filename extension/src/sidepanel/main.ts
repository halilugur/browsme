import {
  TOOL_DEFINITIONS,
  compileRecordedEventsToSteps,
  formatScheduleSummary,
  type ConsoleMessageEntry,
  type ExtensionStateSnapshot,
  type FrameInfo,
  type JsDialogInfo,
  type NetworkRequestEntry,
  type ScheduleConfig,
  type ScheduleFrequency,
  type TabInfo,
  type ToolCategory,
  type ToolDefinition,
  type ToolResult
} from "@browsme/shared";
import { brandLogoSvg, icon } from "../ui/icons.js";
import { t as tl } from "../ui/i18n.js";
import { renderNativeSetupCard } from "../ui/nativeSetup.js";

type MainTab = "tools" | "inspector" | "flows" | "activity";
type InspectorTab = "tabs" | "console" | "network" | "dialogs";

interface UiState {
  activeTab: MainTab;
  inspectorTab: InspectorTab;
  snapshot: ExtensionStateSnapshot | null;
  tabs: TabInfo[];
  selectedTabId: number | undefined;
  frames: FrameInfo[];
  consoleMessages: ConsoleMessageEntry[];
  networkRequests: NetworkRequestEntry[];
  dialogs: JsDialogInfo[];
  toolSearch: string;
  toolCategory: ToolCategory | "all";
  toolPickerOpen: boolean;
  selectedToolName: string;
  rawJsonMode: boolean;
  rawJsonText: string;
  formValues: Record<string, string>;
  runningTool: boolean;
  lastResult: ToolResult | null;
  lastResultDurationMs: number | null;
  copiedResult: boolean;
  hoverCoord: string;
  consoleFilter: string;
  networkFilter: string;
  shortcutName: string;
  shortcutStepsJson: string;
  workflowShortcutName: string;
  schedEnabled: boolean;
  schedFreq: ScheduleFrequency;
  schedIntervalMin: string;
  schedTimeOfDay: string;
  schedDayOfWeek: string;
  schedDayOfMonth: string;
  schedMonth: string;
  schedRunAt: string;
}

const initialTab: MainTab = (["tools", "inspector", "flows", "activity"] as const).includes(
  location.hash.slice(1) as MainTab
)
  ? (location.hash.slice(1) as MainTab)
  : "tools";

const state: UiState = {
  activeTab: initialTab,
  inspectorTab: "tabs",
  snapshot: null,
  tabs: [],
  selectedTabId: undefined,
  frames: [],
  consoleMessages: [],
  networkRequests: [],
  dialogs: [],
  toolSearch: "",
  toolCategory: "all",
  toolPickerOpen: true,
  selectedToolName: "computer",
  rawJsonMode: false,
  rawJsonText: JSON.stringify({ action: "screenshot", scale: 1 }, null, 2),
  formValues: { action: "screenshot", scale: "1" },
  runningTool: false,
  lastResult: null,
  lastResultDurationMs: null,
  copiedResult: false,
  hoverCoord: "",
  consoleFilter: "",
  networkFilter: "",
  shortcutName: "",
  shortcutStepsJson: JSON.stringify(
    [
      { tool: "navigate", args: { url: "https://example.com" } },
      { tool: "get_page_text", args: {} }
    ],
    null,
    2
  ),
  workflowShortcutName: "",
  schedEnabled: false,
  schedFreq: "daily",
  schedIntervalMin: "30",
  schedTimeOfDay: "09:00",
  schedDayOfWeek: "1",
  schedDayOfMonth: "1",
  schedMonth: "1",
  schedRunAt: ""
};

function sendMsg<T = unknown>(msg: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage(msg);
}

function getSelectedToolDef(): ToolDefinition {
  return (
    TOOL_DEFINITIONS.find((t) => t.name === state.selectedToolName) ??
    TOOL_DEFINITIONS[0]!
  );
}

function selectTool(name: string): void {
  state.selectedToolName = name;
  const def = getSelectedToolDef();
  const defaults: Record<string, string> = {};
  const objDefaults: Record<string, unknown> = {};
  if (def.inputSchema.properties.tabId && state.selectedTabId !== undefined) {
    defaults.tabId = String(state.selectedTabId);
    objDefaults.tabId = state.selectedTabId;
  }
  if (def.inputSchema.properties.action?.enum?.[0]) {
    const first = def.inputSchema.properties.action.enum[0];
    defaults.action = first;
    objDefaults.action = first;
  }
  state.formValues = defaults;
  state.rawJsonText = JSON.stringify(objDefaults, null, 2);
  render();
}

function buildToolArgsFromUi(): Record<string, unknown> {
  if (state.rawJsonMode) {
    return JSON.parse(state.rawJsonText || "{}") as Record<string, unknown>;
  }
  const def = getSelectedToolDef();
  const out: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(def.inputSchema.properties)) {
    const raw = state.formValues[key];
    if (raw === undefined || raw.trim() === "") continue;
    const types = Array.isArray(prop.type) ? prop.type : [prop.type || "string"];
    if (types.includes("number") && !Number.isNaN(Number(raw)) && !types.includes("string")) {
      out[key] = Number(raw);
    } else if (types.includes("boolean") && (raw === "true" || raw === "false") && !types.includes("string")) {
      out[key] = raw === "true";
    } else if (types.includes("array") || types.includes("object")) {
      out[key] = JSON.parse(raw);
    } else if (key === "value" && (raw === "true" || raw === "false")) {
      out[key] = raw === "true";
    } else {
      out[key] = raw;
    }
  }
  if (def.inputSchema.properties.tabId && out.tabId === undefined && state.selectedTabId !== undefined) {
    out.tabId = state.selectedTabId;
  }
  return out;
}

async function refreshAll(): Promise<void> {
  try {
    const [snap, tabsResp] = await Promise.all([
      sendMsg<ExtensionStateSnapshot>({ type: "GET_STATE" }),
      sendMsg<{ tabs: TabInfo[]; activeTabId?: number }>({ type: "GET_TABS" })
    ]);
    state.snapshot = snap;
    state.tabs = tabsResp?.tabs ?? [];
    if (
      state.selectedTabId === undefined ||
      !state.tabs.some((t) => t.id === state.selectedTabId)
    ) {
      state.selectedTabId = tabsResp?.activeTabId ?? state.tabs[0]?.id;
    }
  } catch {
    // Ignore transient reload
  }
  renderPreservingInput();
}

async function refreshInspectorData(): Promise<void> {
  const tabId = state.selectedTabId;
  if (tabId === undefined) return;
  try {
    if (state.inspectorTab === "tabs") {
      const res = await sendMsg<ToolResult<{ frames?: FrameInfo[] }>>({
        type: "EXECUTE_TOOL",
        tool: "list_frames",
        args: { tabId },
        source: "sidepanel"
      });
      state.frames = res?.data?.frames ?? [];
    } else if (state.inspectorTab === "console") {
      const res = await sendMsg<{ messages: ConsoleMessageEntry[] }>({
        type: "GET_CONSOLE",
        tabId
      });
      state.consoleMessages = res?.messages ?? [];
    } else if (state.inspectorTab === "network") {
      const res = await sendMsg<{ requests: NetworkRequestEntry[] }>({
        type: "GET_NETWORK",
        tabId
      });
      state.networkRequests = res?.requests ?? [];
    } else if (state.inspectorTab === "dialogs") {
      const res = await sendMsg<{ dialogs: JsDialogInfo[] }>({
        type: "GET_DIALOGS",
        tabId
      });
      state.dialogs = res?.dialogs ?? [];
    }
  } catch {
    // Ignore
  }
  render();
}

async function runSelectedTool(): Promise<void> {
  state.runningTool = true;
  state.copiedResult = false;
  render();
  const t0 = Date.now();
  try {
    const args = buildToolArgsFromUi();
    const res = await sendMsg<ToolResult>({
      type: "EXECUTE_TOOL",
      tool: state.selectedToolName,
      args,
      source: "sidepanel"
    });
    state.lastResult = res;
    state.lastResultDurationMs = Date.now() - t0;
  } catch (err) {
    state.lastResult = {
      success: false,
      error: err instanceof Error ? err.message : String(err)
    };
    state.lastResultDurationMs = Date.now() - t0;
  } finally {
    state.runningTool = false;
    await refreshAll();
  }
}

async function quickScreenshot(): Promise<void> {
  state.activeTab = "tools";
  state.selectedToolName = "computer";
  state.rawJsonMode = true;
  state.rawJsonText = JSON.stringify(
    { action: "screenshot", tabId: state.selectedTabId, scale: 1 },
    null,
    2
  );
  await runSelectedTool();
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

function makeSwitch(checked: boolean, onChange: (val: boolean) => void): HTMLLabelElement {
  const inp = el("input", { type: "checkbox" });
  inp.checked = checked;
  inp.addEventListener("change", () => onChange(inp.checked));
  return el("label", { class: "switch" }, inp, el("span", { class: "switch-track" }));
}

function renderTopBar(): HTMLElement {
  const snap = state.snapshot;
  const mode = snap?.settings.bridge.transportMode ?? "native";
  const wsState = snap?.bridgeStatus.websocket.state ?? "disconnected";
  const nativeState = snap?.bridgeStatus.native.state ?? "disconnected";
  const wsUrl = snap?.bridgeStatus.websocket.url ?? "";
  const wsErr = snap?.bridgeStatus.websocket.lastError;
  const nativeHttpUrl = snap?.bridgeStatus.native.httpUrl;
  const nativeErr = snap?.bridgeStatus.native.lastError;

  const nativeTitle = nativeErr
    ? `Native Host (${nativeState})\n${nativeErr}`
    : nativeHttpUrl
      ? `Native Host (${nativeState}) · ${nativeHttpUrl}`
      : tl("Native Host: {state} (click to ping)", { state: nativeState });

  const nativePill = el(
    "button",
    {
      class: "status-pill",
      "data-state": nativeState,
      title: nativeTitle
    },
    el("span", { class: "status-dot" }),
    "Native"
  );
  nativePill.addEventListener("click", async () => {
    await sendMsg({ type: "NATIVE_PING" });
    await refreshAll();
  });

  const wsPill = el(
    "button",
    {
      class: "status-pill",
      "data-state": wsState,
      title: wsErr
        ? `${wsUrl}\n${wsErr}`
        : `${wsUrl} (${wsState === "connected" ? "click to disconnect" : "click to connect"})`
    },
    el("span", { class: "status-dot" }),
    "WS"
  );
  wsPill.addEventListener("click", async () => {
    await sendMsg({
      type: wsState === "connected" ? "BRIDGE_DISCONNECT" : "BRIDGE_CONNECT"
    });
    await refreshAll();
  });

  const gearBtn = el(
    "button",
    { class: "btn-icon-sm btn-ghost", title: tl("Open Settings") },
    icon("settings", 14)
  );
  gearBtn.addEventListener("click", () => {
    void sendMsg({ type: "OPEN_OPTIONS" });
  });

  const showWsPill = mode !== "native" || wsState !== "disconnected";

  const row1 = el(
    "div",
    { class: "topbar-row" },
    el("div", { class: "brand" }, brandLogoSvg(22), el("span", { class: "brand-name" }, "Browsme")),
    el("div", { class: "status-group" }, nativePill, ...(showWsPill ? [wsPill] : []), gearBtn)
  );

  const tabSelect = el("select", { class: "tab-select", "aria-label": tl("Target tab") });
  for (const t of state.tabs) {
    let host = "";
    try {
      host = new URL(t.url).hostname.replace(/^www\./, "");
    } catch {
      host = "";
    }
    const label = t.title ? `${t.title.slice(0, 32)}${host ? ` — ${host}` : ""}` : t.url || "Tab";
    const opt = el("option", { value: String(t.id) }, `[${t.id}] ${label}`);
    if (t.id === state.selectedTabId) opt.selected = true;
    tabSelect.append(opt);
  }
  tabSelect.addEventListener("change", () => {
    state.selectedTabId = Number(tabSelect.value);
    if (state.activeTab === "inspector") void refreshInspectorData();
    else render();
  });

  const refreshBtn = el(
    "button",
    { class: "btn-icon", title: tl("Refresh tabs") },
    icon("refresh", 13)
  );
  refreshBtn.addEventListener("click", () => void refreshAll());

  const shotBtn = el(
    "button",
    { class: "btn-sm btn-primary", style: "height:30px;", title: tl("Capture screenshot") },
    icon("camera", 13),
    tl("Capture")
  );
  shotBtn.addEventListener("click", () => void quickScreenshot());

  const stopBtn = el(
    "button",
    { class: "btn-icon btn-danger", title: tl("Stop running automation") },
    icon("stop", 12)
  );
  stopBtn.addEventListener("click", async () => {
    await sendMsg({ type: "STOP_AGENT" });
    await refreshAll();
  });

  const row2 = el(
    "div",
    { class: "topbar-row" },
    el(
      "div",
      { class: "tab-select-wrap" },
      tabSelect,
      el("span", { class: "tab-select-chevron" }, icon("chevronDown", 13))
    ),
    refreshBtn,
    shotBtn,
    stopBtn
  );

  return el("header", { class: "topbar" }, row1, row2, renderActivityStrip());
}

function formatAgo(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  return `${Math.round(min / 60)}h`;
}

/**
 * Always-visible answer to "is the agent doing something right now?": shows the
 * tool currently running for an external agent (MCP/CLI/WS/shortcut) and on
 * which tab, or how long ago the last action happened.
 */
function renderActivityStrip(): HTMLElement {
  const snap = state.snapshot;
  const running = (snap?.activeTools ?? []).filter((a) => a.source !== "sidepanel");
  const latest = running[running.length - 1];
  const strip = el("div", {
    class: "activity-strip",
    id: "activity-strip",
    "data-running": latest ? "true" : "false",
    role: "status",
    "aria-live": "polite"
  });
  let text: string;
  if (latest) {
    const tab = state.tabs.find((t) => t.id === latest.tabId);
    const where =
      latest.tabId !== undefined
        ? tl(" · tab #{id}{title}", { id: latest.tabId, title: tab?.title ? ` (${tab.title.slice(0, 28)})` : "" })
        : "";
    const extra = running.length > 1 ? ` +${running.length - 1}` : "";
    text = latest.session
      ? tl("Agent active ({session}): {label}{where} · {ago}{extra}", {
          session: latest.session,
          label: tl(latest.label),
          where,
          ago: formatAgo(Date.now() - latest.startedAt),
          extra
        })
      : tl("Agent active: {label}{where} · {ago} · via {source}{extra}", {
          label: tl(latest.label),
          where,
          ago: formatAgo(Date.now() - latest.startedAt),
          source: latest.source,
          extra
        });
  } else if (snap?.lastActivityAt) {
    text = tl("Agent idle · last action {ago} ago", { ago: formatAgo(Date.now() - snap.lastActivityAt) });
  } else {
    text = tl("Agent idle · no actions yet in this session");
  }
  if (snap?.agentPaused) {
    strip.setAttribute("data-paused", "true");
    text = tl("Paused — you have control. Agent calls wait until you resume.");
  }
  strip.append(el("span", { class: "activity-dot" }), el("span", { class: "activity-text", title: text }, text));
  const pauseBtn = el(
    "button",
    { class: "activity-go", title: snap?.agentPaused ? tl("Hand control back to the agent") : tl("Pause the agent and take control") },
    snap?.agentPaused ? tl("Resume") : tl("Take over")
  );
  pauseBtn.addEventListener("click", async () => {
    await sendMsg({ type: snap?.agentPaused ? "RESUME_AGENT" : "PAUSE_AGENT" });
    await refreshAll();
  });
  strip.append(pauseBtn);
  if (latest?.tabId !== undefined) {
    const goBtn = el("button", { class: "activity-go", title: tl("Show the tab the agent is working in") }, tl("Show"));
    const targetTabId = latest.tabId;
    goBtn.addEventListener("click", async () => {
      await sendMsg({
        type: "EXECUTE_TOOL",
        tool: "tabs_activate",
        args: { tabId: targetTabId, bringToFront: true },
        source: "sidepanel"
      });
      state.selectedTabId = targetTabId;
      await refreshAll();
    });
    strip.append(goBtn);
  }
  return strip;
}

function isEditingField(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !document.getElementById("app")?.contains(active)) return false;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) return true;
  if (active instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit"].includes(active.type);
  }
  return active.isContentEditable;
}

let pendingRender = false;

/** Background updates must not wipe what the user is typing in the panel. */
function renderPreservingInput(): void {
  if (isEditingField()) {
    pendingRender = true;
    const strip = document.getElementById("activity-strip");
    strip?.replaceWith(renderActivityStrip());
    return;
  }
  pendingRender = false;
  render();
}

document.addEventListener("focusout", () => {
  setTimeout(() => {
    if (pendingRender && !isEditingField()) {
      pendingRender = false;
      render();
    }
  }, 0);
});

setInterval(() => {
  const strip = document.getElementById("activity-strip");
  if (strip && document.visibilityState === "visible") strip.replaceWith(renderActivityStrip());
}, 1000);

function renderTabsBar(): HTMLElement {
  const pendingCount = state.snapshot?.pendingPermissions.length ?? 0;
  const items: Array<{ id: MainTab; label: string; count?: number }> = [
    { id: "tools", label: tl("Tools"), count: TOOL_DEFINITIONS.length },
    { id: "inspector", label: tl("Inspect") },
    { id: "flows", label: tl("Flows") },
    { id: "activity", label: tl("Activity"), count: pendingCount > 0 ? pendingCount : undefined }
  ];

  const seg = el("div", { class: "segmented" });
  for (const item of items) {
    const btn = el(
      "button",
      { class: `seg-btn ${state.activeTab === item.id ? "active" : ""}` },
      item.label,
      ...(item.count !== undefined
        ? [el("span", { class: "seg-count" }, String(item.count))]
        : [])
    );
    btn.addEventListener("click", () => {
      state.activeTab = item.id;
      if (item.id === "inspector") void refreshInspectorData();
      else render();
    });
    seg.append(btn);
  }
  return el("nav", { class: "nav-wrap" }, seg);
}

function renderToolsTab(): HTMLElement {
  const container = el("div", { class: "panel-body" });

  const nativeCard =
    (state.snapshot?.settings.bridge.transportMode ?? "native") !== "websocket"
      ? renderNativeSetupCard(state.snapshot?.bridgeStatus.native.lastError)
      : null;
  if (nativeCard) container.append(nativeCard);

  const pending = state.snapshot?.pendingPermissions ?? [];
  if (pending.length > 0) {
    const reviewBtn = el("button", { class: "btn-sm btn-primary" }, tl("Review"));
    reviewBtn.addEventListener("click", () => {
      state.activeTab = "activity";
      render();
    });
    container.append(
      el(
        "div",
        { class: "card perm-banner" },
        el(
          "div",
          { class: "row-top" },
          el("span", { class: "card-title" }, icon("shield", 14), tl("{n} approval waiting", { n: pending.length })),
          reviewBtn
        )
      )
    );
  }

  // Catalog card (collapsible so runner has plenty of room)
  const searchInput = el("input", {
    type: "search",
    class: "search-input",
    placeholder: tl("Search {n} tools...", { n: TOOL_DEFINITIONS.length }),
    value: state.toolSearch
  });
  searchInput.addEventListener("input", () => {
    state.toolSearch = searchInput.value;
    state.toolPickerOpen = true;
    render();
  });

  const categories: Array<ToolCategory | "all"> = [
    "all",
    "interaction",
    "dom",
    "navigation",
    "diagnostics",
    "media",
    "browser_data",
    "shortcuts"
  ];
  const chips = el("div", { class: "chip-scroll" });
  for (const cat of categories) {
    const label = cat === "browser_data" ? "data" : cat;
    const chip = el("span", { class: `chip ${state.toolCategory === cat ? "active" : ""}` }, label);
    chip.addEventListener("click", () => {
      state.toolCategory = cat;
      state.toolPickerOpen = true;
      render();
    });
    chips.append(chip);
  }

  const q = state.toolSearch.trim().toLowerCase();
  const filtered = TOOL_DEFINITIONS.filter((t) => {
    if (state.toolCategory !== "all" && t.category !== state.toolCategory) return false;
    if (!q) return true;
    return t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q);
  });

  const collapseBtn = el(
    "button",
    { class: "btn-sm btn-ghost" },
    state.toolPickerOpen ? tl("Hide list") : tl("Browse")
  );
  collapseBtn.addEventListener("click", () => {
    state.toolPickerOpen = !state.toolPickerOpen;
    render();
  });

  const catalogCard = el(
    "div",
    { class: "card" },
    el(
      "div",
      { class: "card-header" },
      el("span", { class: "card-title" }, icon("sliders", 14), tl("Tool Catalog")),
      collapseBtn
    ),
    el("div", { class: "search-wrap" }, el("span", { class: "search-icon" }, icon("search", 13)), searchInput),
    chips
  );

  if (state.toolPickerOpen) {
    const list = el("div", { class: "tool-list" });
    for (const t of filtered) {
      const row = el(
        "button",
        { class: `tool-row ${t.name === state.selectedToolName ? "active" : ""}` },
        el("span", { class: "risk-dot", "data-risk": t.riskLevel }),
        el(
          "div",
          { class: "tool-row-main" },
          el("span", { class: "tool-row-name" }, t.name),
          el("span", { class: "tool-row-desc" }, t.description)
        )
      );
      row.addEventListener("click", () => selectTool(t.name));
      list.append(row);
    }
    if (filtered.length === 0) {
      list.append(el("div", { class: "empty-state" }, tl("No tools match your search.")));
    }
    catalogCard.append(list);
  }

  container.append(catalogCard);

  // Runner Card
  const def = getSelectedToolDef();
  const formBtn = el("button", { class: !state.rawJsonMode ? "active" : "" }, tl("Form"));
  formBtn.addEventListener("click", () => {
    state.rawJsonMode = false;
    render();
  });
  const jsonBtn = el("button", { class: state.rawJsonMode ? "active" : "" }, "JSON");
  jsonBtn.addEventListener("click", () => {
    if (!state.rawJsonMode) {
      try {
        state.rawJsonText = JSON.stringify(buildToolArgsFromUi(), null, 2);
      } catch {
        // Ignore
      }
    }
    state.rawJsonMode = true;
    render();
  });

  const runnerCard = el(
    "div",
    { class: "card" },
    el(
      "div",
      { class: "card-header" },
      el(
        "span",
        { class: "card-title mono" },
        el("span", { class: "risk-dot", "data-risk": def.riskLevel }),
        def.name
      ),
      el("div", { class: "mode-switch" }, formBtn, jsonBtn)
    ),
    el("div", { class: "muted" }, def.description)
  );

  if (state.rawJsonMode) {
    const ta = el("textarea", { rows: "6" });
    ta.value = state.rawJsonText;
    ta.addEventListener("input", () => {
      state.rawJsonText = ta.value;
    });
    runnerCard.append(ta);
  } else {
    for (const [key, prop] of Object.entries(def.inputSchema.properties)) {
      const req = def.inputSchema.required.includes(key);
      const types = Array.isArray(prop.type) ? prop.type : [prop.type || "string"];
      const typeStr = types.join(" | ");

      if (types.length === 1 && types[0] === "boolean") {
        const current = state.formValues[key] === "true";
        runnerCard.append(
          el(
            "label",
            { class: "toggle-row" },
            el("span", {}, key, ...(req ? [el("span", { class: "req-star" }, "*")] : [])),
            makeSwitch(current, (checked) => {
              state.formValues[key] = String(checked);
            })
          )
        );
        continue;
      }

      const lbl = el(
        "div",
        { class: "field-label" },
        el("span", {}, key, ...(req ? [el("span", { class: "req-star" }, "*")] : [])),
        el("span", { class: "field-type" }, typeStr)
      );

      let control: HTMLElement;
      if (prop.enum) {
        const sel = el("select");
        sel.append(el("option", { value: "" }, tl("Select option...")));
        for (const optVal of prop.enum) {
          const opt = el("option", { value: optVal }, optVal);
          if (state.formValues[key] === optVal) opt.selected = true;
          sel.append(opt);
        }
        sel.addEventListener("change", () => {
          state.formValues[key] = sel.value;
        });
        control = sel;
      } else {
        const inp = el("input", {
          type: "text",
          placeholder: prop.description?.slice(0, 64) ?? "",
          value:
            state.formValues[key] ??
            (key === "tabId" && state.selectedTabId !== undefined
              ? String(state.selectedTabId)
              : "")
        });
        inp.addEventListener("input", () => {
          state.formValues[key] = inp.value;
        });
        control = inp;
      }
      runnerCard.append(el("div", { class: "field" }, lbl, control));
    }
  }

  const runBtn = el(
    "button",
    { class: "btn-md btn-primary", style: "width:100%;" },
    icon("play", 13),
    state.runningTool ? tl("Running...") : tl("Run {name}", { name: def.name })
  );
  runBtn.disabled = state.runningTool;
  runBtn.addEventListener("click", () => void runSelectedTool());
  runnerCard.append(runBtn);
  container.append(runnerCard);

  // Result Card
  if (state.lastResult) {
    const res = state.lastResult;
    const statusBadge = el(
      "span",
      { class: `badge ${res.success ? "ok" : "err"}` },
      res.success ? "OK" : res.errorCode || "ERROR"
    );
    const durBadge = el("span", { class: "badge" }, `${state.lastResultDurationMs ?? 0}ms`);
    const copyBtn = el(
      "button",
      { class: "btn-sm" },
      icon(state.copiedResult ? "check" : "copy", 12),
      state.copiedResult ? tl("Copied") : tl("Copy")
    );
    copyBtn.addEventListener("click", () => {
      void navigator.clipboard.writeText(
        res.output || res.error || JSON.stringify(res.data, null, 2)
      );
      state.copiedResult = true;
      render();
      setTimeout(() => {
        state.copiedResult = false;
        render();
      }, 1500);
    });

    const resultCard = el(
      "div",
      { class: "card" },
      el(
        "div",
        { class: "card-header" },
        el("div", { style: "display:flex;gap:6px;align-items:center;" }, statusBadge, durBadge),
        copyBtn
      )
    );

    if (res.images?.length) {
      for (const imgData of res.images) {
        const wrap = el("div", { class: "shot-wrap" });
        const img = el("img", {
          src: `data:${imgData.mimeType};base64,${imgData.data}`,
          alt: tl("Captured browser viewport")
        });
        const vpW = Number(
          (res.data as { viewportWidth?: number })?.viewportWidth || imgData.width || 1280
        );
        const vpH = Number(
          (res.data as { viewportHeight?: number })?.viewportHeight || imgData.height || 800
        );
        const hud = el("div", { class: "shot-hud" }, state.hoverCoord || tl("Click image to copy [x, y]"));

        img.addEventListener("mousemove", (ev) => {
          const rect = img.getBoundingClientRect();
          const x = Math.round(((ev.clientX - rect.left) / rect.width) * vpW);
          const y = Math.round(((ev.clientY - rect.top) / rect.height) * vpH);
          hud.textContent = `${x}, ${y} px`;
        });
        img.addEventListener("click", (ev) => {
          const rect = img.getBoundingClientRect();
          const x = Math.round(((ev.clientX - rect.left) / rect.width) * vpW);
          const y = Math.round(((ev.clientY - rect.top) / rect.height) * vpH);
          hud.textContent = tl("Copied [{x}, {y}]", { x, y });
          void navigator.clipboard.writeText(`[${x}, ${y}]`);
        });
        wrap.append(img, hud);
        resultCard.append(wrap);
      }
    }

    const textOut = res.success
      ? res.output || JSON.stringify(res.data, null, 2) || tl("Completed")
      : res.error || tl("Unknown error");
    resultCard.append(el("pre", { class: "output-box" }, textOut));

    if (res.data && res.output) {
      const jsonStr = JSON.stringify(res.data, null, 2);
      if (jsonStr && jsonStr !== "{}") {
        resultCard.append(
          el(
            "details",
            {},
            el("summary", { class: "muted", style: "cursor:pointer;font-size:11px;" }, tl("Structured payload")),
            el("pre", { class: "output-box", style: "margin-top:6px;" }, jsonStr)
          )
        );
      }
    }

    container.append(resultCard);
  }

  return container;
}

function renderInspectorTab(): HTMLElement {
  const container = el("div", { class: "panel-body" });
  const subTabs: Array<{ id: InspectorTab; label: string }> = [
    { id: "tabs", label: tl("Tabs") },
    { id: "console", label: tl("Console") },
    { id: "network", label: tl("Network") },
    { id: "dialogs", label: tl("Dialogs") }
  ];

  const chips = el("div", { class: "chip-scroll", style: "flex:1;" });
  for (const st of subTabs) {
    const c = el(
      "span",
      { class: `chip ${state.inspectorTab === st.id ? "active" : ""}` },
      st.label
    );
    c.addEventListener("click", () => {
      state.inspectorTab = st.id;
      void refreshInspectorData();
    });
    chips.append(c);
  }

  const refreshBtn = el("button", { class: "btn-icon-sm", title: tl("Refresh") }, icon("refresh", 12));
  refreshBtn.addEventListener("click", () => void refreshInspectorData());

  container.append(el("div", { class: "row-top" }, chips, refreshBtn));

  if (state.inspectorTab === "tabs") {
    const newTabBtn = el("button", { class: "btn-sm btn-primary" }, icon("plus", 12), tl("New Tab"));
    newTabBtn.addEventListener("click", async () => {
      await sendMsg({
        type: "EXECUTE_TOOL",
        tool: "tabs_create",
        args: { active: true },
        source: "sidepanel"
      });
      await refreshAll();
    });

    const list = el("div", { class: "row-list" });
    for (const t of state.tabs) {
      const focusBtn = el("button", { class: "btn-icon-sm", title: tl("Focus tab") }, icon("eye", 12));
      focusBtn.addEventListener("click", async () => {
        await sendMsg({
          type: "EXECUTE_TOOL",
          tool: "tabs_activate",
          args: { tabId: t.id },
          source: "sidepanel"
        });
        state.selectedTabId = t.id;
        await refreshAll();
        await refreshInspectorData();
      });

      const closeBtn = el("button", { class: "btn-icon-sm btn-danger", title: tl("Close tab") }, icon("close", 12));
      closeBtn.addEventListener("click", async () => {
        await sendMsg({
          type: "EXECUTE_TOOL",
          tool: "tabs_close",
          args: { tabId: t.id },
          source: "sidepanel"
        });
        await refreshAll();
      });

      list.append(
        el(
          "div",
          { class: "row-item" },
          el(
            "div",
            { class: "row-top" },
            el(
              "span",
              { style: "font-weight:600;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" },
              el("span", { class: "mono muted", style: "margin-right:5px;" }, `#${t.id}`),
              t.title || tl("Untitled")
            ),
            el("div", { style: "display:flex;gap:4px;flex-shrink:0;" }, focusBtn, closeBtn)
          ),
          el("div", { class: "muted mono", style: "font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, t.url || "about:blank")
        )
      );
    }

    const framesBox = el(
      "div",
      { class: "card" },
      el("div", { class: "card-header" }, el("span", { class: "card-title" }, icon("tabs", 14), tl("Frames (#{id})", { id: state.selectedTabId ?? "-" }))),
      ...(state.frames.length
        ? state.frames.map((f) =>
            el(
              "div",
              { class: "muted mono", style: "font-size:10.5px;word-break:break-all;" },
              `frame=${f.frameId} parent=${f.parentFrameId} · ${f.url}`
            )
          )
        : [el("div", { class: "empty-state" }, tl("Select refresh to inspect frames."))])
    );

    container.append(
      el(
        "div",
        { class: "card" },
        el("div", { class: "card-header" }, el("span", { class: "card-title" }, icon("tabs", 14), tl("Open Tabs ({n})", { n: state.tabs.length })), newTabBtn),
        list
      ),
      framesBox
    );
  } else if (state.inspectorTab === "console") {
    const clearBtn = el("button", { class: "btn-sm" }, icon("trash", 12), tl("Clear"));
    clearBtn.addEventListener("click", async () => {
      if (state.selectedTabId !== undefined) {
        await sendMsg({ type: "CLEAR_CONSOLE", tabId: state.selectedTabId });
        await refreshInspectorData();
      }
    });
    const filter = el("input", {
      type: "search",
      placeholder: tl("Filter console output..."),
      value: state.consoleFilter
    });
    filter.addEventListener("input", () => {
      state.consoleFilter = filter.value;
      render();
    });

    const filtered = state.consoleMessages.filter(
      (m) => !state.consoleFilter || m.text.toLowerCase().includes(state.consoleFilter.toLowerCase())
    );

    container.append(
      el("div", { class: "row-top" }, filter, clearBtn),
      el(
        "div",
        { class: "card" },
        ...(filtered.length
          ? [
              el(
                "div",
                { class: "row-list" },
                ...filtered
                  .slice(-80)
                  .reverse()
                  .map((m) =>
                    el(
                      "div",
                      { class: "row-item" },
                      el(
                        "div",
                        { class: "row-top" },
                        el("span", { class: `badge ${m.type === "error" || m.type === "exception" ? "err" : m.type === "warning" ? "warn" : ""}` }, m.type),
                        el("span", { class: "muted mono", style: "font-size:10px;" }, new Date(m.timestamp).toLocaleTimeString())
                      ),
                      el("div", { class: "mono", style: "font-size:11px;word-break:break-word;" }, m.text)
                    )
                  )
              )
            ]
          : [el("div", { class: "empty-state" }, icon("terminal", 18), tl("No console messages captured on this tab."))])
      )
    );
  } else if (state.inspectorTab === "network") {
    const clearBtn = el("button", { class: "btn-sm" }, icon("trash", 12), tl("Clear"));
    clearBtn.addEventListener("click", async () => {
      if (state.selectedTabId !== undefined) {
        await sendMsg({ type: "CLEAR_NETWORK", tabId: state.selectedTabId });
        await refreshInspectorData();
      }
    });
    const filter = el("input", {
      type: "search",
      placeholder: tl("Filter request URL..."),
      value: state.networkFilter
    });
    filter.addEventListener("input", () => {
      state.networkFilter = filter.value;
      render();
    });

    const filtered = state.networkRequests.filter(
      (r) => !state.networkFilter || r.url.toLowerCase().includes(state.networkFilter.toLowerCase())
    );

    container.append(
      el("div", { class: "row-top" }, filter, clearBtn),
      el(
        "div",
        { class: "card" },
        ...(filtered.length
          ? [
              el(
                "div",
                { class: "row-list" },
                ...filtered
                  .slice(-80)
                  .reverse()
                  .map((r) => {
                    const ok = r.status !== undefined && r.status < 400;
                    const err = Boolean(r.failure) || (r.status !== undefined && r.status >= 400);
                    return el(
                      "div",
                      { class: "row-item" },
                      el(
                        "div",
                        { class: "row-top" },
                        el(
                          "span",
                          { style: "display:flex;gap:5px;align-items:center;" },
                          el("span", { class: "badge" }, r.method),
                          el("span", { class: `badge ${err ? "err" : ok ? "ok" : ""}` }, String(r.status ?? r.failure ?? "pending"))
                        ),
                        el("span", { class: "muted", style: "font-size:10.5px;" }, r.resourceType || "")
                      ),
                      el("div", { class: "muted mono", style: "font-size:10.5px;word-break:break-all;" }, r.url)
                    );
                  })
              )
            ]
          : [el("div", { class: "empty-state" }, icon("network", 18), tl("No network requests captured on this tab."))])
      )
    );
  } else if (state.inspectorTab === "dialogs") {
    const list = el("div", { class: "row-list" });
    if (state.dialogs.length === 0) {
      list.append(el("div", { class: "empty-state" }, icon("dialog", 18), tl("No open JavaScript dialog on this tab.")));
    } else {
      for (const d of state.dialogs) {
        const acceptBtn = el("button", { class: "btn-sm btn-primary" }, icon("check", 12), tl("Accept"));
        acceptBtn.addEventListener("click", async () => {
          await sendMsg({
            type: "EXECUTE_TOOL",
            tool: "handle_dialog",
            args: { tabId: d.tabId, action: "accept" },
            source: "sidepanel"
          });
          await refreshInspectorData();
        });
        const dismissBtn = el("button", { class: "btn-sm btn-danger" }, icon("close", 12), tl("Dismiss"));
        dismissBtn.addEventListener("click", async () => {
          await sendMsg({
            type: "EXECUTE_TOOL",
            tool: "handle_dialog",
            args: { tabId: d.tabId, action: "dismiss" },
            source: "sidepanel"
          });
          await refreshInspectorData();
        });
        list.append(
          el(
            "div",
            { class: "row-item" },
            el("span", { class: "badge warn" }, `${d.type.toUpperCase()} · #${d.tabId}`),
            el("div", { style: "font-size:12px;" }, d.message),
            el("div", { style: "display:flex;gap:6px;margin-top:4px;" }, acceptBtn, dismissBtn)
          )
        );
      }
    }
    container.append(el("div", { class: "card" }, list));
  }

  return container;
}

function renderFlowsTab(): HTMLElement {
  const container = el("div", { class: "panel-body" });
  const gifStatus = state.snapshot?.gifStatus;
  const wfStatus = state.snapshot?.workflowStatus;

  // Live Workflow Recorder
  const wfCard = el(
    "div",
    { class: "card" },
    el(
      "div",
      { class: "card-header" },
      el(
        "span",
        { class: "card-title" },
        wfStatus?.recording ? el("span", { class: "rec-dot" }) : icon("record", 13),
        tl("Workflow Recorder")
      ),
      el(
        "span",
        { class: `badge ${wfStatus?.recording ? "err" : ""}` },
        wfStatus?.recording ? tl("REC · {n} steps", { n: wfStatus.compiledStepCount }) : tl("{n} steps", { n: wfStatus?.compiledStepCount ?? 0 })
      )
    ),
    el("div", { class: "muted" }, tl("Captures clicks, typing (passwords masked as {{password}}), selects, keys, scrolls, uploads and page navigations."))
  );

  const wfBtns = el("div", { style: "display:flex;gap:6px;flex-wrap:wrap;" });
  const wfStartBtn = el("button", { class: "btn-sm btn-primary" }, icon("record", 11), tl("Record"));
  wfStartBtn.addEventListener("click", async () => {
    await sendMsg({ type: "WORKFLOW_START" });
    await refreshAll();
  });
  const wfStopBtn = el("button", { class: "btn-sm" }, icon("stop", 11), tl("Stop"));
  wfStopBtn.addEventListener("click", async () => {
    await sendMsg({ type: "WORKFLOW_STOP" });
    await refreshAll();
  });
  const wfClearBtn = el("button", { class: "btn-sm btn-ghost" }, icon("trash", 12), tl("Clear"));
  wfClearBtn.addEventListener("click", async () => {
    await sendMsg({ type: "WORKFLOW_CLEAR" });
    await refreshAll();
  });
  wfBtns.append(wfStartBtn, wfStopBtn, wfClearBtn);
  wfCard.append(wfBtns);

  if (wfStatus && wfStatus.events.length > 0) {
    const compiled = compileRecordedEventsToSteps(wfStatus.events);
    wfCard.append(
      el(
        "pre",
        { class: "output-box", style: "max-height:110px;" },
        compiled.map((s, i) => `${i + 1}. ${s.tool} ${JSON.stringify(s.args)}`).join("\n")
      )
    );
    const wfNameInp = el("input", {
      type: "text",
      placeholder: tl("Name this workflow..."),
      value: state.workflowShortcutName
    });
    wfNameInp.addEventListener("input", () => {
      state.workflowShortcutName = wfNameInp.value;
    });
    const wfSaveBtn = el("button", { class: "btn-sm btn-primary", style: "flex-shrink:0;" }, tl("Save"));
    wfSaveBtn.addEventListener("click", async () => {
      const name = state.workflowShortcutName.trim();
      if (!name) return;
      await sendMsg({ type: "WORKFLOW_SAVE", name });
      state.workflowShortcutName = "";
      await refreshAll();
    });
    wfCard.append(el("div", { class: "row-top" }, wfNameInp, wfSaveBtn));
  }
  container.append(wfCard);

  // GIF Recorder
  const gifCard = el(
    "div",
    { class: "card" },
    el(
      "div",
      { class: "card-header" },
      el("span", { class: "card-title" }, icon("camera", 13), tl("GIF Recorder")),
      el(
        "span",
        { class: `badge ${gifStatus?.recording ? "warn" : ""}` },
        gifStatus?.recording ? tl("REC · {n} frames", { n: gifStatus.frameCount }) : tl("{n} frames", { n: gifStatus?.frameCount ?? 0 })
      )
    )
  );

  const btnRow = el("div", { style: "display:flex;gap:5px;flex-wrap:wrap;" });
  const startBtn = el("button", { class: "btn-sm btn-primary" }, tl("Start"));
  startBtn.addEventListener("click", async () => {
    await sendMsg({
      type: "EXECUTE_TOOL",
      tool: "gif_creator",
      args: { action: "start_recording", tabId: state.selectedTabId },
      source: "sidepanel"
    });
    await refreshAll();
  });
  const snapFrameBtn = el("button", { class: "btn-sm" }, icon("plus", 11), tl("Frame"));
  snapFrameBtn.addEventListener("click", async () => {
    await sendMsg({
      type: "EXECUTE_TOOL",
      tool: "computer",
      args: { action: "screenshot", tabId: state.selectedTabId, scale: 0.75 },
      source: "sidepanel"
    });
    await refreshAll();
  });
  const stopBtn = el("button", { class: "btn-sm" }, tl("Stop"));
  stopBtn.addEventListener("click", async () => {
    await sendMsg({
      type: "EXECUTE_TOOL",
      tool: "gif_creator",
      args: { action: "stop_recording", tabId: state.selectedTabId },
      source: "sidepanel"
    });
    await refreshAll();
  });
  const exportBtn = el("button", { class: "btn-sm" }, icon("download", 11), tl("Export"));
  exportBtn.addEventListener("click", async () => {
    const res = await sendMsg<ToolResult>({
      type: "EXECUTE_TOOL",
      tool: "gif_creator",
      args: { action: "export", download: true, tabId: state.selectedTabId },
      source: "sidepanel"
    });
    state.lastResult = res;
    await refreshAll();
  });
  const clearGifBtn = el("button", { class: "btn-sm btn-ghost" }, icon("trash", 11));
  clearGifBtn.addEventListener("click", async () => {
    await sendMsg({
      type: "EXECUTE_TOOL",
      tool: "gif_creator",
      args: { action: "clear" },
      source: "sidepanel"
    });
    await refreshAll();
  });
  btnRow.append(startBtn, snapFrameBtn, stopBtn, exportBtn, clearGifBtn);
  gifCard.append(btnRow);
  container.append(gifCard);

  // Saved Shortcuts
  const shortcuts = state.snapshot?.shortcuts ?? [];
  const scList = el("div", { class: "row-list" });
  for (const sc of shortcuts) {
    const runBtn = el("button", { class: "btn-icon-sm btn-primary", title: tl("Run shortcut") }, icon("play", 11));
    runBtn.addEventListener("click", async () => {
      const res = await sendMsg<{ allSucceeded?: boolean; success?: boolean; error?: string }>({
        type: "SHORTCUT_RUN",
        id: sc.id,
        tabId: state.selectedTabId
      });
      const ok = Boolean(res?.allSucceeded);
      state.lastResult = {
        success: ok,
        output: JSON.stringify(res, null, 2),
        ...(ok ? {} : { error: res?.error || `Shortcut '${sc.name}' had failing steps:\n${JSON.stringify(res, null, 2)}` })
      };
      state.activeTab = "tools";
      await refreshAll();
    });
    const delBtn = el("button", { class: "btn-icon-sm btn-danger", title: tl("Delete shortcut") }, icon("trash", 11));
    delBtn.addEventListener("click", async () => {
      await sendMsg({ type: "SHORTCUT_DELETE", id: sc.id });
      await refreshAll();
    });
    scList.append(
      el(
        "div",
        { class: "row-item" },
        el(
          "div",
          { class: "row-top" },
          el("strong", { style: "font-size:12px;" }, sc.name),
          el("div", { style: "display:flex;gap:4px;" }, runBtn, delBtn)
        ),
        el("div", { class: "muted", style: "font-size:11px;" }, tl("{n} steps · {schedule}", { n: sc.steps.length, schedule: formatScheduleSummary(sc.schedule) }))
      )
    );
  }

  container.append(
    el(
      "div",
      { class: "card" },
      el("div", { class: "card-header" }, el("span", { class: "card-title" }, icon("clock", 13), tl("Saved Shortcuts ({n})", { n: shortcuts.length }))),
      shortcuts.length ? scList : el("div", { class: "empty-state" }, tl("No saved shortcuts yet."))
    )
  );

  // Create Shortcut + Schedule
  const nameInput = el("input", {
    type: "text",
    placeholder: tl("Shortcut name"),
    value: state.shortcutName
  });
  nameInput.addEventListener("input", () => {
    state.shortcutName = nameInput.value;
  });
  const stepsTa = el("textarea", { rows: "4" });
  stepsTa.value = state.shortcutStepsJson;
  stepsTa.addEventListener("input", () => {
    state.shortcutStepsJson = stepsTa.value;
  });

  const createCard = el(
    "div",
    { class: "card" },
    el("div", { class: "card-header" }, el("span", { class: "card-title" }, icon("plus", 13), tl("New Shortcut"))),
    nameInput,
    stepsTa,
    el(
      "label",
      { class: "toggle-row" },
      el("span", {}, tl("Schedule recurring alarm")),
      makeSwitch(state.schedEnabled, (checked) => {
        state.schedEnabled = checked;
        render();
      })
    )
  );

  if (state.schedEnabled) {
    const freqSel = el("select");
    for (const f of ["interval", "once", "daily", "weekly", "monthly", "annually"] as const) {
      const o = el("option", { value: f }, f);
      if (state.schedFreq === f) o.selected = true;
      freqSel.append(o);
    }
    freqSel.addEventListener("change", () => {
      state.schedFreq = freqSel.value as ScheduleFrequency;
      render();
    });
    createCard.append(el("div", { class: "field" }, el("div", { class: "field-label" }, tl("Frequency")), freqSel));

    if (state.schedFreq === "interval") {
      const minInp = el("input", { type: "number", value: state.schedIntervalMin, min: "1" });
      minInp.addEventListener("input", () => {
        state.schedIntervalMin = minInp.value;
      });
      createCard.append(el("div", { class: "field" }, el("div", { class: "field-label" }, tl("Every (minutes)")), minInp));
    } else if (state.schedFreq === "once") {
      const dtInp = el("input", { type: "datetime-local", value: state.schedRunAt });
      dtInp.addEventListener("input", () => {
        state.schedRunAt = dtInp.value;
      });
      createCard.append(el("div", { class: "field" }, el("div", { class: "field-label" }, tl("Date & Time")), dtInp));
    } else {
      const timeInp = el("input", { type: "time", value: state.schedTimeOfDay });
      timeInp.addEventListener("input", () => {
        state.schedTimeOfDay = timeInp.value;
      });
      createCard.append(el("div", { class: "field" }, el("div", { class: "field-label" }, tl("Time")), timeInp));

      if (state.schedFreq === "weekly") {
        const dowSel = el("select");
        [tl("Sun"), tl("Mon"), tl("Tue"), tl("Wed"), tl("Thu"), tl("Fri"), tl("Sat")].forEach((d, idx) => {
          const o = el("option", { value: String(idx) }, d);
          if (state.schedDayOfWeek === String(idx)) o.selected = true;
          dowSel.append(o);
        });
        dowSel.addEventListener("change", () => {
          state.schedDayOfWeek = dowSel.value;
        });
        createCard.append(el("div", { class: "field" }, el("div", { class: "field-label" }, tl("Day")), dowSel));
      }
      if (state.schedFreq === "monthly" || state.schedFreq === "annually") {
        const domInp = el("input", { type: "number", min: "1", max: "31", value: state.schedDayOfMonth });
        domInp.addEventListener("input", () => {
          state.schedDayOfMonth = domInp.value;
        });
        createCard.append(el("div", { class: "field" }, el("div", { class: "field-label" }, tl("Day of month")), domInp));
      }
      if (state.schedFreq === "annually") {
        const mInp = el("input", { type: "number", min: "1", max: "12", value: state.schedMonth });
        mInp.addEventListener("input", () => {
          state.schedMonth = mInp.value;
        });
        createCard.append(el("div", { class: "field" }, el("div", { class: "field-label" }, "Month (1-12)"), mInp));
      }
    }
  }

  const saveBtn = el("button", { class: "btn-md btn-primary" }, tl("Save Shortcut"));
  saveBtn.addEventListener("click", async () => {
    if (!state.shortcutName.trim()) return;
    let steps: unknown;
    try {
      steps = JSON.parse(state.shortcutStepsJson);
    } catch (err) {
      state.lastResult = {
        success: false,
        error: tl("Steps JSON is invalid: {error}", { error: err instanceof Error ? err.message : String(err) })
      };
      state.activeTab = "tools";
      render();
      return;
    }
    const schedule: ScheduleConfig | undefined = state.schedEnabled
      ? {
          enabled: true,
          frequency: state.schedFreq,
          intervalMinutes: Math.max(1, Number(state.schedIntervalMin) || 30),
          timeOfDay: state.schedTimeOfDay || "09:00",
          // 0 = Sunday is valid; `|| 1` silently turned Sunday into Monday.
          dayOfWeek: Number.isFinite(Number(state.schedDayOfWeek)) ? Number(state.schedDayOfWeek) : 1,
          dayOfMonth: Number(state.schedDayOfMonth) || 1,
          month: Number(state.schedMonth) || 1,
          runAt: state.schedRunAt ? new Date(state.schedRunAt).toISOString() : undefined,
          tabId: state.selectedTabId
        }
      : undefined;
    await sendMsg({
      type: "SHORTCUT_SAVE",
      shortcut: { name: state.shortcutName.trim(), steps, schedule }
    });
    state.shortcutName = "";
    await refreshAll();
  });

  createCard.append(saveBtn);
  container.append(createCard);
  return container;
}

function renderActivityTab(): HTMLElement {
  const container = el("div", { class: "panel-body" });
  const pending = state.snapshot?.pendingPermissions ?? [];

  if (pending.length > 0) {
    const permCard = el(
      "div",
      { class: "card perm-banner" },
      el("div", { class: "card-header" }, el("span", { class: "card-title" }, icon("shield", 14), tl("Pending Approvals ({n})", { n: pending.length })))
    );
    for (const req of pending) {
      const allowOnce = el("button", { class: "btn-sm btn-primary" }, tl("Allow Once"));
      allowOnce.addEventListener("click", async () => {
        await sendMsg({ type: "RESOLVE_PERMISSION", requestId: req.id, decision: "allow_once" });
        await refreshAll();
      });
      const allowDom = el("button", { class: "btn-sm" }, tl("Trust Domain"));
      allowDom.addEventListener("click", async () => {
        await sendMsg({ type: "RESOLVE_PERMISSION", requestId: req.id, decision: "allow_domain" });
        await refreshAll();
      });
      const denyBtn = el("button", { class: "btn-sm btn-danger" }, tl("Deny"));
      denyBtn.addEventListener("click", async () => {
        await sendMsg({ type: "RESOLVE_PERMISSION", requestId: req.id, decision: "deny" });
        await refreshAll();
      });

      let previewEl: HTMLElement | null = null;
      if (req.screenshotDataUrl) {
        const wrap = el("div", { class: "perm-preview" });
        wrap.append(el("img", { src: req.screenshotDataUrl, alt: tl("Action target preview") }));
        if (req.coordinate && req.viewportWidth && req.viewportHeight) {
          const leftPct = Math.max(0, Math.min(100, (req.coordinate[0] / req.viewportWidth) * 100));
          const topPct = Math.max(0, Math.min(100, (req.coordinate[1] / req.viewportHeight) * 100));
          wrap.append(
            el("div", {
              class: "perm-crosshair",
              style: `left:${leftPct.toFixed(2)}%;top:${topPct.toFixed(2)}%;`
            })
          );
        }
        previewEl = wrap;
      }

      permCard.append(
        el(
          "div",
          { class: "row-item" },
          el("strong", { class: "mono", style: "font-size:12px;" }, `${req.toolName} · ${req.source}`),
          el("div", { class: "muted", style: "font-size:11px;word-break:break-all;" }, req.url),
          ...(previewEl ? [previewEl] : []),
          el("div", { class: "mono muted", style: "font-size:10.5px;" }, req.argsPreview),
          el("div", { style: "display:flex;gap:6px;margin-top:4px;" }, allowOnce, allowDom, denyBtn)
        )
      );
    }
    container.append(permCard);
  }

  const logs = state.snapshot?.executionLogs ?? [];
  const exportLogsBtn = el("button", { class: "btn-icon-sm", title: tl("Export log as JSON") }, icon("download", 12));
  exportLogsBtn.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: `browsme-log-${new Date().toISOString().replace(/[:.]/g, "-")}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const clearLogsBtn = el("button", { class: "btn-icon-sm btn-danger", title: tl("Clear log") }, icon("trash", 12));
  clearLogsBtn.addEventListener("click", async () => {
    await sendMsg({ type: "CLEAR_LOGS" });
    await refreshAll();
  });
  const list = el("div", { class: "row-list" });
  for (const log of logs.slice(0, 50)) {
    list.append(
      el(
        "div",
        { class: "row-item" },
        el(
          "div",
          { class: "row-top" },
          el(
            "span",
            { style: "display:inline-flex;align-items:center;gap:6px;" },
            el("span", { class: `badge ${log.success ? "ok" : "err"}` }, log.success ? "OK" : "ERR"),
            el("strong", { class: "mono", style: "font-size:11.5px;" }, log.tool),
            el("span", { class: "muted", style: "font-size:10.5px;" }, log.session ? `${log.source} · ${log.session}` : log.source)
          ),
          el("span", { class: "muted mono", style: "font-size:10.5px;" }, `${log.durationMs}ms`)
        ),
        el("div", { class: "muted mono", style: "font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, log.argsSummary),
        ...(log.error ? [el("div", { style: "color:var(--err);font-size:11px;" }, log.error)] : [])
      )
    );
  }

  container.append(
    el(
      "div",
      { class: "card" },
      el(
        "div",
        { class: "card-header" },
        el("span", { class: "card-title" }, icon("clock", 13), tl("Execution Log ({n})", { n: logs.length })),
        el("div", { style: "display:flex;gap:4px;" }, exportLogsBtn, clearLogsBtn)
      ),
      logs.length ? list : el("div", { class: "empty-state" }, icon("clock", 18), tl("No tool executions recorded yet."))
    )
  );

  return container;
}

function render(): void {
  const app = document.getElementById("app");
  if (!app) return;

  const body =
    state.activeTab === "tools"
      ? renderToolsTab()
      : state.activeTab === "inspector"
        ? renderInspectorTab()
        : state.activeTab === "flows"
          ? renderFlowsTab()
          : renderActivityTab();

  app.replaceChildren(renderTopBar(), renderTabsBar(), body);
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "STATE_UPDATED") {
    // Agents emit several updates per tool call; coalesce them.
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refreshAll();
    }, 120);
  }
});

void refreshAll();
