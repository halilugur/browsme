import {
  getToolDefinition,
  validateToolArgs,
  type AgentActivityEntry,
  type ToolExecutionLogEntry,
  type ToolExecutionSource,
  type ToolResult
} from "@browsme/shared";
import type { CdpManager } from "../cdp.js";
import type { GifRecorder } from "../gifRecorder.js";
import type { ImageStore } from "../imageStore.js";
import type { IndicatorManager } from "../indicators.js";
import type { OffscreenManager } from "../offscreen.js";
import type { PermissionManager, PermissionPreviewData } from "../permissions.js";
import type { ShortcutManager } from "../shortcuts.js";
import type { TabManager } from "../tabs.js";
import type { WorkflowRecorderManager } from "../workflowRecorder.js";
import { handleBrowserBatch } from "./batch.js";
import {
  handleBookmarksManage,
  handleCookiesManage,
  handleDownloadsManage,
  handleHistorySearch,
  handleStorageManage
} from "./browserData.js";
import { handleComputer } from "./computer.js";
import type { ToolContext, ToolHandler } from "./context.js";
import {
  handleDialog,
  handleNetworkIntercept,
  handleReadConsoleMessages,
  handleReadNetworkRequests,
  handleReadNetworkResponse
} from "./diagnostics.js";
import {
  handleExtractTable,
  handleFind,
  handleFormInput,
  handleGetPageText,
  handleJavascriptTool,
  handleReadPage
} from "./dom.js";
import { handleEmulateDevice } from "./emulation.js";
import {
  handleFileUpload,
  handleGifCreator,
  handlePagePdf,
  handleUploadImage
} from "./media.js";
import {
  handleListFrames,
  handleNavigate,
  handleResizeWindow,
  handleTabsActivate,
  handleTabsClose,
  handleTabsContext,
  handleTabsCreate,
  handleTabsGroup
} from "./navigation.js";
import { handleShortcutsDelete, handleShortcutsExecute, handleShortcutsList, handleShortcutsSave } from "./shortcutsTool.js";
import { handleWaitFor } from "./wait.js";
import { handleWorkflowRecorder } from "./workflowTool.js";

const HANDLERS: Record<string, ToolHandler> = {
  computer: handleComputer,
  wait_for: handleWaitFor,
  read_page: handleReadPage,
  find: handleFind,
  form_input: handleFormInput,
  get_page_text: handleGetPageText,
  javascript_tool: handleJavascriptTool,
  extract_table: handleExtractTable,
  navigate: handleNavigate,
  tabs_context: handleTabsContext,
  tabs_create: handleTabsCreate,
  tabs_close: handleTabsClose,
  tabs_activate: handleTabsActivate,
  tabs_group: handleTabsGroup,
  resize_window: handleResizeWindow,
  emulate_device: handleEmulateDevice,
  list_frames: handleListFrames,
  read_console_messages: handleReadConsoleMessages,
  read_network_requests: handleReadNetworkRequests,
  read_network_response: handleReadNetworkResponse,
  network_intercept: handleNetworkIntercept,
  handle_dialog: handleDialog,
  gif_creator: handleGifCreator,
  file_upload: handleFileUpload,
  upload_image: handleUploadImage,
  page_pdf: handlePagePdf,
  cookies_manage: handleCookiesManage,
  storage_manage: handleStorageManage,
  downloads_manage: handleDownloadsManage,
  history_search: handleHistorySearch,
  bookmarks_manage: handleBookmarksManage,
  shortcuts_list: handleShortcutsList,
  shortcuts_execute: handleShortcutsExecute,
  shortcuts_save: handleShortcutsSave,
  shortcuts_delete: handleShortcutsDelete,
  browser_batch: handleBrowserBatch,
  workflow_recorder: handleWorkflowRecorder
};

const MAX_LOGS = 100;

// Tools that act on browser-wide state (or only orchestrate other tools) do not
// get page overlays; everything that touches a page shows glow/cursor/banner.
const NON_PAGE_TOOLS = new Set([
  "tabs_context",
  "tabs_create",
  "tabs_close",
  "tabs_group",
  "cookies_manage",
  "downloads_manage",
  "history_search",
  "bookmarks_manage",
  "shortcuts_list",
  "shortcuts_execute",
  "shortcuts_save",
  "shortcuts_delete",
  "workflow_recorder",
  "gif_creator",
  "browser_batch"
]);

export function describeToolAction(toolName: string, args: Record<string, unknown>): string {
  const action = typeof args.action === "string" ? args.action : "";
  if (toolName === "computer") {
    const labels: Record<string, string> = {
      left_click: "Clicking",
      right_click: "Right-clicking",
      middle_click: "Middle-clicking",
      double_click: "Double-clicking",
      triple_click: "Triple-clicking",
      left_click_drag: "Dragging",
      mouse_move: "Moving pointer",
      hover: "Hovering",
      scroll: "Scrolling",
      scroll_to: "Scrolling to element",
      type: "Typing",
      key: "Pressing keys",
      hold_key: "Holding key",
      wait: "Waiting",
      screenshot: "Taking screenshot",
      zoom: "Zooming screenshot"
    };
    return labels[action] ?? `computer ${action}`.trim();
  }
  const labels: Record<string, string> = {
    navigate: "Navigating",
    read_page: "Reading page",
    find: "Finding element",
    form_input: "Filling form",
    get_page_text: "Reading text",
    javascript_tool: "Running script",
    extract_table: "Extracting table",
    wait_for: "Waiting for page",
    file_upload: "Uploading file",
    upload_image: "Uploading image",
    page_pdf: "Printing PDF",
    emulate_device: "Emulating device",
    read_console_messages: "Reading console",
    read_network_requests: "Reading network",
    read_network_response: "Reading response",
    network_intercept: "Intercepting network",
    handle_dialog: "Handling dialog",
    storage_manage: "Reading storage"
  };
  return labels[toolName] ?? toolName;
}

export interface ToolRegistryDeps {
  cdp: CdpManager;
  tabs: TabManager;
  permissions: PermissionManager;
  images: ImageStore;
  indicators: IndicatorManager;
  gifRecorder: GifRecorder;
  offscreen: OffscreenManager;
  shortcuts: ShortcutManager;
  workflowRecorder: WorkflowRecorderManager;
}

export class ToolRegistry {
  private logs: ToolExecutionLogEntry[] = [];
  private activeControllers = new Set<AbortController>();
  private activity = new Map<AbortController, AgentActivityEntry>();
  private lastActivityAt: number | undefined;
  private idleHideTimer: ReturnType<typeof setTimeout> | null = null;
  private idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private onStateChange?: () => void;

  constructor(private deps: ToolRegistryDeps) {}

  onChange(cb: () => void): void {
    this.onStateChange = cb;
  }

  getLogs(): ToolExecutionLogEntry[] {
    return [...this.logs];
  }

  isRunning(): boolean {
    return this.activeControllers.size > 0;
  }

  getActivity(): { running: AgentActivityEntry[]; lastActivityAt?: number } {
    return {
      running: Array.from(this.activity.values()).sort((a, b) => a.startedAt - b.startedAt),
      lastActivityAt: this.lastActivityAt
    };
  }

  /** Toolbar badge: visible from any tab, even when the agent works in a background tab. */
  private updateActionBadge(): void {
    const action = (globalThis as { chrome?: typeof chrome }).chrome?.action;
    if (!action?.setBadgeText) return;
    const running = Array.from(this.activity.values()).filter((a) => a.source !== "sidepanel");
    const latest = running[running.length - 1];
    try {
      void action.setBadgeText({ text: latest ? "RUN" : "" })?.catch?.(() => {});
      if (latest) {
        void action.setBadgeBackgroundColor?.({ color: "#00B8C8" })?.catch?.(() => {});
        void action
          .setTitle?.({
            title: `Browsme — agent ${latest.label}${latest.tabId !== undefined ? ` (tab ${latest.tabId})` : ""}`
          })
          ?.catch?.(() => {});
      } else {
        void action.setTitle?.({ title: "Open Browsme" })?.catch?.(() => {});
      }
    } catch {
      // Badge is best-effort
    }
  }

  private clearIdleHideTimer(): void {
    if (this.idleHideTimer) {
      clearTimeout(this.idleHideTimer);
      this.idleHideTimer = null;
    }
  }

  private clearIdleCloseTimer(): void {
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
  }

  private scheduleIdleHide(delayMs: number): void {
    this.clearIdleHideTimer();
    if (delayMs <= 0) {
      void this.deps.indicators.hideAll();
      return;
    }
    this.idleHideTimer = setTimeout(() => {
      this.idleHideTimer = null;
      if (this.activeControllers.size === 0) {
        void this.deps.indicators.hideAll();
      }
    }, delayMs);
  }

  private scheduleIdleClose(delayMs: number): void {
    this.clearIdleCloseTimer();
    if (delayMs <= 0) return;
    this.idleCloseTimer = setTimeout(() => {
      this.idleCloseTimer = null;
      if (this.activeControllers.size !== 0) return;
      void this.deps.tabs
        .closeAgentCreatedTabs({ skipAudible: true })
        .then((closed) => {
          for (const id of closed) {
            this.deps.cdp.cleanupTab(id);
          }
          if (closed.length > 0) {
            this.onStateChange?.();
          }
        })
        .catch(() => {});
    }, delayMs);
  }

  stopAll(): void {
    this.clearIdleHideTimer();
    this.clearIdleCloseTimer();
    for (const ctrl of this.activeControllers) {
      ctrl.abort();
    }
    this.activeControllers.clear();
    this.activity.clear();
    this.updateActionBadge();
    void this.deps.indicators.hideAll();
    void this.deps.cdp.detachAll();
    this.onStateChange?.();
  }

  private pushLog(entry: ToolExecutionLogEntry): void {
    this.logs.unshift(entry);
    if (this.logs.length > MAX_LOGS) {
      this.logs.length = MAX_LOGS;
    }
    this.onStateChange?.();
  }

  private async capturePermissionPreview(
    tabId: number | undefined,
    rawArgs: Record<string, unknown>
  ): Promise<PermissionPreviewData | undefined> {
    if (tabId === undefined) return undefined;
    try {
      const shot = await this.deps.cdp.captureScreenshot(tabId, { scale: 0.4, format: "jpeg" });
      let coordinate: [number, number] | undefined;
      if (Array.isArray(rawArgs.coordinate) && rawArgs.coordinate.length === 2) {
        coordinate = [Number(rawArgs.coordinate[0]), Number(rawArgs.coordinate[1])];
      }
      return {
        screenshotDataUrl: `data:image/${shot.format};base64,${shot.base64}`,
        coordinate,
        viewportWidth: shot.viewportWidth,
        viewportHeight: shot.viewportHeight
      };
    } catch {
      return undefined;
    }
  }

  async execute(
    toolName: string,
    rawArgs: Record<string, unknown> = {},
    source: ToolExecutionSource = "sidepanel"
  ): Promise<ToolResult> {
    const start = Date.now();
    const def = getToolDefinition(toolName);
    if (!def) {
      return {
        success: false,
        error: `Unknown tool '${toolName}'.`,
        errorCode: "unknown_tool"
      };
    }

    const handler = HANDLERS[toolName];
    if (!handler) {
      return {
        success: false,
        error: `No handler registered for tool '${toolName}'.`,
        errorCode: "unknown_tool"
      };
    }

    const validation = validateToolArgs(def, rawArgs);
    if (!validation.valid) {
      return {
        success: false,
        error: validation.error,
        errorCode: "invalid_arguments"
      };
    }

    const settings = await this.deps.permissions.load();
    let targetTabId: number | undefined;
    let targetUrl: string | undefined =
      typeof rawArgs.url === "string" && rawArgs.url.startsWith("http")
        ? rawArgs.url
        : undefined;

    if (typeof rawArgs.tabId === "number") {
      targetTabId = rawArgs.tabId;
      try {
        const tab = await chrome.tabs.get(targetTabId);
        targetUrl = targetUrl ?? tab.url;
      } catch {
        // Tab lookup validated inside handler
      }
    } else if (!NON_PAGE_TOOLS.has(toolName) || !targetUrl) {
      try {
        const activeTab = await this.deps.tabs.resolveTabId(undefined, settings);
        targetTabId = activeTab.id;
        // A destination URL (navigate) is what the permission policy must judge.
        targetUrl = targetUrl ?? activeTab.url;
      } catch {
        // Browser-wide tools may run without an active tab
      }
    }

    const perm = await this.deps.permissions.ensurePermission(
      def,
      targetUrl,
      rawArgs,
      source,
      () => this.capturePermissionPreview(targetTabId, rawArgs)
    );
    if (!perm.allowed) {
      const failed: ToolResult = {
        success: false,
        error: perm.error,
        errorCode: perm.errorCode
      };
      this.pushLog({
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        tool: toolName,
        source,
        tabId: targetTabId,
        url: targetUrl,
        argsSummary: summarizeArgs(rawArgs),
        success: false,
        error: perm.error,
        errorCode: perm.errorCode,
        durationMs: Date.now() - start,
        timestamp: Date.now()
      });
      return failed;
    }

    this.clearIdleHideTimer();
    this.clearIdleCloseTimer();
    const controller = new AbortController();
    const label = describeToolAction(toolName, rawArgs);
    this.activeControllers.add(controller);
    this.activity.set(controller, {
      tool: toolName,
      label,
      tabId: targetTabId,
      source,
      startedAt: start
    });
    this.lastActivityAt = Date.now();
    this.updateActionBadge();
    this.onStateChange?.();

    const showVisuals =
      targetTabId !== undefined && source !== "sidepanel" && !NON_PAGE_TOOLS.has(toolName);

    if (showVisuals && targetTabId !== undefined) {
      await this.deps.indicators.show(targetTabId, settings, `Browsme · ${label}`);
    }

    let result: ToolResult;
    try {
      const ctx: ToolContext = {
        ...this.deps,
        source,
        signal: controller.signal,
        executeTool: (name, args, s) => this.execute(name, args, s ?? source)
      };

      // Stop must take effect immediately even if a handler is stuck awaiting
      // a page (e.g. a never-resolving Promise in javascript_tool).
      const aborted = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) reject(new Error("Aborted"));
        controller.signal.addEventListener("abort", () => reject(new Error("Aborted")), {
          once: true
        });
      });
      aborted.catch(() => {});
      const work = handler(rawArgs, ctx);
      work.catch(() => {});
      result = await Promise.race([work, aborted]);

      if (
        result.success &&
        toolName === "tabs_create" &&
        source !== "sidepanel" &&
        typeof (result.data as { id?: unknown } | undefined)?.id === "number"
      ) {
        const newTabId = (result.data as { id: number }).id;
        await this.deps.indicators.show(newTabId, settings, "Browsme · Opened tab");
      }
    } catch (err) {
      const isAborted = controller.signal.aborted;
      result = {
        success: false,
        error: isAborted
          ? "Execution stopped by user."
          : err instanceof Error
            ? err.message
            : String(err),
        errorCode: isAborted ? "aborted" : "tool_execution_failed"
      };
    } finally {
      this.activeControllers.delete(controller);
      this.activity.delete(controller);
      this.lastActivityAt = Date.now();
      this.updateActionBadge();
      if (this.activeControllers.size === 0) {
        if (showVisuals || this.deps.indicators.hasActiveIndicators()) {
          this.scheduleIdleHide(settings.indicators.autoHideAfterIdleMs ?? 30_000);
        }
        if (this.deps.tabs.hasAgentCreatedTabs()) {
          const closeSec = settings.indicators.autoCloseAgentTabsSec ?? 30;
          if (closeSec > 0) {
            this.scheduleIdleClose(closeSec * 1000);
          }
        }
      }
      this.onStateChange?.();
    }

    this.pushLog({
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tool: toolName,
      source,
      tabId: targetTabId,
      url: targetUrl,
      argsSummary: summarizeArgs(rawArgs),
      success: result.success,
      error: result.error,
      errorCode: result.errorCode,
      durationMs: Date.now() - start,
      timestamp: Date.now()
    });

    return result;
  }
}

function summarizeArgs(args: Record<string, unknown>): string {
  try {
    const raw = JSON.stringify(args, (_k, v) =>
      typeof v === "string" && v.length > 200 ? `<string ${v.length} chars>` : v
    );
    return raw.length > 140 ? raw.slice(0, 137) + "..." : raw;
  } catch {
    return "{}";
  }
}
