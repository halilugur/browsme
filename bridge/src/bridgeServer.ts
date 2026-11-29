import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
  ChunkAssembler,
  TOOL_DEFINITIONS,
  isBridgeChunkMessage,
  normalizeSessionLabel,
  type BridgeEventMessage,
  type BridgeHelloMessage,
  type BridgeToolResponse,
  type ToolResult
} from "@browsme/shared";
import { handleMcpMessage, mcpSessionLabel, type McpRequest } from "./mcpCore.js";
import { acceptWebSocketUpgrade } from "./wsServer.js";

export interface BridgeServerOptions {
  host?: string;
  port?: number;
  authToken?: string;
  wsPath?: string;
  enableWebSocket?: boolean;
}

export interface ExtensionTransport {
  readonly kind: "native" | "websocket";
  readonly isOpen: boolean;
  send(message: unknown): void;
  close?(reason?: string): void;
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function hostnameOf(hostHeader: string | undefined): string {
  if (!hostHeader) return "";
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 ? h.slice(0, end + 1) : h;
  }
  return h.split(":")[0] ?? "";
}

/**
 * Browsers attach an Origin header to every cross-origin request and every
 * WebSocket handshake. CLI / MCP / Node clients send none. Only the Browsme
 * extension itself (chrome-extension://) is allowed to call from a browser
 * context; any web page origin is rejected so websites cannot drive the browser
 * through the local bridge (CSRF / DNS-rebinding protection).
 */
export function isTrustedBridgeOrigin(origin: string | undefined): boolean {
  if (origin === undefined || origin === "") return true;
  return /^chrome-extension:\/\/[a-p]{32}$/i.test(origin.trim());
}

export function isTrustedBridgeHost(hostHeader: string | undefined, configuredHost: string): boolean {
  const name = hostnameOf(hostHeader);
  if (!name) return true;
  if (LOOPBACK_HOSTNAMES.has(name)) return true;
  const configured = configuredHost.trim().toLowerCase();
  return configured !== "0.0.0.0" && configured !== "::" && name === configured;
}

interface PendingCall {
  resolve: (result: ToolResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class BrowsmeBridgeServer {
  private server: http.Server;
  private activeTransport: ExtensionTransport | null = null;
  private helloInfo: BridgeHelloMessage | null = null;
  private connectedAt: number | null = null;
  private pendingCalls = new Map<string, PendingCall>();
  private mcpSessions = new Map<string, string>();
  private recentEvents: BridgeEventMessage[] = [];
  private readonly chunkAssembler = new ChunkAssembler();
  private reqCounter = 0;
  private actualPort = 0;
  private isListening = false;
  private readonly host: string;
  private readonly port: number;
  /** Token fixed by BROWSME_TOKEN; when set it always wins. */
  private readonly envAuthToken: string;
  /** Effective token: env token, or the one the extension sent in `hello` over native stdio. */
  private authToken: string;
  private readonly wsPath: string;
  private readonly enableWebSocket: boolean;

  constructor(options: BridgeServerOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 9229;
    this.envAuthToken = options.authToken ?? "";
    this.authToken = this.envAuthToken;
    this.wsPath = options.wsPath ?? "/browsme";
    this.enableWebSocket = options.enableWebSocket ?? true;

    this.server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.server.requestTimeout = 0;

    this.server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  get listeningPort(): number {
    return this.actualPort || this.port;
  }

  get httpUrl(): string | null {
    return this.isListening ? `http://${this.host}:${this.listeningPort}` : null;
  }

  get isConnected(): boolean {
    return Boolean(this.activeTransport?.isOpen);
  }

  attachTransport(transport: ExtensionTransport): void {
    if (
      this.activeTransport &&
      this.activeTransport !== transport &&
      this.activeTransport.isOpen
    ) {
      this.activeTransport.close?.("Replaced by newer extension connection");
    }
    this.activeTransport = transport;
    this.connectedAt = Date.now();
  }

  detachTransport(transport: ExtensionTransport): void {
    if (this.activeTransport !== transport) return;
    this.activeTransport = null;
    this.connectedAt = null;
    this.chunkAssembler.clear();
    for (const [id, pending] of this.pendingCalls) {
      clearTimeout(pending.timer);
      pending.resolve({
        success: false,
        error: "Extension disconnected before completing tool call.",
        errorCode: "tool_execution_failed"
      });
      this.pendingCalls.delete(id);
    }
  }

  getStatus() {
    const httpUrl = this.httpUrl ?? `http://${this.host}:${this.listeningPort}`;
    return {
      ok: true,
      host: this.host,
      port: this.listeningPort,
      httpUrl,
      wsUrl: this.enableWebSocket
        ? `ws://${this.host}:${this.listeningPort}${this.wsPath}`
        : null,
      transport: this.activeTransport?.kind ?? null,
      connected: this.isConnected,
      authRequired: Boolean(this.authToken),
      connectedAt: this.connectedAt,
      extensionId: this.helloInfo?.extensionId ?? null,
      extensionVersion: this.helloInfo?.extensionVersion ?? null,
      toolCount: this.helloInfo?.tools?.length ?? TOOL_DEFINITIONS.length,
      recentEvents: this.recentEvents.slice(-20)
    };
  }

  getTools() {
    return this.helloInfo?.tools ?? TOOL_DEFINITIONS;
  }

  async start(): Promise<{ host: string; port: number; wsUrl: string; httpUrl: string }> {
    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        this.server.off("error", onErr);
        reject(err);
      };
      this.server.once("error", onErr);
      this.server.listen(this.port, this.host, () => {
        this.server.off("error", onErr);
        const addr = this.server.address();
        this.actualPort = typeof addr === "object" && addr ? addr.port : this.port;
        this.isListening = true;
        resolve();
      });
    });
    const httpUrl = `http://${this.host}:${this.listeningPort}`;
    return {
      host: this.host,
      port: this.listeningPort,
      httpUrl,
      wsUrl: `ws://${this.host}:${this.listeningPort}${this.wsPath}`
    };
  }

  async stop(): Promise<void> {
    this.isListening = false;
    this.chunkAssembler.clear();
    for (const [id, pending] of this.pendingCalls) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Bridge server shutting down"));
      this.pendingCalls.delete(id);
    }
    this.activeTransport?.close?.("Server shutting down");
    this.activeTransport = null;
    if (!this.server.listening) return;
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private resolveLocalFile(rawPath: string): { ok: true; absPath: string } | { ok: false; error: string } {
    const trimmed = rawPath.trim();
    if (!trimmed) {
      return { ok: false, error: "File path cannot be empty." };
    }
    const expanded =
      trimmed === "~"
        ? os.homedir()
        : trimmed.startsWith("~/")
          ? path.join(os.homedir(), trimmed.slice(2))
          : trimmed;
    const absPath = path.resolve(expanded);
    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile()) {
        return { ok: false, error: `Local path is not a file: '${absPath}'.` };
      }
      return { ok: true, absPath };
    } catch (err) {
      return {
        ok: false,
        error: `Local file not accessible '${absPath}': ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  private normalizeLocalUploadArgs(
    tool: string,
    args: Record<string, unknown>
  ): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
    if (tool === "file_upload" && Array.isArray(args.paths) && args.paths.length > 0) {
      const resolvedPaths: string[] = [];
      for (const entry of args.paths) {
        if (typeof entry !== "string") {
          return { ok: false, error: "Every entry in 'paths' must be a string file path." };
        }
        const resolved = this.resolveLocalFile(entry);
        if (!resolved.ok) return resolved;
        resolvedPaths.push(resolved.absPath);
      }
      return { ok: true, args: { ...args, paths: resolvedPaths } };
    }

    if (tool === "upload_image" && typeof args.filePath === "string" && args.filePath.trim()) {
      const resolved = this.resolveLocalFile(args.filePath);
      if (!resolved.ok) return resolved;
      return { ok: true, args: { ...args, filePath: resolved.absPath } };
    }

    return { ok: true, args };
  }

  async callTool(
    tool: string,
    args: Record<string, unknown> = {},
    options: { tabId?: number; timeoutMs?: number; session?: string } = {}
  ): Promise<ToolResult> {
    const session = normalizeSessionLabel(options.session);
    const normalized = this.normalizeLocalUploadArgs(tool, args);
    if (!normalized.ok) {
      return {
        success: false,
        error: normalized.error,
        errorCode: "invalid_arguments"
      };
    }

    const transport = this.activeTransport;
    if (!transport || !transport.isOpen) {
      return {
        success: false,
        error:
          "No Chrome extension connected to Browsme Bridge. Reload Browsme or click Native/WS in the Side Panel.",
        errorCode: "tool_execution_failed"
      };
    }

    this.reqCounter += 1;
    const id = `req_${Date.now()}_${this.reqCounter}`;
    const defaultTimeout = this.defaultTimeoutFor(tool, normalized.args);
    const timeoutMs = Math.max(
      1000,
      Math.min(600_000, options.timeoutMs ?? defaultTimeout)
    );

    return new Promise<ToolResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(id);
        resolve({
          success: false,
          error: `Tool '${tool}' timed out after ${timeoutMs}ms.`,
          errorCode: "tool_execution_failed"
        });
      }, timeoutMs);

      this.pendingCalls.set(id, { resolve, reject, timer });

      transport.send({
        type: "tool_request",
        id,
        tool,
        args: normalized.args,
        ...(options.tabId !== undefined ? { tabId: options.tabId } : {}),
        ...(session ? { session } : {})
      });
    });
  }

  handleExtensionMessage(raw: unknown, reply?: (payload: unknown) => void): void {
    let parsed: unknown = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (!parsed || typeof parsed !== "object") return;

    if (isBridgeChunkMessage(parsed)) {
      const assembled = this.chunkAssembler.push(parsed);
      if (assembled.status === "complete") {
        this.handleExtensionMessage(assembled.payload, reply);
      }
      return;
    }

    const msg = parsed as Record<string, unknown>;

    const sendReply =
      reply ??
      ((payload: unknown) => {
        if (this.activeTransport?.isOpen) {
          this.activeTransport.send(payload);
        }
      });

    if (msg.type === "ping") {
      sendReply({
        type: "pong",
        timestamp: Date.now(),
        ...(this.activeTransport?.kind === "native" ? { host: "com.browsme.host" } : {}),
        ...(this.httpUrl ? { httpUrl: this.httpUrl } : {})
      });
      return;
    }
    if (msg.type === "pong") return;

    if (msg.type === "hello") {
      this.helloInfo = msg as unknown as BridgeHelloMessage;
      // Native Messaging hosts are spawned by Chrome without custom environment,
      // so the extension delivers the API token over the trusted stdio channel.
      if (!this.envAuthToken && this.activeTransport?.kind === "native") {
        const t = (msg as { apiToken?: unknown }).apiToken;
        this.authToken = typeof t === "string" ? t.trim() : "";
      }
      return;
    }

    if (msg.type === "event") {
      this.recentEvents.push(msg as unknown as BridgeEventMessage);
      if (this.recentEvents.length > 50) this.recentEvents.shift();
      return;
    }

    if (msg.type === "tool_response") {
      const resp = msg as unknown as BridgeToolResponse;
      const pending = this.pendingCalls.get(resp.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingCalls.delete(resp.id);
        pending.resolve(resp.result);
      }
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (!this.enableWebSocket) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    if (
      !isTrustedBridgeOrigin(req.headers.origin) ||
      !isTrustedBridgeHost(req.headers.host, this.host)
    ) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname !== this.wsPath) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    if (this.authToken) {
      const queryToken = url.searchParams.get("token");
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
      if (queryToken !== this.authToken && bearer !== this.authToken) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
    }

    let transport: ExtensionTransport | null = null;
    const connRef = acceptWebSocketUpgrade(req, socket, head, {
      onMessage: (text) => {
        if (transport) {
          this.handleExtensionMessage(text, (payload) => transport?.send(payload));
        }
      },
      onClose: () => {
        if (transport) this.detachTransport(transport);
      },
      onError: () => {}
    });

    if (connRef) {
      transport = {
        kind: "websocket",
        get isOpen() {
          return connRef.isOpen;
        },
        send(message: unknown) {
          connRef.sendText(JSON.stringify(message));
        },
        close(reason?: string) {
          connRef.close(1000, reason ?? "Closing WebSocket transport");
        }
      };
      this.attachTransport(transport);
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      if (res.headersSent) return;
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...headers
      });
      res.end(JSON.stringify(body));
    };

    // No CORS headers on purpose: web pages must never be able to call the bridge.
    if (
      !isTrustedBridgeOrigin(req.headers.origin) ||
      !isTrustedBridgeHost(req.headers.host, this.host)
    ) {
      json(403, {
        success: false,
        error: "Forbidden: browser origins cannot access the Browsme bridge.",
        errorCode: "permission_denied"
      });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      await this.routeHttp(req, url, json);
    } catch (err) {
      json(500, {
        success: false,
        error: err instanceof Error ? err.message : String(err),
        errorCode: "tool_execution_failed"
      });
    }
  }

  /**
   * MCP Streamable HTTP endpoint (JSON responses, no server-initiated stream):
   * point MCP clients at http://127.0.0.1:9229/mcp instead of spawning stdio.
   */
  private async handleMcpHttp(
    req: IncomingMessage,
    json: (status: number, body: unknown, headers?: Record<string, string>) => void
  ): Promise<void> {
    if (req.method !== "POST") {
      json(405, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST for MCP requests." } });
      return;
    }
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
    } catch {
      json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const backend = {
      listTools: async () => this.getTools(),
      callTool: (name: string, args: Record<string, unknown>, session?: string) =>
        this.callTool(name, args, { session })
    };
    const messages = (Array.isArray(payload) ? payload : [payload]) as McpRequest[];

    // Streamable HTTP sessions: initialize mints an Mcp-Session-Id that maps to
    // this agent's session label (and therefore its own tab group).
    let mcpSessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : "";
    const init = messages.find((m) => m && m.method === "initialize");
    if (init) {
      mcpSessionId = `ms_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      const info = init.params?.clientInfo as { name?: unknown } | undefined;
      const headerLabel = normalizeSessionLabel(req.headers["x-browsme-session"]);
      this.mcpSessions.set(mcpSessionId, headerLabel ?? mcpSessionLabel(info?.name));
      if (this.mcpSessions.size > 200) this.mcpSessions.delete(this.mcpSessions.keys().next().value as string);
    }
    const session =
      this.mcpSessions.get(mcpSessionId) ?? normalizeSessionLabel(req.headers["x-browsme-session"]);

    const responses = [];
    for (const m of messages) {
      if (!m || typeof m !== "object") continue;
      const r = await handleMcpMessage(m, backend, session);
      if (r) responses.push(r);
    }
    const headers: Record<string, string> = mcpSessionId ? { "Mcp-Session-Id": mcpSessionId } : {};
    if (responses.length === 0) {
      json(202, {}, headers);
      return;
    }
    json(200, Array.isArray(payload) ? responses : responses[0], headers);
  }

  private defaultTimeoutFor(tool: string, args: Record<string, unknown>): number {
    if (tool === "file_upload" || tool === "upload_image") return 120_000;
    if (tool === "browser_batch" || tool === "shortcuts_execute") return 300_000;
    if (tool === "wait_for") {
      const t = typeof args.timeoutMs === "number" ? args.timeoutMs : 15_000;
      return Math.min(60_000, Math.max(200, t)) + 10_000;
    }
    if (tool === "computer" && (args.action === "wait" || args.action === "hold_key")) {
      const d = typeof args.duration === "number" ? args.duration : 1;
      return Math.min(30, Math.max(0, d)) * 1000 + 10_000;
    }
    if (tool === "gif_creator") return 120_000;
    if (tool === "downloads_manage" && args.action === "wait") {
      const t = typeof args.timeoutMs === "number" ? args.timeoutMs : 60_000;
      return Math.min(600_000, Math.max(500, t)) + 10_000;
    }
    return 30_000;
  }

  private async routeHttp(
    req: IncomingMessage,
    url: URL,
    json: (status: number, body: unknown, headers?: Record<string, string>) => void
  ): Promise<void> {
    if (this.authToken && (url.pathname.startsWith("/api/") || url.pathname === "/mcp")) {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
      if (bearer !== this.authToken) {
        json(401, { ok: false, error: "Unauthorized" });
        return;
      }
    }

    if (url.pathname === "/mcp") {
      await this.handleMcpHttp(req, json);
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      json(200, { ok: true, connected: this.isConnected });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      json(200, this.getStatus());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/tools") {
      json(200, { tools: this.getTools() });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tool") {
      const chunks: Buffer[] = [];
      for await (const ch of req) {
        chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
          string,
          unknown
        >;
      } catch {
        json(400, { success: false, error: "Invalid JSON body" });
        return;
      }

      const tool = typeof body.tool === "string" ? body.tool.trim() : "";
      if (!tool) {
        json(400, { success: false, error: "Missing 'tool' name" });
        return;
      }
      const args =
        typeof body.args === "object" && body.args !== null && !Array.isArray(body.args)
          ? (body.args as Record<string, unknown>)
          : {};
      const result = await this.callTool(tool, args, {
        tabId: typeof body.tabId === "number" ? body.tabId : undefined,
        timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
        session:
          normalizeSessionLabel(body.session) ?? normalizeSessionLabel(req.headers["x-browsme-session"])
      });
      json(result.success ? 200 : 500, result);
      return;
    }

    json(404, { error: "Not found" });
  }
}
