import type {
  AgentActivityEntry,
  BridgeStatus,
  BrowsmeSettings,
  ConsoleMessageEntry,
  GifFrameInput,
  GifRecorderStatus,
  GifRecordingOptions,
  JsDialogInfo,
  NetworkRequestEntry,
  PendingPermissionRequest,
  RecordedWorkflowEvent,
  ShortcutDefinition,
  TabInfo,
  ToolExecutionLogEntry,
  ToolExecutionSource,
  ToolResult,
  WindowInfo,
  WorkflowRecorderStatus
} from "./types.js";
import type { ToolDefinition } from "./tools.js";

// ==================== External Bridge Wire Protocol ====================

export interface BridgeHelloMessage {
  type: "hello";
  protocolVersion: "1.0";
  client: "browsme-extension";
  extensionId?: string;
  extensionVersion: string;
  /** Bearer token the local HTTP/CLI/MCP API must require (native transport only). */
  apiToken?: string;
  tools: Array<Pick<ToolDefinition, "name" | "category" | "riskLevel" | "description" | "inputSchema">>;
}

export interface BridgeToolRequest {
  type: "tool_request";
  id: string;
  tool: string;
  args: Record<string, unknown>;
  tabId?: number;
  /**
   * Caller session label (e.g. "Claude Code · 3fa2"). Each session gets its own
   * "current tab" and its own tab group named after it.
   */
  session?: string;
}

/** Normalise a caller-supplied session label (or undefined when empty). */
export function normalizeSessionLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  return cleaned || undefined;
}

export interface BridgeToolResponse {
  type: "tool_response";
  id: string;
  tool: string;
  result: ToolResult;
}

export interface BridgeEventMessage {
  type: "event";
  event: string;
  payload: Record<string, unknown>;
  timestamp: number;
}

export interface BridgePingMessage {
  type: "ping";
  timestamp: number;
}

export interface BridgePongMessage {
  type: "pong";
  timestamp: number;
}

export interface BridgeChunkMessage {
  type: "chunk";
  chunkId: string;
  index: number;
  total: number;
  data: string;
}

export const NATIVE_HOST_MAX_SINGLE_BYTES = 700 * 1024;
export const NATIVE_EXT_MAX_SINGLE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_CHUNK_CHARS = 256 * 1024;
export const MAX_CHUNKED_MESSAGE_BYTES = 256 * 1024 * 1024;
const MAX_CHUNKS_PER_MESSAGE = 4096;

export type BridgeIncomingMessage =
  | BridgeToolRequest
  | BridgePingMessage
  | BridgePongMessage
  | BridgeChunkMessage;

export type BridgeOutgoingMessage =
  | BridgeHelloMessage
  | BridgeToolResponse
  | BridgeEventMessage
  | BridgePingMessage
  | BridgePongMessage
  | BridgeChunkMessage;

export function isBridgeChunkMessage(raw: unknown): raw is BridgeChunkMessage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj.type === "chunk" &&
    typeof obj.chunkId === "string" &&
    typeof obj.index === "number" &&
    typeof obj.total === "number" &&
    typeof obj.data === "string"
  );
}

let chunkSequence = 0;

export function splitJsonToBridgeChunks(
  json: string,
  chunkChars = DEFAULT_CHUNK_CHARS
): BridgeChunkMessage[] {
  const safeSize = Math.max(1024, Math.floor(chunkChars));
  chunkSequence = (chunkSequence + 1) % 1_000_000;
  const chunkId = `chk_${Date.now().toString(36)}_${chunkSequence}_${Math.random().toString(36).slice(2, 7)}`;
  if (json.length === 0) {
    return [{ type: "chunk", chunkId, index: 0, total: 1, data: "" }];
  }
  const total = Math.ceil(json.length / safeSize);
  const chunks: BridgeChunkMessage[] = [];
  for (let index = 0; index < total; index++) {
    const start = index * safeSize;
    chunks.push({
      type: "chunk",
      chunkId,
      index,
      total,
      data: json.slice(start, start + safeSize)
    });
  }
  return chunks;
}

export function splitToBridgeChunks(
  payload: unknown,
  chunkChars = DEFAULT_CHUNK_CHARS
): BridgeChunkMessage[] {
  return splitJsonToBridgeChunks(JSON.stringify(payload), chunkChars);
}

interface PendingChunkBuffer {
  total: number;
  received: number;
  totalChars: number;
  updatedAt: number;
  parts: Array<string | undefined>;
}

export type ChunkAssemblerResult =
  | { status: "pending" }
  | { status: "complete"; payload: unknown }
  | { status: "error"; error: string };

export class ChunkAssembler {
  private readonly buffers = new Map<string, PendingChunkBuffer>();

  constructor(
    private readonly maxBytes = MAX_CHUNKED_MESSAGE_BYTES,
    private readonly ttlMs = 60_000
  ) {}

  clear(): void {
    this.buffers.clear();
  }

  private pruneExpired(now: number): void {
    if (this.ttlMs <= 0) return;
    for (const [id, entry] of this.buffers) {
      if (now - entry.updatedAt > this.ttlMs) {
        this.buffers.delete(id);
      }
    }
  }

  push(msg: BridgeChunkMessage): ChunkAssemblerResult {
    const now = Date.now();
    this.pruneExpired(now);

    if (typeof msg.chunkId !== "string" || !msg.chunkId.trim()) {
      return { status: "error", error: "Chunk requires a non-empty 'chunkId'." };
    }
    if (!Number.isInteger(msg.total) || msg.total < 1 || msg.total > MAX_CHUNKS_PER_MESSAGE) {
      return {
        status: "error",
        error: `Chunk 'total' must be an integer between 1 and ${MAX_CHUNKS_PER_MESSAGE}.`
      };
    }
    if (!Number.isInteger(msg.index) || msg.index < 0 || msg.index >= msg.total) {
      return {
        status: "error",
        error: `Chunk 'index' (${String(msg.index)}) out of bounds for total ${msg.total}.`
      };
    }
    if (typeof msg.data !== "string") {
      return { status: "error", error: "Chunk 'data' must be a string." };
    }

    let entry = this.buffers.get(msg.chunkId);
    if (!entry) {
      entry = {
        total: msg.total,
        received: 0,
        totalChars: 0,
        updatedAt: now,
        parts: new Array<string | undefined>(msg.total)
      };
      this.buffers.set(msg.chunkId, entry);
    } else if (entry.total !== msg.total) {
      this.buffers.delete(msg.chunkId);
      return { status: "error", error: `Mismatched total for chunk '${msg.chunkId}'.` };
    }

    entry.updatedAt = now;
    if (entry.parts[msg.index] === undefined) {
      if (entry.totalChars + msg.data.length > this.maxBytes) {
        this.buffers.delete(msg.chunkId);
        return {
          status: "error",
          error: `Chunked message '${msg.chunkId}' exceeds maximum size of ${this.maxBytes} bytes.`
        };
      }
      entry.parts[msg.index] = msg.data;
      entry.received += 1;
      entry.totalChars += msg.data.length;
    }

    if (entry.received < entry.total) {
      return { status: "pending" };
    }

    this.buffers.delete(msg.chunkId);
    const fullJson = entry.parts.join("");
    try {
      const payload = JSON.parse(fullJson) as unknown;
      return { status: "complete", payload };
    } catch (err) {
      return {
        status: "error",
        error: `Invalid chunked JSON payload: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }
}

export function parseBridgeMessage(
  raw: string | unknown
): { ok: true; message: BridgeIncomingMessage } | { ok: false; error: string } {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return {
        ok: false,
        error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "Bridge message must be a JSON object." };
  }

  const msg = parsed as Record<string, unknown>;
  if (msg.type === "ping") {
    return {
      ok: true,
      message: {
        type: "ping",
        timestamp: typeof msg.timestamp === "number" ? msg.timestamp : Date.now()
      }
    };
  }
  if (msg.type === "pong") {
    return {
      ok: true,
      message: {
        type: "pong",
        timestamp: typeof msg.timestamp === "number" ? msg.timestamp : Date.now()
      }
    };
  }
  if (msg.type === "tool_request") {
    if (typeof msg.id !== "string" || !msg.id.trim()) {
      return { ok: false, error: "tool_request requires a non-empty string 'id'." };
    }
    if (typeof msg.tool !== "string" || !msg.tool.trim()) {
      return { ok: false, error: "tool_request requires a non-empty string 'tool'." };
    }
    const args =
      msg.args === undefined
        ? {}
        : typeof msg.args === "object" && msg.args !== null && !Array.isArray(msg.args)
          ? (msg.args as Record<string, unknown>)
          : null;
    if (!args) {
      return { ok: false, error: "tool_request 'args' must be an object." };
    }
    return {
      ok: true,
      message: {
        type: "tool_request",
        id: msg.id,
        tool: msg.tool,
        args,
        tabId: typeof msg.tabId === "number" ? msg.tabId : undefined,
        session: normalizeSessionLabel(msg.session)
      }
    };
  }

  return { ok: false, error: `Unsupported bridge message type: ${String(msg.type)}` };
}

export function createToolResponse(
  id: string,
  tool: string,
  result: ToolResult
): BridgeToolResponse {
  return { type: "tool_response", id, tool, result };
}

export function createToolError(
  id: string,
  tool: string,
  error: string,
  errorCode: ToolResult["errorCode"] = "tool_execution_failed"
): BridgeToolResponse {
  return {
    type: "tool_response",
    id,
    tool,
    result: { success: false, error, errorCode }
  };
}

export function createBridgeEvent(
  event: string,
  payload: Record<string, unknown> = {}
): BridgeEventMessage {
  return {
    type: "event",
    event,
    payload,
    timestamp: Date.now()
  };
}

// ==================== Internal Extension Runtime Messages ====================

export interface ExtensionStateSnapshot {
  settings: BrowsmeSettings;
  bridgeStatus: BridgeStatus;
  pendingPermissions: PendingPermissionRequest[];
  executionLogs: ToolExecutionLogEntry[];
  shortcuts: ShortcutDefinition[];
  gifStatus: GifRecorderStatus;
  workflowStatus: WorkflowRecorderStatus;
  agentRunning: boolean;
  activeTools: AgentActivityEntry[];
  /** User took over: new agent tool calls wait until resumed. */
  agentPaused: boolean;
  lastActivityAt?: number;
  grantedDomains: string[];
}

export type PermissionDecision = "allow_once" | "allow_domain" | "deny";

export type InternalMessage =
  | {
      type: "EXECUTE_TOOL";
      tool: string;
      args: Record<string, unknown>;
      source?: ToolExecutionSource;
      session?: string;
    }
  | { type: "GET_STATE" }
  | { type: "UPDATE_SETTINGS"; settings: Partial<BrowsmeSettings> }
  | { type: "CLEAR_DOMAIN_GRANTS" }
  | {
      type: "RESOLVE_PERMISSION";
      requestId: string;
      decision: PermissionDecision;
    }
  | { type: "STOP_AGENT"; targetTabId?: number }
  | { type: "CLEAR_LOGS" }
  | { type: "PAUSE_AGENT" }
  | { type: "RESUME_AGENT" }
  | { type: "GET_TABS" }
  | { type: "GET_CONSOLE"; tabId: number }
  | { type: "CLEAR_CONSOLE"; tabId: number }
  | { type: "GET_NETWORK"; tabId: number }
  | { type: "CLEAR_NETWORK"; tabId: number }
  | { type: "GET_DIALOGS"; tabId?: number }
  | { type: "BRIDGE_CONNECT" }
  | { type: "BRIDGE_DISCONNECT" }
  | { type: "NATIVE_PING" }
  | {
      type: "SHORTCUT_SAVE";
      shortcut: Omit<ShortcutDefinition, "id" | "createdAt" | "updatedAt"> & {
        id?: string;
      };
    }
  | { type: "SHORTCUT_DELETE"; id: string }
  | {
      type: "SHORTCUT_RUN";
      id: string;
      tabId?: number;
      variables?: Record<string, string>;
    }
  | { type: "GIF_STATUS" }
  | { type: "SW_KEEPALIVE" }
  | { type: "OFFSCREEN_PLAY_SOUND"; audioUrl: string; volume?: number }
  | {
      type: "GENERATE_GIF";
      frames: GifFrameInput[];
      options?: GifRecordingOptions;
    }
  | { type: "REVOKE_BLOB_URL"; blobUrl: string }
  | { type: "OFFSCREEN_CLIPBOARD"; op: "read" | "write"; text?: string }
  | { type: "OPEN_OPTIONS" }
  | { type: "OPEN_SIDEPANEL"; tabId?: number }
  | { type: "WORKFLOW_START"; tabId?: number }
  | { type: "WORKFLOW_STOP" }
  | { type: "WORKFLOW_CLEAR" }
  | { type: "WORKFLOW_SAVE"; name: string; description?: string }
  | {
      type: "WORKFLOW_EVENT";
      event: Omit<RecordedWorkflowEvent, "id" | "timestamp">;
    }
  | { type: "SWITCH_TO_MAIN_TAB" }
  | { type: "DISMISS_STATIC_INDICATOR_FOR_GROUP" }
  | { type: "STATIC_INDICATOR_HEARTBEAT" };

export interface TabsSnapshotResponse {
  tabs: TabInfo[];
  windows: WindowInfo[];
  activeTabId?: number;
}

export interface ConsoleSnapshotResponse {
  messages: ConsoleMessageEntry[];
}

export interface NetworkSnapshotResponse {
  requests: NetworkRequestEntry[];
}

export interface DialogsSnapshotResponse {
  dialogs: JsDialogInfo[];
}
