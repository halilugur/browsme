import {
  ChunkAssembler,
  DEFAULT_CHUNK_CHARS,
  NATIVE_EXT_MAX_SINGLE_BYTES,
  TOOL_DEFINITIONS,
  createBridgeEvent,
  createToolError,
  createToolResponse,
  isBridgeChunkMessage,
  parseBridgeMessage,
  splitJsonToBridgeChunks,
  type BridgeOutgoingMessage,
  type BridgeStatus,
  type BrowsmeSettings,
  type ToolExecutionSource,
  type ToolResult
} from "@browsme/shared";

export type BridgeToolHandler = (
  tool: string,
  args: Record<string, unknown>,
  source: ToolExecutionSource,
  meta?: { session?: string }
) => Promise<ToolResult>;

export class BridgeManager {
  private ws: WebSocket | null = null;
  private nativePort: chrome.runtime.Port | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private nativeHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private nativeReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manualDisconnect = false;
  private manualNativeDisconnect = false;
  private nativeReconnectAttempt = 0;
  private currentSettings: BrowsmeSettings | null = null;
  private nativeChunkAssembler = new ChunkAssembler();
  private wsChunkAssembler = new ChunkAssembler();
  private readonly textEncoder = new TextEncoder();
  private onStatusChange?: () => void;

  private status: BridgeStatus = {
    websocket: {
      state: "disconnected",
      url: "ws://127.0.0.1:9229/browsme",
      reconnectAttempt: 0
    },
    native: {
      state: "disconnected",
      hostName: "com.browsme.host"
    }
  };

  constructor(private toolHandler: BridgeToolHandler) {}

  onChange(cb: () => void): void {
    this.onStatusChange = cb;
  }

  getStatus(): BridgeStatus {
    return structuredClone(this.status);
  }

  isNativeConnected(): boolean {
    return Boolean(this.nativePort) && this.status.native.state === "connected";
  }

  private emitStatus(): void {
    this.onStatusChange?.();
  }

  private buildHello(includeApiToken = false): BridgeOutgoingMessage {
    const version = chrome.runtime.getManifest?.()?.version || "1.0.0";
    const apiToken = this.currentSettings?.bridge.authToken?.trim() ?? "";
    return {
      type: "hello",
      protocolVersion: "1.0",
      client: "browsme-extension",
      extensionId: chrome.runtime?.id,
      extensionVersion: version,
      ...(includeApiToken ? { apiToken } : {}),
      tools: TOOL_DEFINITIONS.map((t) => ({
        name: t.name,
        category: t.category,
        riskLevel: t.riskLevel,
        description: t.description,
        inputSchema: t.inputSchema
      }))
    };
  }

  applySettings(settings: BrowsmeSettings): void {
    const mode = settings.bridge.transportMode ?? "native";
    const prevUrl = this.currentSettings?.bridge.wsUrl;
    const prevToken = this.currentSettings?.bridge.authToken;
    const prevHost = this.currentSettings?.bridge.nativeHostName;
    this.currentSettings = settings;
    this.status.websocket.url = settings.bridge.wsUrl;
    this.status.native.hostName = settings.bridge.nativeHostName;

    if (this.nativePort && prevToken !== settings.bridge.authToken) {
      try {
        this.nativePort.postMessage(this.buildHello(true));
      } catch {
        // Port will reconnect and resend hello
      }
    }

    if (mode === "native") {
      if (this.ws || this.reconnectTimer) {
        this.disconnectWebSocket(false);
      }
      if (!this.nativePort || prevHost !== settings.bridge.nativeHostName) {
        void this.pingNativeHost(settings.bridge.nativeHostName).catch(() => {});
      }
      return;
    }

    if (mode === "websocket") {
      if (this.nativePort || this.status.native.state !== "disconnected") {
        this.disconnectNativeHost();
      }
    } else if (!this.nativePort || prevHost !== settings.bridge.nativeHostName) {
      void this.pingNativeHost(settings.bridge.nativeHostName).catch(() => {});
    }

    if (
      this.ws &&
      (prevUrl !== settings.bridge.wsUrl || prevToken !== settings.bridge.authToken)
    ) {
      this.disconnectWebSocket(false);
    }

    if (settings.bridge.autoConnect && !this.manualDisconnect) {
      this.connectWebSocket(settings);
    }
  }

  disconnectNativeHost(manual = true): void {
    this.manualNativeDisconnect = manual;
    if (this.nativeReconnectTimer) {
      clearTimeout(this.nativeReconnectTimer);
      this.nativeReconnectTimer = null;
    }
    this.stopNativeHeartbeat();
    this.nativeChunkAssembler.clear();
    if (this.nativePort) {
      const port = this.nativePort;
      this.nativePort = null;
      try {
        port.disconnect();
      } catch {
        // Ignore
      }
    }
    this.nativeReconnectAttempt = 0;
    this.status.native.httpUrl = undefined;
    this.status.native.state = "disconnected";
    this.status.native.lastError = undefined;
    this.emitStatus();
  }

  private startNativeHeartbeat(): void {
    this.stopNativeHeartbeat();
    this.nativeHeartbeatTimer = setInterval(() => {
      if (!this.nativePort) {
        this.stopNativeHeartbeat();
        return;
      }
      try {
        this.nativePort.postMessage({ type: "ping", timestamp: Date.now() });
      } catch {
        this.stopNativeHeartbeat();
        this.nativePort = null;
        this.status.native.httpUrl = undefined;
        this.status.native.state = "disconnected";
        this.emitStatus();
        if (!this.manualNativeDisconnect) {
          this.scheduleNativeReconnect();
        }
      }
    }, 20_000);
  }

  private stopNativeHeartbeat(): void {
    if (this.nativeHeartbeatTimer) {
      clearInterval(this.nativeHeartbeatTimer);
      this.nativeHeartbeatTimer = null;
    }
  }

  private scheduleNativeReconnect(): void {
    if (this.nativeReconnectTimer || this.manualNativeDisconnect) return;
    const mode = this.currentSettings?.bridge.transportMode ?? "native";
    if (mode === "websocket") return;

    const backoffMs = [1000, 2000, 4000, 8000, 15_000, 30_000];
    const delayMs = backoffMs[Math.min(this.nativeReconnectAttempt, backoffMs.length - 1)]!;
    this.nativeReconnectAttempt += 1;

    this.nativeReconnectTimer = setTimeout(() => {
      this.nativeReconnectTimer = null;
      if (this.manualNativeDisconnect) return;
      const activeMode = this.currentSettings?.bridge.transportMode ?? "native";
      if (activeMode === "websocket") return;
      void this.pingNativeHost(this.currentSettings?.bridge.nativeHostName).catch(() => {});
    }, delayMs);
  }

  connectWebSocket(settings?: BrowsmeSettings, resetAttempts = false): void {
    const activeSettings = settings ?? this.currentSettings;
    if (!activeSettings) return;
    this.manualDisconnect = false;
    if (resetAttempts) {
      this.status.websocket.reconnectAttempt = 0;
    }

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    let wsUrl = activeSettings.bridge.wsUrl.trim();
    if (!wsUrl) return;
    if (activeSettings.bridge.authToken.trim()) {
      const sep = wsUrl.includes("?") ? "&" : "?";
      wsUrl = `${wsUrl}${sep}token=${encodeURIComponent(activeSettings.bridge.authToken.trim())}`;
    }

    this.status.websocket.state = "connecting";
    this.status.websocket.url = activeSettings.bridge.wsUrl;
    this.status.websocket.lastError = undefined;
    this.emitStatus();

    try {
      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.status.websocket.state = "connected";
        this.status.websocket.lastConnectedAt = Date.now();
        this.status.websocket.reconnectAttempt = 0;
        this.status.websocket.lastError = undefined;
        this.emitStatus();

        this.sendWs(this.buildHello());
        this.startHeartbeat();
      };

      socket.onmessage = (event) => {
        const rawText = String(event.data);
        let payload: unknown = rawText;
        try {
          const parsed = JSON.parse(rawText) as unknown;
          if (isBridgeChunkMessage(parsed)) {
            const assembled = this.wsChunkAssembler.push(parsed);
            if (assembled.status === "pending") return;
            if (assembled.status === "error") {
              this.sendWs(createBridgeEvent("protocol_error", { error: assembled.error }));
              return;
            }
            payload = assembled.payload;
          } else {
            payload = parsed;
          }
        } catch {
          payload = rawText;
        }
        void this.handleIncomingMessage(payload, "websocket", (msg) =>
          this.sendWs(msg)
        );
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        this.status.websocket.lastError = "WebSocket connection failed";
        this.emitStatus();
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.stopHeartbeat();
        this.wsChunkAssembler.clear();
        this.ws = null;
        this.status.websocket.state = "disconnected";
        this.emitStatus();

        if (!this.manualDisconnect && this.currentSettings?.bridge.autoConnect) {
          this.scheduleReconnect();
        }
      };
    } catch (err) {
      this.status.websocket.state = "error";
      this.status.websocket.lastError =
        err instanceof Error ? err.message : String(err);
      this.emitStatus();
      if (!this.manualDisconnect && this.currentSettings?.bridge.autoConnect) {
        this.scheduleReconnect();
      }
    }
  }

  disconnectWebSocket(manual = true): void {
    this.manualDisconnect = manual;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.wsChunkAssembler.clear();
    if (this.ws) {
      const s = this.ws;
      this.ws = null;
      try {
        s.close(1000, "Client disconnected");
      } catch {
        // Ignore
      }
    }
    this.status.websocket.state = "disconnected";
    this.emitStatus();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const everConnected = this.status.websocket.lastConnectedAt !== undefined;
    const maxAttempts = everConnected ? 5 : 3;
    if (this.status.websocket.reconnectAttempt >= maxAttempts) {
      this.status.websocket.state = "disconnected";
      this.status.websocket.lastError =
        "No local bridge server listening — click WS pill to connect";
      this.emitStatus();
      return;
    }
    const attempt = this.status.websocket.reconnectAttempt + 1;
    this.status.websocket.reconnectAttempt = attempt;
    const delayMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(attempt - 1, 5)));
    this.emitStatus();

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect && this.currentSettings) {
        this.connectWebSocket(this.currentSettings);
      }
    }, delayMs);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.sendWs({ type: "ping", timestamp: Date.now() });
      }
    }, 20_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendWs(msg: BridgeOutgoingMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private postNativeMessage(port: chrome.runtime.Port, msg: BridgeOutgoingMessage): void {
    const json = JSON.stringify(msg);
    if (this.textEncoder.encode(json).byteLength > NATIVE_EXT_MAX_SINGLE_BYTES) {
      for (const chunk of splitJsonToBridgeChunks(json, DEFAULT_CHUNK_CHARS)) {
        port.postMessage(chunk);
      }
      return;
    }
    port.postMessage(msg);
  }

  broadcastEvent(event: string, payload: Record<string, unknown> = {}): void {
    const msg = createBridgeEvent(event, payload);
    this.sendWs(msg);
    try {
      if (this.nativePort) {
        this.postNativeMessage(this.nativePort, msg);
      }
    } catch {
      // Ignore native port error
    }
  }

  async pingNativeHost(hostName?: string): Promise<{ ok: boolean; error?: string }> {
    const targetHost =
      hostName || this.currentSettings?.bridge.nativeHostName || "com.browsme.host";
    if (this.nativePort && this.status.native.hostName !== targetHost) {
      this.disconnectNativeHost(false);
    }
    this.manualNativeDisconnect = false;
    if (this.nativeReconnectTimer) {
      clearTimeout(this.nativeReconnectTimer);
      this.nativeReconnectTimer = null;
    }
    this.status.native.hostName = targetHost;

    if (typeof chrome.runtime?.connectNative !== "function") {
      this.status.native.state = "unavailable";
      this.status.native.httpUrl = undefined;
      this.status.native.lastError = "Native messaging permission unavailable.";
      this.emitStatus();
      return { ok: false, error: this.status.native.lastError };
    }

    try {
      if (!this.nativePort) {
        const port = chrome.runtime.connectNative(targetHost);
        this.nativePort = port;
        port.onMessage.addListener((raw) => {
          if (this.nativePort !== port) return;
          let msgRaw: unknown = raw;
          if (isBridgeChunkMessage(msgRaw)) {
            const assembled = this.nativeChunkAssembler.push(msgRaw);
            if (assembled.status === "pending") return;
            if (assembled.status === "error") {
              this.postNativeMessage(
                port,
                createBridgeEvent("protocol_error", { error: assembled.error })
              );
              return;
            }
            msgRaw = assembled.payload;
          }
          if (
            msgRaw &&
            typeof msgRaw === "object" &&
            (msgRaw as { type?: string }).type === "pong"
          ) {
            const pong = msgRaw as { httpUrl?: unknown; httpError?: unknown };
            this.status.native.state = "connected";
            this.status.native.lastPongAt = Date.now();
            this.nativeReconnectAttempt = 0;
            if (typeof pong.httpUrl === "string") {
              this.status.native.httpUrl = pong.httpUrl;
            }
            this.status.native.lastError =
              typeof pong.httpError === "string" ? pong.httpError : undefined;
            this.emitStatus();
            return;
          }
          if (
            msgRaw &&
            typeof msgRaw === "object" &&
            (msgRaw as { type?: string }).type === "ping"
          ) {
            this.status.native.lastPongAt = Date.now();
          }
          void this.handleIncomingMessage(msgRaw, "native", (reply) => {
            if (this.nativePort === port) {
              this.postNativeMessage(port, reply);
            }
          });
        });
        port.onDisconnect.addListener(() => {
          if (this.nativePort !== port) return;
          const errMsg = chrome.runtime.lastError?.message || "Native host disconnected";
          const lower = errMsg.toLowerCase();
          const missing = lower.includes("not found") || lower.includes("forbidden");
          this.stopNativeHeartbeat();
          this.nativeChunkAssembler.clear();
          this.nativePort = null;
          this.status.native.httpUrl = undefined;
          this.status.native.state = missing ? "unavailable" : "disconnected";
          this.status.native.lastError = errMsg;
          this.emitStatus();
          if (!missing && !this.manualNativeDisconnect) {
            this.scheduleNativeReconnect();
          }
        });
      }

      const pingRes = await new Promise<{ ok: boolean; httpUrl?: string; httpError?: string }>(
        (resolve) => {
          const port = this.nativePort;
          if (!port) return resolve({ ok: false });

          const timeout = setTimeout(() => {
            cleanup();
            resolve({ ok: false });
          }, 2500);

          const onMsg = (msg: unknown) => {
            if (msg && typeof msg === "object" && (msg as { type?: string }).type === "pong") {
              const pong = msg as { httpUrl?: unknown; httpError?: unknown };
              cleanup();
              resolve({
                ok: true,
                httpUrl: typeof pong.httpUrl === "string" ? pong.httpUrl : undefined,
                httpError: typeof pong.httpError === "string" ? pong.httpError : undefined
              });
            }
          };
          const onDisc = () => {
            cleanup();
            resolve({ ok: false });
          };
          const cleanup = () => {
            clearTimeout(timeout);
            port.onMessage.removeListener(onMsg);
            port.onDisconnect.removeListener(onDisc);
          };

          port.onMessage.addListener(onMsg);
          port.onDisconnect.addListener(onDisc);
          port.postMessage({ type: "ping", timestamp: Date.now() });
        }
      );

      if (pingRes.ok) {
        this.status.native.state = "connected";
        this.status.native.lastPongAt = Date.now();
        this.nativeReconnectAttempt = 0;
        if (pingRes.httpUrl) {
          this.status.native.httpUrl = pingRes.httpUrl;
        }
        this.status.native.lastError = pingRes.httpError;
        this.startNativeHeartbeat();
        try {
          this.nativePort?.postMessage(this.buildHello(true));
        } catch {
          // Ignore
        }
      } else if (
        this.status.native.state !== "unavailable" &&
        !this.manualNativeDisconnect
      ) {
        this.scheduleNativeReconnect();
      }
      this.emitStatus();
      return { ok: pingRes.ok, error: this.status.native.lastError };
    } catch (err) {
      this.stopNativeHeartbeat();
      this.status.native.state = "unavailable";
      this.status.native.httpUrl = undefined;
      this.status.native.lastError =
        err instanceof Error ? err.message : String(err);
      this.emitStatus();
      return { ok: false, error: this.status.native.lastError };
    }
  }

  async handleIncomingMessage(
    raw: unknown,
    source: ToolExecutionSource,
    sendReply: (msg: BridgeOutgoingMessage) => void
  ): Promise<void> {
    const parsed = parseBridgeMessage(raw);
    if (!parsed.ok) {
      sendReply(createBridgeEvent("protocol_error", { error: parsed.error }));
      return;
    }

    const msg = parsed.message;
    if (msg.type === "ping") {
      sendReply({ type: "pong", timestamp: Date.now() });
      return;
    }
    if (msg.type === "pong") {
      return;
    }

    if (msg.type === "tool_request") {
      const mergedArgs =
        msg.tabId !== undefined && msg.args.tabId === undefined
          ? { ...msg.args, tabId: msg.tabId }
          : msg.args;

      try {
        const result = await this.toolHandler(msg.tool, mergedArgs, source, {
          session: msg.session
        });
        sendReply(createToolResponse(msg.id, msg.tool, result));
      } catch (err) {
        sendReply(
          createToolError(
            msg.id,
            msg.tool,
            err instanceof Error ? err.message : String(err)
          )
        );
      }
    }
  }
}
