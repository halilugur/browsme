export type AccessScope = "all_tabs" | "tab_group";

/**
 * own_tabs (default): agents only act implicitly on tabs they opened (in their
 * session's tab group); a call without tabId never falls back to the user's
 * active tab. active_tab: legacy behaviour (implicit calls use the active tab).
 */
export type AgentTabPolicy = "own_tabs" | "active_tab";

export type PermissionMode =
  | "autonomous"
  | "confirm_sensitive"
  | "ask_per_domain";

export type ToolCategory =
  | "interaction"
  | "dom"
  | "navigation"
  | "diagnostics"
  | "media"
  | "browser_data"
  | "shortcuts";

export type ToolRiskLevel = "read" | "write" | "sensitive";

export type BridgeTransportMode = "native" | "websocket" | "both";

export interface BridgeSettings {
  transportMode: BridgeTransportMode;
  wsUrl: string;
  authToken: string;
  autoConnect: boolean;
  nativeHostName: string;
}

export interface IndicatorSettings {
  showGlowBorder: boolean;
  showStatusBanner?: boolean;
  showPhantomCursor: boolean;
  showActionLabels: boolean;
  redactSensitiveFields: boolean;
  playNotificationSound: boolean;
  autoHideAfterIdleMs: number;
  autoDetachDebuggerSec: number;
  autoCloseAgentTabsSec: number;
}

export const SETTINGS_VERSION = 2;

export interface BrowsmeSettings {
  /** Schema version for migrations of stored settings. */
  settingsVersion?: number;
  accessScope: AccessScope;
  agentTabPolicy?: AgentTabPolicy;
  autoGroupNewTabs: boolean;
  defaultGroupTitle: string;
  defaultGroupColor:
    | "grey"
    | "blue"
    | "red"
    | "yellow"
    | "green"
    | "pink"
    | "purple"
    | "cyan"
    | "orange";
  permissionMode: PermissionMode;
  blockedUrlPatterns: string[];
  allowedUrlPatterns: string[];
  sensitiveTools: string[];
  bridge: BridgeSettings;
  indicators: IndicatorSettings;
}

export const DEFAULT_SENSITIVE_TOOLS: string[] = [
  "javascript_tool",
  "file_upload",
  "upload_image",
  "cookies_manage",
  "storage_manage",
  "downloads_manage",
  "handle_dialog",
  "network_intercept",
  "clipboard"
];

export const DEFAULT_SETTINGS: BrowsmeSettings = {
  settingsVersion: SETTINGS_VERSION,
  accessScope: "all_tabs",
  agentTabPolicy: "own_tabs",
  autoGroupNewTabs: true,
  defaultGroupTitle: "Browsme",
  defaultGroupColor: "cyan",
  permissionMode: "autonomous",
  blockedUrlPatterns: [],
  allowedUrlPatterns: [],
  sensitiveTools: [...DEFAULT_SENSITIVE_TOOLS],
  bridge: {
    transportMode: "native",
    wsUrl: "ws://127.0.0.1:9229/browsme",
    authToken: "",
    autoConnect: false,
    nativeHostName: "com.browsme.host"
  },
  indicators: {
    showGlowBorder: true,
    showStatusBanner: true,
    showPhantomCursor: true,
    showActionLabels: true,
    redactSensitiveFields: true,
    playNotificationSound: false,
    autoHideAfterIdleMs: 30_000,
    autoDetachDebuggerSec: 60,
    autoCloseAgentTabsSec: 30
  }
};

export interface PendingPermissionRequest {
  id: string;
  toolName: string;
  riskLevel: ToolRiskLevel;
  url: string;
  domain: string;
  argsPreview: string;
  source: ToolExecutionSource;
  createdAt: number;
  screenshotDataUrl?: string;
  coordinate?: [number, number];
  viewportWidth?: number;
  viewportHeight?: number;
}

export interface TabInfo {
  id: number;
  windowId: number;
  groupId: number;
  index: number;
  title: string;
  url: string;
  active: boolean;
  pinned: boolean;
  audible: boolean;
  status?: string;
  favIconUrl?: string;
}

export interface WindowInfo {
  id: number;
  focused: boolean;
  state?: string;
  width?: number;
  height?: number;
  tabCount: number;
}

export interface FrameInfo {
  frameId: number;
  parentFrameId: number;
  url: string;
  documentId?: string;
  errorOccurred?: boolean;
}

export interface ConsoleMessageEntry {
  id: string;
  type: string;
  text: string;
  timestamp: number;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  stackTrace?: string;
  domain: string;
}

export interface NetworkRequestEntry {
  requestId: string;
  url: string;
  method: string;
  resourceType?: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  failure?: string;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  timestamp: number;
  domain: string;
}

export interface JsDialogInfo {
  tabId: number;
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultPrompt?: string;
  url: string;
  openedAt: number;
}

export interface AccessibilityFindNodeMeta {
  visible: boolean;
  inViewport: boolean;
  disabled: boolean;
  texts: {
    aria?: string;
    label?: string;
    placeholder?: string;
    title?: string;
    alt?: string;
    value?: string;
    text?: string;
    container?: string;
    ids?: string;
    describedby?: string;
  };
}

export interface AccessibilityFindNode {
  ref: string;
  depth: number;
  role: string;
  name: string;
  href?: string;
  placeholder?: string;
  options?: string[];
  meta?: AccessibilityFindNodeMeta;
  frameId?: number;
}

export interface ImageEntry {
  id: string;
  base64: string;
  format: "png" | "jpeg" | "webp";
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  scale: number;
  tabId: number;
  createdAt: number;
}

export interface GifRecordingOptions {
  showClickIndicators?: boolean;
  showDragPaths?: boolean;
  showActionLabels?: boolean;
  showProgressBar?: boolean;
  showWatermark?: boolean;
  quality?: number;
}

export interface GifActionMeta {
  type: string;
  coordinate?: [number, number];
  start_coordinate?: [number, number];
  description?: string;
}

export interface GifFrameInput {
  base64: string;
  format: "png" | "jpeg" | "webp";
  viewportWidth: number;
  viewportHeight: number;
  delay?: number;
  action?: GifActionMeta;
}

export interface GifRecorderStatus {
  recording: boolean;
  tabId?: number;
  frameCount: number;
  startedAt?: number;
}

export interface ShortcutStep {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  delayAfterMs?: number;
  continueOnError?: boolean;
}

export type ScheduleFrequency =
  | "interval"
  | "once"
  | "daily"
  | "weekly"
  | "monthly"
  | "annually";

export interface ScheduleConfig {
  enabled: boolean;
  frequency?: ScheduleFrequency;
  intervalMinutes?: number;
  runAt?: string;
  timeOfDay?: string;
  dayOfWeek?: number;
  dayOfMonth?: number;
  month?: number;
  tabId?: number;
  nextRunAt?: number;
}

export interface RecordedWorkflowEvent {
  id: string;
  kind: "click" | "input" | "select" | "key" | "navigate" | "scroll" | "upload";
  timestamp: number;
  url?: string;
  tabId?: number;
  coordinate?: [number, number];
  ref?: string;
  selector?: string;
  label?: string;
  tagName?: string;
  value?: string | boolean;
  key?: string;
  isPassword?: boolean;
  /** scroll: window scroll position after scrolling. */
  scrollPosition?: [number, number];
  /** scroll: position before the gesture (filled in by the step compiler). */
  scrollFrom?: [number, number];
  /** upload: number of files the user picked. */
  fileCount?: number;
}

export interface WorkflowRecorderStatus {
  recording: boolean;
  tabId?: number;
  startedAt?: number;
  eventCount: number;
  compiledStepCount: number;
  events: RecordedWorkflowEvent[];
}

export interface ShortcutDefinition {
  id: string;
  name: string;
  description?: string;
  steps: ShortcutStep[];
  schedule?: ScheduleConfig;
  createdAt: number;
  updatedAt: number;
  lastRunAt?: number;
  lastRunSuccess?: boolean;
}

export type ToolExecutionSource =
  | "sidepanel"
  | "websocket"
  | "native"
  | "shortcut"
  | "schedule";

export interface AgentActivityEntry {
  tool: string;
  label: string;
  /** Caller session label (also the name of its tab group). */
  session?: string;
  tabId?: number;
  source: ToolExecutionSource;
  startedAt: number;
}

export interface ToolExecutionLogEntry {
  id: string;
  tool: string;
  source: ToolExecutionSource;
  session?: string;
  tabId?: number;
  url?: string;
  argsSummary: string;
  success: boolean;
  error?: string;
  errorCode?: string;
  durationMs: number;
  timestamp: number;
}

export type ConnectionState =
  | "connected"
  | "connecting"
  | "disconnected"
  | "unavailable"
  | "error";

export interface BridgeStatus {
  websocket: {
    state: ConnectionState;
    url: string;
    lastError?: string;
    lastConnectedAt?: number;
    reconnectAttempt: number;
  };
  native: {
    state: ConnectionState;
    hostName: string;
    httpUrl?: string;
    lastError?: string;
    lastPongAt?: number;
  };
}

export interface ToolImageContent {
  type: "image";
  data: string;
  mimeType: string;
  width?: number;
  height?: number;
}

export type ToolErrorCode =
  | "invalid_arguments"
  | "unknown_tool"
  | "tab_not_found"
  | "domain_blocked"
  | "permission_denied"
  | "permission_timeout"
  | "aborted"
  | "paused"
  | "cdp_error"
  | "ref_stale"
  | "element_not_found"
  | "security_check_failed"
  | "tool_execution_failed";

export interface ToolResult<T = unknown> {
  success: boolean;
  output?: string;
  data?: T;
  images?: ToolImageContent[];
  imageId?: string;
  error?: string;
  errorCode?: ToolErrorCode;
}
