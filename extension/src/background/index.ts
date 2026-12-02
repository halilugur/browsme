import {
  normalizeSessionLabel,
  type ExtensionStateSnapshot,
  type InternalMessage
} from "@browsme/shared";
import { BridgeManager } from "./bridge.js";
import { CdpManager } from "./cdp.js";
import { GifRecorder } from "./gifRecorder.js";
import { ImageStore } from "./imageStore.js";
import { IndicatorManager } from "./indicators.js";
import { OffscreenManager } from "./offscreen.js";
import { PermissionManager } from "./permissions.js";
import { SCHEDULE_ALARM_PREFIX, ShortcutManager } from "./shortcuts.js";
import { TabManager } from "./tabs.js";
import { ToolRegistry } from "./tools/index.js";
import { WorkflowRecorderManager } from "./workflowRecorder.js";

const cdp = new CdpManager();
const tabs = new TabManager();
// Closing a tab is an explicit agent action: answer the page's 'Leave site?'
// prompt like navigate does, instead of waiting on it forever.
tabs.setBeforeCloseHook(async (tabIds) => {
  await Promise.all(
    tabIds.map(async (tabId) => {
      await cdp.attach(tabId).catch(() => {});
      cdp.setBeforeunloadPolicy(tabId, "accept");
      const pending = cdp.getOpenDialogs(tabId).find((d) => d.type === "beforeunload");
      if (pending) await cdp.handleDialog(tabId, true).catch(() => {});
    })
  );
  return () => tabIds.forEach((tabId) => cdp.clearBeforeunloadPolicy(tabId));
});
const permissions = new PermissionManager();
const images = new ImageStore();
const indicators = new IndicatorManager();
const offscreen = new OffscreenManager();
const gifRecorder = new GifRecorder(offscreen);
const shortcuts = new ShortcutManager();
const workflowRecorder = new WorkflowRecorderManager();

const registry = new ToolRegistry({
  cdp,
  tabs,
  permissions,
  images,
  indicators,
  gifRecorder,
  offscreen,
  shortcuts,
  workflowRecorder
});

const bridge = new BridgeManager((tool, args, source, meta) =>
  registry.execute(tool, args, source, meta)
);

async function buildStateSnapshot(): Promise<ExtensionStateSnapshot> {
  const settings = await permissions.load();
  const savedShortcuts = await shortcuts.load();
  return {
    settings,
    bridgeStatus: bridge.getStatus(),
    pendingPermissions: permissions.getPendingRequests(),
    executionLogs: registry.getLogs(),
    shortcuts: savedShortcuts,
    gifStatus: gifRecorder.getStatus(),
    workflowStatus: workflowRecorder.getStatus(),
    agentRunning: registry.isRunning(),
    activeTools: registry.getActivity().running,
    agentPaused: registry.isPaused(),
    lastActivityAt: registry.getActivity().lastActivityAt,
    grantedDomains: permissions.getGrantedDomains()
  };
}

function broadcastStateChanged(): void {
  chrome.runtime.sendMessage({ type: "STATE_UPDATED" }).catch(() => {});
}

permissions.onChange(broadcastStateChanged);
shortcuts.onChange(broadcastStateChanged);
workflowRecorder.onChange(broadcastStateChanged);
registry.onChange(broadcastStateChanged);
bridge.onChange(broadcastStateChanged);

const NATIVE_KEEPALIVE_ALARM = "browsme_native_keepalive";

async function ensureKeepaliveAlarm(): Promise<void> {
  if (!chrome.alarms?.create) return;
  try {
    await chrome.alarms.create(NATIVE_KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {
    try {
      await chrome.alarms.create(NATIVE_KEEPALIVE_ALARM, { periodInMinutes: 1 });
    } catch {
      // Ignore if alarms unavailable
    }
  }
}

async function bootstrap(): Promise<void> {
  cdp.initializeListeners();
  await registry.restoreLogs();
  await tabs.restoreState();
  const settings = await permissions.load();
  cdp.setAutoDetachSeconds(settings.indicators.autoDetachDebuggerSec ?? 60);
  await shortcuts.load();
  bridge.applySettings(settings);
  await ensureKeepaliveAlarm();
  await offscreen.ensureDocument().catch(() => {});
}

void bootstrap();

chrome.runtime.onInstalled.addListener(() => {
  void bootstrap();
  try {
    chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true });
  } catch {
    // Ignore
  }
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrap();
});

chrome.action?.onClicked?.addListener(async (tab) => {
  if (tab.windowId !== undefined) {
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    } catch {
      // Ignore
    }
  }
});

chrome.commands?.onCommand?.addListener(async (command) => {
  if (command === "stop-agent") {
    registry.stopAll();
    return;
  }
  if (command === "toggle-side-panel") {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.windowId !== undefined) {
      await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    }
  }
});

// Approval notifications: buttons resolve directly, clicking opens the review UI.
chrome.notifications?.onButtonClicked?.addListener((notificationId, buttonIndex) => {
  if (!notificationId.startsWith("perm_")) return;
  void permissions.resolveRequest(notificationId, buttonIndex === 0 ? "allow_once" : "deny");
});

chrome.notifications?.onClicked?.addListener((notificationId) => {
  if (!notificationId.startsWith("perm_")) return;
  void (async () => {
    try {
      const win = await chrome.windows.getLastFocused();
      if (win?.id !== undefined) {
        await chrome.sidePanel.open({ windowId: win.id });
        return;
      }
    } catch {
      // sidePanel.open may require a user gesture; fall back to a popup window
    }
    await chrome.windows
      .create({
        url: chrome.runtime.getURL("sidepanel.html#activity"),
        type: "popup",
        width: 420,
        height: 720,
        focused: true
      })
      .catch(() => {});
  })();
});

chrome.tabs?.onRemoved?.addListener((tabId) => {
  cdp.cleanupTab(tabId);
  tabs.handleTabRemoved(tabId);
});

chrome.webNavigation?.onCommitted?.addListener((details) => {
  if (details.frameId !== 0) return;
  if (workflowRecorder.isRecording()) {
    workflowRecorder.recordNavigation(details.tabId, details.url, details.transitionType);
  }
});

chrome.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "complete") {
    void indicators.syncTabOnLoad(tabId);
    if (workflowRecorder.isRecording()) {
      void workflowRecorder.syncTabOnLoad(tabId);
    }
  }
});

chrome.alarms?.onAlarm?.addListener(async (alarm) => {
  if (alarm.name === NATIVE_KEEPALIVE_ALARM) {
    const settings = await permissions.load();
    if ((settings.bridge.transportMode ?? "native") !== "websocket") {
      await bridge.pingNativeHost(settings.bridge.nativeHostName).catch(() => {});
    }
    return;
  }
  if (!alarm.name.startsWith(SCHEDULE_ALARM_PREFIX)) return;
  const shortcutId = alarm.name.slice(SCHEDULE_ALARM_PREFIX.length);
  await shortcuts
    .handleAlarmFired(shortcutId, (tool, args, src) =>
      registry.execute(tool, args, src)
    )
    .catch(() => {});
});

chrome.runtime.onMessage.addListener((rawMsg, sender, sendResponse) => {
  const msg = rawMsg as InternalMessage | undefined;
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
    return false;
  }

  if (msg.type === "SW_KEEPALIVE") {
    sendResponse({ ok: true });
    return false;
  }

  const handleAsync = async () => {
    switch (msg.type) {
      case "GET_STATE":
        return await buildStateSnapshot();

      case "EXECUTE_TOOL":
        return await registry.execute(msg.tool, msg.args || {}, msg.source ?? "sidepanel", {
          session: normalizeSessionLabel(msg.session)
        });

      case "UPDATE_SETTINGS": {
        const next = await permissions.updateSettings(msg.settings);
        cdp.setAutoDetachSeconds(next.indicators.autoDetachDebuggerSec ?? 60);
        bridge.applySettings(next);
        return next;
      }

      case "CLEAR_DOMAIN_GRANTS":
        await permissions.clearDomainGrants();
        return { ok: true };

      case "RESOLVE_PERMISSION":
        return {
          ok: await permissions.resolveRequest(msg.requestId, msg.decision)
        };

      case "CLEAR_LOGS":
        registry.clearLogs();
        return { ok: true };

      case "PAUSE_AGENT":
        registry.setPaused(true);
        return { ok: true, paused: true };

      case "RESUME_AGENT":
        registry.setPaused(false);
        return { ok: true, paused: false };

      case "STOP_AGENT":
        registry.stopAll();
        return { ok: true };

      case "GET_TABS": {
        const settings = await permissions.load();
        return await tabs.getContext(settings);
      }

      case "GET_CONSOLE":
        await cdp.attach(msg.tabId).catch(() => {});
        return { messages: cdp.getConsoleMessages(msg.tabId) };

      case "CLEAR_CONSOLE":
        cdp.clearConsoleMessages(msg.tabId);
        return { ok: true };

      case "GET_NETWORK":
        await cdp.attach(msg.tabId).catch(() => {});
        return { requests: cdp.getNetworkRequests(msg.tabId) };

      case "CLEAR_NETWORK":
        cdp.clearNetworkRequests(msg.tabId);
        return { ok: true };

      case "GET_DIALOGS":
        return { dialogs: cdp.getOpenDialogs(msg.tabId) };

      case "BRIDGE_CONNECT": {
        const settings = await permissions.load();
        bridge.connectWebSocket(settings, true);
        return bridge.getStatus();
      }

      case "BRIDGE_DISCONNECT":
        bridge.disconnectWebSocket(true);
        return bridge.getStatus();

      case "NATIVE_PING": {
        const settings = await permissions.load();
        return await bridge.pingNativeHost(settings.bridge.nativeHostName);
      }

      case "SHORTCUT_SAVE":
        return await shortcuts.save(msg.shortcut);

      case "SHORTCUT_DELETE":
        return { ok: await shortcuts.delete(msg.id) };

      case "SHORTCUT_RUN":
        return await shortcuts.execute(
          { id: msg.id },
          (tool, args, src) => registry.execute(tool, args, src),
          { tabId: msg.tabId, variables: msg.variables, source: "shortcut" }
        );

      case "GIF_STATUS":
        return gifRecorder.getStatus();

      case "WORKFLOW_START":
        return await workflowRecorder.start(msg.tabId);

      case "WORKFLOW_STOP":
        return await workflowRecorder.stop();

      case "WORKFLOW_CLEAR":
        return await workflowRecorder.clear();

      case "WORKFLOW_SAVE":
        return await workflowRecorder.saveAsShortcut(
          msg.name,
          msg.description,
          shortcuts
        );

      case "WORKFLOW_EVENT":
        workflowRecorder.recordEvent(msg.event, sender.tab?.id);
        return { ok: true };

      case "SWITCH_TO_MAIN_TAB":
        await indicators.switchToMainTab();
        return { ok: true };

      case "DISMISS_STATIC_INDICATOR_FOR_GROUP":
        await indicators.dismissStaticForGroup();
        return { ok: true };

      case "STATIC_INDICATOR_HEARTBEAT":
        return {
          active:
            sender.tab?.id !== undefined
              ? indicators.isTabActiveOrInGroup(sender.tab.id)
              : false
        };

      case "OPEN_OPTIONS":
        await chrome.runtime.openOptionsPage();
        return { ok: true };

      case "OPEN_SIDEPANEL": {
        const [tab] = await chrome.tabs.query({
          active: true,
          lastFocusedWindow: true
        });
        const winId = tab?.windowId;
        if (winId !== undefined) {
          await chrome.sidePanel.open({ windowId: winId });
        }
        return { ok: true };
      }

      default:
        return undefined;
    }
  };

  if (
    msg.type === "OFFSCREEN_PLAY_SOUND" ||
    msg.type === "GENERATE_GIF" ||
    msg.type === "REVOKE_BLOB_URL" ||
    msg.type === "OFFSCREEN_CLIPBOARD"
  ) {
    return false;
  }

  handleAsync()
    .then((res) => sendResponse(res))
    .catch((err) =>
      sendResponse({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      })
    );

  return true;
});
