import type { ToolExecutionSource, ToolResult } from "@browsme/shared";
import type { CdpManager } from "../cdp.js";
import type { GifRecorder } from "../gifRecorder.js";
import type { ImageStore } from "../imageStore.js";
import type { IndicatorManager } from "../indicators.js";
import type { OffscreenManager } from "../offscreen.js";
import type { PermissionManager } from "../permissions.js";
import type { ShortcutManager } from "../shortcuts.js";
import type { TabManager } from "../tabs.js";
import type { WorkflowRecorderManager } from "../workflowRecorder.js";

export interface ToolContext {
  cdp: CdpManager;
  tabs: TabManager;
  permissions: PermissionManager;
  images: ImageStore;
  indicators: IndicatorManager;
  gifRecorder: GifRecorder;
  offscreen: OffscreenManager;
  shortcuts: ShortcutManager;
  workflowRecorder: WorkflowRecorderManager;
  source: ToolExecutionSource;
  /** Caller session label; its tabs live in a tab group of the same name. */
  session?: string;
  signal: AbortSignal;
  executeTool: (
    name: string,
    args: Record<string, unknown>,
    source?: ToolExecutionSource
  ) => Promise<ToolResult>;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolContext
) => Promise<ToolResult>;
