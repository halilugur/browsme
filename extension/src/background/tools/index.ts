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
import { NoAgentTabError, TabOutsideGroupError, type TabManager, type TabScope } from "../tabs.js";

/** Bridge sources = external agents; they run as tab-group-bound sessions. */
const AGENT_SOURCES = new Set<ToolExecutionSource>(["native", "websocket"]);
/** Session name for agents that did not send one (curl / scripts). */
export const DEFAULT_AGENT_SESSION = "Browsme Agent";
import type { WorkflowRecorderManager } from "../workflowRecorder.js";
import { handleBrowserBatch } from "./batch.js";
import { describeToolAction } from "./labels.js";

export { describeToolAction };
import {
  handleBookmarksManage,
  handleClipboard,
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
  clipboard: handleClipboard,
  shortcuts_list: handleShortcutsList,
  shortcuts_execute: handleShortcutsExecute,
  shortcuts_save: handleShortcutsSave,
  shortcuts_delete: handleShortcutsDelete,
  browser_batch: handleBrowserBatch,
  workflow_recorder: handleWorkflowRecorder
};

const MAX_LOGS = 200;
const LOGS_STORAGE_KEY = "browsme_execution_logs";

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
  "clipboard",
  "shortcuts_list",
  "shortcuts_execute",
  "shortcuts_save",
  "shortcuts_delete",
  "workflow_recorder",
  "gif_creator",
  "browser_batch"
]);


export interface ToolCallMeta {
  /** Caller session label from the bridge (MCP client, CLI, ...). */
  session?: string;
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
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private resumeWaiters = new Set<() => void>();

  constructor(private deps: ToolRegistryDeps) {}

  /**
   * MV3 service workers are killed after ~30s idle, which used to wipe the
   * Activity log. Logs live in chrome.storage.session (memory-only, cleared when
   * the browser quits, never synced) so they survive worker restarts.
   */
  async restoreLogs(): Promise<void> {
    const area = chrome.storage?.session;
    if (!area?.get) return;
    try {
      const data = await area.get(LOGS_STORAGE_KEY);
      const stored = data?.[LOGS_STORAGE_KEY];
      if (Array.isArray(stored)) {
        const known = new Set(this.logs.map((l) => l.id));
        this.logs = [...this.logs, ...(stored as ToolExecutionLogEntry[]).filter((l) => !known.has(l.id))]
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, MAX_LOGS);
        this.onStateChange?.();
      }
    } catch {
      // storage.session unavailable
    }
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** "Take over": the user gets control; agent tool calls queue until resume. */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (!paused) {
      for (const wake of this.resumeWaiters) wake();
      this.resumeWaiters.clear();
    }
    void this.deps.indicators.setPaused(paused);
    this.updateActionBadge();
    this.onStateChange?.();
  }

  private waitWhilePaused(maxMs: number): Promise<boolean> {
    if (!this.paused) return Promise.resolve(true);
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.resumeWaiters.delete(wake);
        resolve(!this.paused);
      }, maxMs);
      this.resumeWaiters.add(wake);
    });
  }

  clearLogs(): void {
    this.logs = [];
    this.schedulePersistLogs();
    this.onStateChange?.();
  }

  private schedulePersistLogs(): void {
    const area = chrome.storage?.session;
    if (!area?.set || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void area.set({ [LOGS_STORAGE_KEY]: this.logs }).catch(() => {});
      // Same-tick coalescing only: the worker can be killed at any moment, so a
      // longer debounce loses the most recent entries.
    }, 0);
  }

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
      if (this.paused) {
        void action.setBadgeText({ text: "II" })?.catch?.(() => {});
        void action.setBadgeBackgroundColor?.({ color: "#F5A524" })?.catch?.(() => {});
        void action.setTitle?.({ title: "Browsme — paused (you have control)" })?.catch?.(() => {});
        return;
      }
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
    this.setPaused(false);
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

  /** Map an accessibility-tree ref (ax_N) into the page ref registry. */
  private async bindAxRef(tabId: number, ref: string): Promise<void> {
    const tagged = await this.deps.cdp.tagAxRef(tabId, ref).catch(() => false);
    if (!tagged) {
      throw new Error(`Accessibility ref '${ref}' no longer exists. Call read_page with source 'accessibility' again.`);
    }
    await this.deps.tabs.ensureA11yScript(tabId, 0);
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (r: string) => {
        const sel = `[data-browsme-axref="${r}"]`;
        const queue: Array<Document | ShadowRoot> = [document];
        while (queue.length) {
          const root = queue.shift()!;
          const el = root.querySelector(sel);
          if (el) {
            el.removeAttribute("data-browsme-axref");
            window.__browsmeElementMap ??= {};
            window.__browsmeElementMap[r] = new WeakRef(el);
            window.__browsmeElementReverseMap?.set(el, r);
            return true;
          }
          for (const n of Array.from(root.querySelectorAll("*"))) {
            const sr = (n as HTMLElement).shadowRoot;
            if (sr) queue.push(sr);
          }
        }
        return false;
      },
      args: [ref]
    });
  }

  private pushLog(entry: ToolExecutionLogEntry): void {
    this.logs.unshift(entry);
    if (this.logs.length > MAX_LOGS) {
      this.logs.length = MAX_LOGS;
    }
    this.schedulePersistLogs();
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
    source: ToolExecutionSource = "sidepanel",
    meta: ToolCallMeta = {}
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

    if (this.paused && source !== "sidepanel") {
      // Hold agent calls while the user has control (bounded, so bridge calls do
      // not time out silently); the agent gets an explicit 'paused' error to retry.
      const resumed = await this.waitWhilePaused(20_000);
      if (!resumed) {
        return {
          success: false,
          error: "The user has paused Browsme and taken control of the browser. Wait and retry this call later.",
          errorCode: "paused"
        };
      }
    }

    const settings = await this.deps.permissions.load();

    // External agents (bridge: MCP / CLI / HTTP / WebSocket) are sessions bound to
    // their own tab group. Unnamed callers share one default agent session.
    // Side Panel, shortcuts and schedules are the user's own actions.
    const agentSource = AGENT_SOURCES.has(source);
    const session = agentSource ? (meta.session ?? DEFAULT_AGENT_SESSION) : undefined;
    const confined = agentSource && (settings.agentTabPolicy ?? "own_tabs") === "own_tabs";
    const scope: TabScope = { lane: session ? `${source}:${session}` : source, label: session, confined };
    const laneTabs = this.deps.tabs.forLane(scope);

    // Confinement (single choke point, like Claude in Chrome's getTabForMcp): a
    // confined session may only name tabs inside its own group.
    if (confined && toolName !== "tabs_context") {
      const ids = [
        ...(typeof rawArgs.tabId === "number" ? [rawArgs.tabId] : []),
        ...(Array.isArray(rawArgs.tabIds) ? rawArgs.tabIds.filter((x): x is number => typeof x === "number") : [])
      ];
      for (const id of ids) {
        const tab = await chrome.tabs.get(id).catch(() => undefined);
        if (!tab || !(await laneTabs.isInSessionGroup(tab))) {
          const refusal: ToolResult = {
            success: false,
            errorCode: "tab_not_found",
            error: laneTabs.describeOutsideGroup(id, settings)
          };
          this.pushLog({
            id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tool: toolName,
            source,
            session,
            tabId: id,
            argsSummary: summarizeArgs(rawArgs),
            success: false,
            error: refusal.error,
            errorCode: refusal.errorCode,
            durationMs: Date.now() - start,
            timestamp: Date.now()
          });
          return refusal;
        }
      }
    }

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
        const activeTab = await laneTabs.resolveTabId(undefined, settings);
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
      () => {
        // A prompt is about to be shown: flag the session group with 🔔.
        if (session) void this.deps.tabs.setSessionStatus(scope, "attention", settings);
        return this.capturePermissionPreview(targetTabId, rawArgs);
      }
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
        session,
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
      session,
      tabId: targetTabId,
      source,
      startedAt: start
    });
    this.lastActivityAt = Date.now();
    this.updateActionBadge();
    this.onStateChange?.();
    if (session) void this.deps.tabs.setSessionStatus(scope, "running", settings);

    const showVisuals =
      targetTabId !== undefined && source !== "sidepanel" && !NON_PAGE_TOOLS.has(toolName);

    if (showVisuals && targetTabId !== undefined) {
      await this.deps.indicators.show(targetTabId, settings, `Browsme · ${label}`);
    }

    let result: ToolResult;
    try {
      const ctx: ToolContext = {
        ...this.deps,
        tabs: laneTabs,
        session,
        source,
        signal: controller.signal,
        executeTool: (name, args, s) => this.execute(name, args, s ?? source, { session })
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
      if (
        targetTabId !== undefined &&
        typeof rawArgs.ref === "string" &&
        rawArgs.ref.startsWith("ax_") &&
        (rawArgs.frameId === undefined || rawArgs.frameId === 0)
      ) {
        await this.bindAxRef(targetTabId, rawArgs.ref);
      }
      const work = handler(rawArgs, ctx);
      work.catch(() => {});
      result = await Promise.race([work, aborted]);

      const createdTabId =
        toolName === "tabs_create"
          ? (result.data as { id?: unknown } | undefined)?.id
          : (result.data as { createdTab?: unknown; tabId?: unknown } | undefined)?.createdTab
            ? (result.data as { tabId?: unknown }).tabId
            : undefined;
      if (result.success && source !== "sidepanel" && typeof createdTabId === "number") {
        targetTabId = targetTabId ?? createdTabId;
        await this.deps.indicators.show(
          createdTabId,
          settings,
          `Browsme · ${toolName === "tabs_create" ? "Opened tab" : label}`
        );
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
        errorCode: isAborted
          ? "aborted"
          : err instanceof NoAgentTabError || err instanceof TabOutsideGroupError
            ? "tab_not_found"
            : "tool_execution_failed"
      };
    } finally {
      this.activeControllers.delete(controller);
      this.activity.delete(controller);
      if (session && !Array.from(this.activity.values()).some((a) => a.session === session)) {
        void this.deps.tabs.setSessionStatus(scope, "done", settings);
      }
      this.lastActivityAt = Date.now();
      this.updateActionBadge();
      if (this.activeControllers.size === 0) {
        if (showVisuals || this.deps.indicators.hasActiveIndicators()) {
          this.scheduleIdleHide(settings.indicators.autoHideAfterIdleMs ?? 30_000);
        }
        if (this.deps.tabs.hasAgentCreatedTabs()) {
          const closeSec = settings.indicators.autoCloseAgentTabsSec ?? 0;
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
      session,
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
