import {
  getToolDefinition,
  validateToolArgs,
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
    } else if (!targetUrl) {
      try {
        const activeTab = await this.deps.tabs.resolveTabId(undefined, settings);
        targetTabId = activeTab.id;
        targetUrl = activeTab.url;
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
    this.activeControllers.add(controller);
    this.onStateChange?.();

    const showVisuals =
      targetTabId !== undefined &&
      source !== "sidepanel" &&
      (def.category === "interaction" ||
        def.category === "dom" ||
        toolName === "navigate" ||
        toolName === "file_upload" ||
        toolName === "upload_image");

    if (showVisuals && targetTabId !== undefined) {
      await this.deps.indicators.show(
        targetTabId,
        settings,
        `Browsme: ${toolName}`
      );
    }

    let result: ToolResult;
    try {
      const ctx: ToolContext = {
        ...this.deps,
        source,
        signal: controller.signal,
        executeTool: (name, args, s) => this.execute(name, args, s ?? source)
      };

      result = await handler(rawArgs, ctx);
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

    if (!result.success && settings.indicators.playNotificationSound && source !== "sidepanel") {
      void this.deps.offscreen.playNotificationSound(0.4);
    }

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
