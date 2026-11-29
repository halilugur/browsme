import {
  extractDomain,
  redactSensitiveUrl,
  type ConsoleMessageEntry,
  type JsDialogInfo,
  type NetworkRequestEntry
} from "@browsme/shared";
import {
  computeScaledDimensions,
  getKeyDefinition,
  parseKeySequence,
  parseModifierString,
  screenshotToViewportCoord,
  type KeyDefinition
} from "./cdpKeymap.js";

const MAX_BUFFER_ITEMS = 500;
const MAX_BASE64_CHARS = 1_398_100;

export interface ScreenshotResult {
  base64: string;
  format: "png" | "jpeg";
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  scale: number;
}

export interface ScreenshotMetrics {
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  scale: number;
}

export interface BeforeunloadOutcome {
  action: "accepted" | "dismissed";
  url: string;
  timestamp: number;
}

export interface NetworkInterceptRule {
  id: string;
  urlPattern: string;
  method?: string;
  mode: "block" | "mock" | "modify_headers";
  status?: number;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  errorReason?: string;
  hitCount: number;
}

const SENSITIVE_HEADER_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)$/i;

function redactHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === undefined || v === null) continue;
    out[k] = SENSITIVE_HEADER_RE.test(k) ? "REDACTED" : String(v);
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function matchInterceptUrl(url: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim();
  if (!pattern || pattern === "*") return true;
  if (pattern.includes("*")) {
    const escaped = pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*");
    return new RegExp(escaped, "i").test(url);
  }
  return url.toLowerCase().includes(pattern.toLowerCase());
}

export class CdpManager {
  private attachedTabs = new Set<number>();
  private attachPromises = new Map<number, Promise<void>>();
  private consoleByTab = new Map<number, { domain: string; items: ConsoleMessageEntry[] }>();
  private networkByTab = new Map<number, { domain: string; items: NetworkRequestEntry[] }>();
  private inFlightNetworkByTab = new Map<number, Map<string, number>>();
  private lastNetworkActivityByTab = new Map<number, number>();
  private interceptRulesByTab = new Map<number, NetworkInterceptRule[]>();
  private dialogsByTab = new Map<number, JsDialogInfo>();
  private dialogSessionByTab = new Map<number, string | undefined>();
  private lastFileChooserByTab = new Map<
    number,
    { backendNodeId?: number; mode?: string; at: number }
  >();
  private fileChooserGuardRefs = new Map<number, number>();
  /** key: `${sessionId ?? ""}:${contextId}` — context ids are only unique per CDP session. */
  private executionContextsByTab = new Map<
    number,
    Map<string, { id: number; sessionId?: string; isDefault: boolean }>
  >();
  /** Flattened child sessions for out-of-process iframes (OOPIF), per tab. */
  private childSessionsByTab = new Map<number, Map<string, { url: string }>>();
  private requestSessionByTab = new Map<number, Map<string, string>>();
  private dragDataByTab = new Map<number, Record<string, unknown>>();
  private windowOpensByTab = new Map<number, Array<{ url: string; at: number }>>();
  private pinReasonsByTab = new Map<number, Set<string>>();
  private beforeunloadPolicyByTab = new Map<number, "accept" | "dismiss">();
  private beforeunloadOutcomeByTab = new Map<number, BeforeunloadOutcome>();
  private screencastRefs = new Map<number, { count: number; stopTimer?: ReturnType<typeof setTimeout> }>();
  private lastMetricsByTab = new Map<number, ScreenshotMetrics>();
  private lastCursorByTab = new Map<number, [number, number]>();
  private idleDetachTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private autoDetachSeconds = 60;
  private listenerRegistered = false;
  private platform: "mac" | "other" = "mac";

  constructor() {
    this.detectPlatform();
  }

  private detectPlatform(): void {
    chrome.runtime?.getPlatformInfo?.((info) => {
      this.platform = info?.os === "mac" ? "mac" : "other";
    });
  }

  initializeListeners(): void {
    if (this.listenerRegistered) return;
    this.listenerRegistered = true;

    chrome.debugger.onEvent.addListener((source, method, params) => {
      const tabId = source.tabId;
      if (tabId === undefined) return;
      const sessionId = (source as { sessionId?: string }).sessionId;
      this.handleDebuggerEvent(tabId, method, (params || {}) as Record<string, unknown>, sessionId);
    });

    chrome.debugger.onDetach.addListener((source) => {
      const tabId = source.tabId;
      if (tabId === undefined) return;
      this.attachedTabs.delete(tabId);
      this.dialogsByTab.delete(tabId);
      this.screencastRefs.delete(tabId);
      this.inFlightNetworkByTab.delete(tabId);
      this.lastNetworkActivityByTab.delete(tabId);
      this.interceptRulesByTab.delete(tabId);
      this.lastFileChooserByTab.delete(tabId);
      this.fileChooserGuardRefs.delete(tabId);
      this.pinReasonsByTab.delete(tabId);
      this.executionContextsByTab.delete(tabId);
      this.childSessionsByTab.delete(tabId);
      this.requestSessionByTab.delete(tabId);
      this.clearIdleDetachTimer(tabId);
    });
  }

  private handleDebuggerEvent(
    tabId: number,
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): void {
    if (method === "Target.attachedToTarget") {
      const child = typeof params.sessionId === "string" ? params.sessionId : undefined;
      const info = params.targetInfo as { type?: string; url?: string } | undefined;
      if (child && info?.type === "iframe") {
        let map = this.childSessionsByTab.get(tabId);
        if (!map) {
          map = new Map();
          this.childSessionsByTab.set(tabId, map);
        }
        map.set(child, { url: info.url ?? "" });
        void Promise.allSettled([
          this.rawCommand(tabId, "Runtime.enable", undefined, child),
          this.rawCommand(tabId, "Network.enable", undefined, child),
          this.rawCommand(tabId, "Page.enable", undefined, child),
          this.rawCommand(
            tabId,
            "Target.setAutoAttach",
            { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
            child
          ),
          this.rawCommand(tabId, "Runtime.runIfWaitingForDebugger", undefined, child)
        ]);
      }
      return;
    }
    if (method === "Target.detachedFromTarget") {
      const child = typeof params.sessionId === "string" ? params.sessionId : undefined;
      if (child) {
        this.childSessionsByTab.get(tabId)?.delete(child);
        const ctxs = this.executionContextsByTab.get(tabId);
        for (const [k, v] of ctxs ?? []) if (v.sessionId === child) ctxs!.delete(k);
      }
      return;
    }
    if (sessionId && method.startsWith("Network.") && typeof params.requestId === "string") {
      let map = this.requestSessionByTab.get(tabId);
      if (!map) {
        map = new Map();
        this.requestSessionByTab.set(tabId, map);
      }
      map.set(params.requestId, sessionId);
      if (map.size > 2000) map.delete(map.keys().next().value as string);
    }
    if (method === "Page.windowOpen" && !sessionId) {
      const url = typeof params.url === "string" ? params.url : "";
      if (url) {
        const list = this.windowOpensByTab.get(tabId) ?? [];
        list.push({ url, at: Date.now() });
        this.windowOpensByTab.set(tabId, list.slice(-20));
      }
      return;
    }
    if (method === "Input.dragIntercepted") {
      const data = params.data as Record<string, unknown> | undefined;
      if (data) this.dragDataByTab.set(tabId, data);
      return;
    }
    if (method === "Runtime.executionContextCreated") {
      const c = params.context as
        | { id?: number; auxData?: { isDefault?: boolean } }
        | undefined;
      if (typeof c?.id === "number") {
        let map = this.executionContextsByTab.get(tabId);
        if (!map) {
          map = new Map();
          this.executionContextsByTab.set(tabId, map);
        }
        map.set(`${sessionId ?? ""}:${c.id}`, {
          id: c.id,
          sessionId,
          isDefault: Boolean(c.auxData?.isDefault)
        });
      }
      return;
    }
    if (method === "Runtime.executionContextDestroyed") {
      const id = params.executionContextId;
      if (typeof id === "number") this.executionContextsByTab.get(tabId)?.delete(`${sessionId ?? ""}:${id}`);
      return;
    }
    if (method === "Runtime.executionContextsCleared") {
      const ctxs = this.executionContextsByTab.get(tabId);
      for (const [k, v] of ctxs ?? []) if (v.sessionId === sessionId) ctxs!.delete(k);
      return;
    }
    if (method === "Runtime.consoleAPICalled") {
      const args = Array.isArray(params.args) ? params.args : [];
      let text = "";
      for (const a of args as Array<{ value?: unknown; description?: string }>) {
        if (text.length > 16384) break;
        const piece = a.value !== undefined ? String(a.value) : a.description || "";
        text += (text ? " " : "") + piece.slice(0, 16384);
      }
      const stack = params.stackTrace as
        | { callFrames?: Array<{ url?: string; lineNumber?: number; columnNumber?: number }> }
        | undefined;
      const topFrame = stack?.callFrames?.[0];
      const url = topFrame?.url ? redactSensitiveUrl(topFrame.url) : undefined;
      const domain = url ? extractDomain(url) : "";
      this.pushConsole(tabId, domain, {
        id: `con_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        type: String(params.type || "log"),
        text,
        timestamp: typeof params.timestamp === "number" ? params.timestamp : Date.now(),
        url,
        lineNumber: topFrame?.lineNumber,
        columnNumber: topFrame?.columnNumber,
        domain
      });
    } else if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails as
        | {
            text?: string;
            url?: string;
            lineNumber?: number;
            columnNumber?: number;
            timestamp?: number;
            exception?: { description?: string };
            stackTrace?: {
              callFrames?: Array<{
                functionName?: string;
                url?: string;
                lineNumber?: number;
                columnNumber?: number;
              }>;
            };
          }
        | undefined;
      const url = details?.url ? redactSensitiveUrl(details.url) : undefined;
      const domain = url ? extractDomain(url) : "";
      const stackTrace = details?.stackTrace?.callFrames
        ?.map(
          (f) =>
            `    at ${f.functionName || "<anonymous>"} (${redactSensitiveUrl(f.url || "")}:${f.lineNumber ?? 0}:${f.columnNumber ?? 0})`
        )
        .join("\n");
      this.pushConsole(tabId, domain, {
        id: `exc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        type: "exception",
        text: details?.exception?.description || details?.text || "Uncaught exception",
        timestamp: details?.timestamp ?? Date.now(),
        url,
        lineNumber: details?.lineNumber,
        columnNumber: details?.columnNumber,
        stackTrace,
        domain
      });
    } else if (method === "Network.requestWillBeSent") {
      const reqId = String(params.requestId || "");
      const req = params.request as
        | { url?: string; method?: string; headers?: Record<string, unknown> }
        | undefined;
      const redirect = params.redirectResponse as { status?: number } | undefined;
      if (redirect) {
        const existing = this.findLastNetwork(tabId, reqId);
        if (existing) existing.status = redirect.status;
      }
      if (reqId) {
        let inflight = this.inFlightNetworkByTab.get(tabId);
        if (!inflight) {
          inflight = new Map();
          this.inFlightNetworkByTab.set(tabId, inflight);
        }
        inflight.set(reqId, Date.now());
        this.lastNetworkActivityByTab.set(tabId, Date.now());
      }
      if (req?.url) {
        const docUrl = typeof params.documentURL === "string" ? params.documentURL : req.url;
        const domain = extractDomain(docUrl);
        this.pushNetwork(tabId, domain, {
          requestId: reqId,
          url: redactSensitiveUrl(req.url),
          method: String(req.method || "GET"),
          resourceType: typeof params.type === "string" ? params.type : undefined,
          requestHeaders: redactHeaders(req.headers),
          timestamp: Date.now(),
          domain
        });
      }
    } else if (method === "Network.responseReceived") {
      const reqId = String(params.requestId || "");
      const resType = typeof params.type === "string" ? params.type : "";
      if (reqId && (resType === "EventSource" || resType === "WebSocket")) {
        this.inFlightNetworkByTab.get(tabId)?.delete(reqId);
        this.lastNetworkActivityByTab.set(tabId, Date.now());
      }
      const resp = params.response as
        | {
            status?: number;
            statusText?: string;
            mimeType?: string;
            headers?: Record<string, unknown>;
          }
        | undefined;
      const entry = this.findLastNetwork(tabId, reqId);
      if (entry && resp) {
        entry.status = resp.status;
        entry.statusText = resp.statusText;
        entry.mimeType = resp.mimeType;
        entry.responseHeaders = redactHeaders(resp.headers) ?? entry.responseHeaders;
      }
    } else if (method === "Network.requestServedFromCache") {
      const reqId = String(params.requestId || "");
      if (reqId) {
        this.inFlightNetworkByTab.get(tabId)?.delete(reqId);
        this.lastNetworkActivityByTab.set(tabId, Date.now());
      }
    } else if (method === "Network.requestWillBeSentExtraInfo") {
      const reqId = String(params.requestId || "");
      const entry = this.findLastNetwork(tabId, reqId);
      const extra = redactHeaders(params.headers);
      if (entry && extra) {
        entry.requestHeaders = { ...(entry.requestHeaders ?? {}), ...extra };
      }
    } else if (method === "Network.responseReceivedExtraInfo") {
      const reqId = String(params.requestId || "");
      const entry = this.findLastNetwork(tabId, reqId);
      const extra = redactHeaders(params.headers);
      if (entry && extra) {
        entry.responseHeaders = { ...(entry.responseHeaders ?? {}), ...extra };
      }
    } else if (method === "Network.loadingFinished") {
      const reqId = String(params.requestId || "");
      if (reqId) {
        this.inFlightNetworkByTab.get(tabId)?.delete(reqId);
        this.lastNetworkActivityByTab.set(tabId, Date.now());
      }
    } else if (method === "Network.loadingFailed") {
      const reqId = String(params.requestId || "");
      if (reqId) {
        this.inFlightNetworkByTab.get(tabId)?.delete(reqId);
        this.lastNetworkActivityByTab.set(tabId, Date.now());
      }
      const entry = this.findLastNetwork(tabId, reqId);
      if (entry) {
        const reasons = [
          typeof params.errorText === "string" ? params.errorText : "",
          params.canceled ? "canceled" : "",
          typeof params.blockedReason === "string" ? `blocked (${params.blockedReason})` : ""
        ].filter(Boolean);
        entry.failure = reasons.join(", ") || "loading_failed";
      }
    } else if (method === "Fetch.requestPaused") {
      void this.handleFetchPaused(tabId, params);
    } else if (method === "Page.javascriptDialogOpening") {
      const dialogType = String(params.type || "alert") as JsDialogInfo["type"];
      const policy = dialogType === "beforeunload" ? this.beforeunloadPolicyByTab.get(tabId) : undefined;
      if (dialogType === "beforeunload" && policy) {
        // Only auto-resolve when the agent armed a policy (navigate / handle_dialog).
        // A user closing or leaving the page must keep seeing the native prompt.
        const accept = policy === "accept";
        this.beforeunloadPolicyByTab.delete(tabId);
        this.beforeunloadOutcomeByTab.set(tabId, {
          action: accept ? "accepted" : "dismissed",
          url: typeof params.url === "string" ? params.url : "",
          timestamp: Date.now()
        });
        chrome.debugger.sendCommand(
          { tabId, ...(sessionId ? { sessionId } : {}) } as chrome.debugger.Debuggee,
          "Page.handleJavaScriptDialog",
          { accept },
          () => {
            void chrome.runtime.lastError;
          }
        );
      } else {
        this.dialogSessionByTab.set(tabId, sessionId);
        this.dialogsByTab.set(tabId, {
          tabId,
          type: dialogType,
          message: String(params.message || ""),
          defaultPrompt: typeof params.defaultPrompt === "string" ? params.defaultPrompt : undefined,
          url: typeof params.url === "string" ? params.url : "",
          openedAt: Date.now()
        });
      }
    } else if (method === "Page.javascriptDialogClosed") {
      this.dialogsByTab.delete(tabId);
    } else if (method === "Page.fileChooserOpened") {
      this.lastFileChooserByTab.set(tabId, {
        backendNodeId: typeof params.backendNodeId === "number" ? params.backendNodeId : undefined,
        mode: typeof params.mode === "string" ? params.mode : undefined,
        at: Date.now()
      });
    } else if (method === "Page.frameNavigated") {
      const frame = params.frame as { parentId?: string; url?: string } | undefined;
      // Child (OOPIF) sessions report their iframe as a root frame; only the tab's
      // own session describes a real top-level navigation.
      if (frame && !frame.parentId && !sessionId) {
        this.inFlightNetworkByTab.delete(tabId);
        if (frame.url) {
          const newDomain = extractDomain(frame.url);
          const curCon = this.consoleByTab.get(tabId);
          if (curCon && curCon.domain && newDomain && curCon.domain !== newDomain) {
            this.consoleByTab.delete(tabId);
          }
          const curNet = this.networkByTab.get(tabId);
          if (curNet && curNet.domain && newDomain && curNet.domain !== newDomain) {
            this.networkByTab.delete(tabId);
          }
        }
      }
    }
  }

  private findLastNetwork(tabId: number, requestId: string): NetworkRequestEntry | undefined {
    const items = this.networkByTab.get(tabId)?.items;
    if (!items) return undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]?.requestId === requestId) return items[i];
    }
    return undefined;
  }

  private pushConsole(tabId: number, domain: string, entry: ConsoleMessageEntry): void {
    let bucket = this.consoleByTab.get(tabId);
    if (!bucket) {
      bucket = { domain, items: [] };
      this.consoleByTab.set(tabId, bucket);
    } else if (domain && !bucket.domain) {
      bucket.domain = domain;
    }
    bucket.items.push(entry);
    if (bucket.items.length > MAX_BUFFER_ITEMS) {
      bucket.items.splice(0, bucket.items.length - MAX_BUFFER_ITEMS);
    }
  }

  private pushNetwork(tabId: number, domain: string, entry: NetworkRequestEntry): void {
    let bucket = this.networkByTab.get(tabId);
    if (!bucket) {
      bucket = { domain, items: [] };
      this.networkByTab.set(tabId, bucket);
    } else if (domain && !bucket.domain) {
      bucket.domain = domain;
    }
    bucket.items.push(entry);
    if (bucket.items.length > MAX_BUFFER_ITEMS) {
      bucket.items.splice(0, bucket.items.length - MAX_BUFFER_ITEMS);
    }
  }

  setBeforeunloadPolicy(tabId: number, policy: "accept" | "dismiss"): void {
    this.beforeunloadPolicyByTab.set(tabId, policy);
  }

  clearBeforeunloadPolicy(tabId: number): void {
    this.beforeunloadPolicyByTab.delete(tabId);
  }

  consumeBeforeunloadOutcome(tabId: number): BeforeunloadOutcome | undefined {
    const out = this.beforeunloadOutcomeByTab.get(tabId);
    this.beforeunloadOutcomeByTab.delete(tabId);
    return out;
  }

  getLastScreenshotMetrics(tabId: number): ScreenshotMetrics | undefined {
    return this.lastMetricsByTab.get(tabId);
  }

  resolveCoordinate(
    tabId: number,
    coord: [number, number],
    space: "viewport" | "screenshot" = "viewport"
  ): [number, number] {
    if (space !== "screenshot") return coord;
    const metrics = this.lastMetricsByTab.get(tabId);
    if (!metrics || metrics.scale <= 0) return coord;
    return screenshotToViewportCoord(coord[0], coord[1], metrics.scale);
  }

  getCursorPosition(tabId: number): [number, number] {
    return this.lastCursorByTab.get(tabId) ?? [0, 0];
  }

  getConsoleMessages(tabId: number, clear = false): ConsoleMessageEntry[] {
    const items = [...(this.consoleByTab.get(tabId)?.items ?? [])];
    if (clear) this.consoleByTab.delete(tabId);
    return items;
  }

  clearConsoleMessages(tabId: number): void {
    this.consoleByTab.delete(tabId);
  }

  getNetworkRequests(tabId: number, clear = false): NetworkRequestEntry[] {
    const items = [...(this.networkByTab.get(tabId)?.items ?? [])];
    if (clear) this.networkByTab.delete(tabId);
    return items;
  }

  getNetworkActivity(tabId: number): { inFlight: number; lastActivityAt: number } {
    const inflight = this.inFlightNetworkByTab.get(tabId);
    if (inflight) {
      const staleBefore = Date.now() - 15_000;
      for (const [id, startedAt] of inflight.entries()) {
        if (startedAt < staleBefore) {
          inflight.delete(id);
        }
      }
    }
    return {
      inFlight: inflight?.size ?? 0,
      lastActivityAt: this.lastNetworkActivityByTab.get(tabId) ?? 0
    };
  }

  async getNetworkResponseBody(
    tabId: number,
    requestId: string
  ): Promise<{ body: string; base64Encoded: boolean }> {
    const res = await this.sessionCommand<{ body?: string; base64Encoded?: boolean }>(
      tabId,
      this.requestSessionByTab.get(tabId)?.get(requestId),
      "Network.getResponseBody",
      { requestId }
    );
    return {
      body: typeof res.body === "string" ? res.body : "",
      base64Encoded: Boolean(res.base64Encoded)
    };
  }

  private async handleFetchPaused(
    tabId: number,
    params: Record<string, unknown>
  ): Promise<void> {
    const requestId = String(params.requestId || "");
    if (!requestId) return;
    try {
      const req = params.request as
        | { url?: string; method?: string; headers?: Record<string, string> }
        | undefined;
      const url = String(req?.url || "");
      const method = String(req?.method || "GET").toUpperCase();
      const rules = this.interceptRulesByTab.get(tabId) ?? [];
      const matched = rules.find(
        (r) =>
          matchInterceptUrl(url, r.urlPattern) &&
          (!r.method || r.method.toUpperCase() === method)
      );

      if (!matched) {
        await this.rawCommand(tabId, "Fetch.continueRequest", { requestId });
        return;
      }

      matched.hitCount += 1;

      if (matched.mode === "block") {
        await this.rawCommand(tabId, "Fetch.failRequest", {
          requestId,
          errorReason: matched.errorReason || "BlockedByClient"
        });
        return;
      }

      if (matched.mode === "mock") {
        const hdrs: Array<{ name: string; value: string }> = [];
        let hasContentType = false;
        if (matched.headers) {
          for (const [k, v] of Object.entries(matched.headers)) {
            if (k.toLowerCase() === "content-type") hasContentType = true;
            hdrs.push({ name: k, value: String(v) });
          }
        }
        if (!hasContentType) {
          hdrs.push({
            name: "content-type",
            value: matched.contentType || "application/json; charset=utf-8"
          });
        }
        await this.rawCommand(tabId, "Fetch.fulfillRequest", {
          requestId,
          responseCode: matched.status ?? 200,
          responseHeaders: hdrs,
          body: utf8ToBase64(matched.body ?? "")
        });
        return;
      }

      const mergedMap = new Map<string, string>();
      if (req?.headers) {
        for (const [k, v] of Object.entries(req.headers)) {
          mergedMap.set(k, String(v));
        }
      }
      if (matched.headers) {
        for (const [k, v] of Object.entries(matched.headers)) {
          mergedMap.set(k, String(v));
        }
      }
      const mergedHeaders = Array.from(mergedMap.entries()).map(([name, value]) => ({
        name,
        value
      }));
      await this.rawCommand(tabId, "Fetch.continueRequest", {
        requestId,
        headers: mergedHeaders
      });
    } catch {
      await this.rawCommand(tabId, "Fetch.continueRequest", { requestId }).catch(() => {});
    }
  }

  async addInterceptRule(
    tabId: number,
    input: Omit<NetworkInterceptRule, "id" | "hitCount"> & { id?: string }
  ): Promise<NetworkInterceptRule> {
    await this.attach(tabId);
    const rules = this.interceptRulesByTab.get(tabId) ?? [];
    const rule: NetworkInterceptRule = {
      ...input,
      id:
        input.id?.trim() ||
        `ic_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      hitCount: 0
    };
    const wasEmpty = rules.length === 0;
    const idx = rules.findIndex((r) => r.id === rule.id);
    if (idx >= 0) rules[idx] = rule;
    else rules.push(rule);
    this.interceptRulesByTab.set(tabId, rules);
    this.clearIdleDetachTimer(tabId);
    if (wasEmpty) {
      await this.sendCommand(tabId, "Fetch.enable", {
        patterns: [{ urlPattern: "*", requestStage: "Request" }]
      });
    }
    return { ...rule };
  }

  async removeInterceptRule(tabId: number, ruleId: string): Promise<boolean> {
    const rules = this.interceptRulesByTab.get(tabId);
    if (!rules) return false;
    const next = rules.filter((r) => r.id !== ruleId);
    if (next.length === rules.length) return false;
    if (next.length === 0) {
      this.interceptRulesByTab.delete(tabId);
      await this.sendCommand(tabId, "Fetch.disable", {}).catch(() => {});
      this.touchTabActivity(tabId);
    } else {
      this.interceptRulesByTab.set(tabId, next);
    }
    return true;
  }

  listInterceptRules(tabId: number): NetworkInterceptRule[] {
    return (this.interceptRulesByTab.get(tabId) ?? []).map((r) => ({ ...r }));
  }

  async clearInterceptRules(tabId: number): Promise<number> {
    const rules = this.interceptRulesByTab.get(tabId) ?? [];
    const count = rules.length;
    this.interceptRulesByTab.delete(tabId);
    if (count > 0) {
      await this.sendCommand(tabId, "Fetch.disable", {}).catch(() => {});
      this.touchTabActivity(tabId);
    }
    return count;
  }

  clearNetworkRequests(tabId: number): void {
    this.networkByTab.delete(tabId);
  }

  getOpenDialogs(tabId?: number): JsDialogInfo[] {
    if (tabId !== undefined) {
      const d = this.dialogsByTab.get(tabId);
      return d ? [d] : [];
    }
    return Array.from(this.dialogsByTab.values());
  }

  setAutoDetachSeconds(seconds: number): void {
    this.autoDetachSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 60);
    if (this.autoDetachSeconds === 0) {
      for (const timer of this.idleDetachTimers.values()) clearTimeout(timer);
      this.idleDetachTimers.clear();
    }
  }

  private clearIdleDetachTimer(tabId: number): void {
    const t = this.idleDetachTimers.get(tabId);
    if (t) {
      clearTimeout(t);
      this.idleDetachTimers.delete(tabId);
    }
  }

  /**
   * Keep the debugger attached while stateful CDP overrides are active. Detaching
   * silently resets device emulation, network throttling and Fetch interception.
   */
  setPinned(tabId: number, reason: string, pinned: boolean): void {
    let reasons = this.pinReasonsByTab.get(tabId);
    if (pinned) {
      if (!reasons) {
        reasons = new Set();
        this.pinReasonsByTab.set(tabId, reasons);
      }
      reasons.add(reason);
      this.clearIdleDetachTimer(tabId);
    } else if (reasons) {
      reasons.delete(reason);
      if (reasons.size === 0) this.pinReasonsByTab.delete(tabId);
      if (this.attachedTabs.has(tabId)) this.touchTabActivity(tabId);
    }
  }

  isPinned(tabId: number): boolean {
    return (
      (this.pinReasonsByTab.get(tabId)?.size ?? 0) > 0 ||
      (this.interceptRulesByTab.get(tabId)?.length ?? 0) > 0
    );
  }

  private touchTabActivity(tabId: number): void {
    this.clearIdleDetachTimer(tabId);
    if (this.autoDetachSeconds <= 0) return;
    if (this.isPinned(tabId)) return;
    const timer = setTimeout(() => {
      this.idleDetachTimers.delete(tabId);
      void this.detach(tabId);
    }, this.autoDetachSeconds * 1000);
    this.idleDetachTimers.set(tabId, timer);
  }

  cleanupTab(tabId: number): void {
    this.clearIdleDetachTimer(tabId);
    this.attachedTabs.delete(tabId);
    this.attachPromises.delete(tabId);
    this.consoleByTab.delete(tabId);
    this.networkByTab.delete(tabId);
    this.inFlightNetworkByTab.delete(tabId);
    this.lastNetworkActivityByTab.delete(tabId);
    this.interceptRulesByTab.delete(tabId);
    this.dialogsByTab.delete(tabId);
    this.lastFileChooserByTab.delete(tabId);
    this.fileChooserGuardRefs.delete(tabId);
    this.pinReasonsByTab.delete(tabId);
    this.executionContextsByTab.delete(tabId);
    this.childSessionsByTab.delete(tabId);
    this.requestSessionByTab.delete(tabId);
    this.dragDataByTab.delete(tabId);
    this.windowOpensByTab.delete(tabId);
    this.beforeunloadPolicyByTab.delete(tabId);
    this.beforeunloadOutcomeByTab.delete(tabId);
    this.screencastRefs.delete(tabId);
    this.lastMetricsByTab.delete(tabId);
    this.lastCursorByTab.delete(tabId);
  }

  async attach(tabId: number): Promise<void> {
    this.initializeListeners();
    if (this.attachedTabs.has(tabId)) {
      this.touchTabActivity(tabId);
      return;
    }

    const inflight = this.attachPromises.get(tabId);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        await chrome.debugger.attach({ tabId }, "1.3");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.toLowerCase().includes("already attached")) {
          throw err;
        }
      }
      this.attachedTabs.add(tabId);
      this.touchTabActivity(tabId);
      await Promise.allSettled([
        this.rawCommand(tabId, "Page.enable"),
        this.rawCommand(tabId, "Runtime.enable"),
        this.rawCommand(tabId, "Network.enable"),
        this.rawCommand(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }),
        // Expose out-of-process iframes as flattened child sessions (console,
        // network, JS evaluation and file inputs inside cross-origin iframes).
        this.rawCommand(tabId, "Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true
        })
      ]);
    })().finally(() => {
      this.attachPromises.delete(tabId);
    });

    this.attachPromises.set(tabId, promise);
    return promise;
  }

  async detach(tabId: number): Promise<void> {
    this.clearIdleDetachTimer(tabId);
    if (!this.attachedTabs.has(tabId)) return;
    this.attachedTabs.delete(tabId);
    this.pinReasonsByTab.delete(tabId);
    this.fileChooserGuardRefs.delete(tabId);
    this.executionContextsByTab.delete(tabId);
    this.childSessionsByTab.delete(tabId);
    this.requestSessionByTab.delete(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Ignore already detached
    }
  }

  async detachAll(): Promise<void> {
    for (const timer of this.idleDetachTimers.values()) clearTimeout(timer);
    this.idleDetachTimers.clear();
    const ids = Array.from(this.attachedTabs);
    await Promise.allSettled(ids.map((id) => this.detach(id)));
  }

  private rawCommand<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<T> {
    // Chrome 125+: a sessionId routes the command to a flattened child target (OOPIF).
    const target = (sessionId ? { tabId, sessionId } : { tabId }) as chrome.debugger.Debuggee;
    return new Promise((resolve, reject) => {
      chrome.debugger.sendCommand(target, method, params, (result) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve((result || {}) as T);
        }
      });
    });
  }

  async sessionCommand<T = Record<string, unknown>>(
    tabId: number,
    sessionId: string | undefined,
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    if (!sessionId) return this.sendCommand<T>(tabId, method, params);
    await this.attach(tabId);
    this.touchTabActivity(tabId);
    return this.rawCommand<T>(tabId, method, params, sessionId);
  }

  /** URLs this tab opened via window.open / target=_blank since `sinceMs`. */
  getWindowOpensSince(tabId: number, sinceMs: number): string[] {
    return (this.windowOpensByTab.get(tabId) ?? []).filter((w) => w.at >= sinceMs).map((w) => w.url);
  }

  getChildSessionIds(tabId: number): string[] {
    return Array.from(this.childSessionsByTab.get(tabId)?.keys() ?? []);
  }

  async sendCommand<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    await this.attach(tabId);
    this.touchTabActivity(tabId);
    try {
      return await this.rawCommand<T>(tabId, method, params);
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (msg.includes("not attached") || msg.includes("detached")) {
        this.attachedTabs.delete(tabId);
        await this.attach(tabId);
        return await this.rawCommand<T>(tabId, method, params);
      }
      throw err;
    }
  }

  /**
   * Run an agent input action while native file pickers are intercepted, so a
   * click on an upload button cannot pop an OS dialog that steals focus. The
   * interception is scoped to the action: the user's own clicks keep working.
   */
  async withFileChooserGuard<T>(
    tabId: number,
    action: () => Promise<T>,
    settleMs = 200
  ): Promise<{ result: T; fileChooser?: { backendNodeId?: number; mode?: string } }> {
    const startedAt = Date.now();
    await this.attach(tabId);
    const refs = this.fileChooserGuardRefs.get(tabId) ?? 0;
    this.fileChooserGuardRefs.set(tabId, refs + 1);
    if (refs === 0) {
      await this.rawCommand(tabId, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(
        () => {}
      );
    }
    try {
      const result = await action();
      await new Promise((r) => setTimeout(r, settleMs));
      const chooser = this.lastFileChooserByTab.get(tabId);
      const opened = chooser && chooser.at >= startedAt ? chooser : undefined;
      if (opened) this.lastFileChooserByTab.delete(tabId);
      return {
        result,
        fileChooser: opened ? { backendNodeId: opened.backendNodeId, mode: opened.mode } : undefined
      };
    } finally {
      const left = (this.fileChooserGuardRefs.get(tabId) ?? 1) - 1;
      if (left <= 0) {
        this.fileChooserGuardRefs.delete(tabId);
        if (this.attachedTabs.has(tabId)) {
          await this.rawCommand(tabId, "Page.setInterceptFileChooserDialog", {
            enabled: false
          }).catch(() => {});
        }
      } else {
        this.fileChooserGuardRefs.set(tabId, left);
      }
    }
  }

  private async isForegroundTab(tabId: number): Promise<boolean> {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab?.active) return false;
      const win = await chrome.windows.get(tab.windowId);
      return Boolean(win?.focused && win.state !== "minimized");
    } catch {
      return true;
    }
  }

  // Wake up compositor on background tabs using minimal screencast frames
  private async startBackgroundDrawing(tabId: number): Promise<() => void> {
    const existing = this.screencastRefs.get(tabId) ?? { count: 0 };
    if (existing.stopTimer) {
      clearTimeout(existing.stopTimer);
      existing.stopTimer = undefined;
    }
    existing.count += 1;
    this.screencastRefs.set(tabId, existing);

    if (existing.count === 1) {
      await this.rawCommand(tabId, "Page.startScreencast", {
        format: "jpeg",
        quality: 1,
        maxWidth: 16,
        maxHeight: 16,
        everyNthFrame: 30
      }).catch(() => {});
    }

    return () => {
      const rec = this.screencastRefs.get(tabId);
      if (!rec) return;
      rec.count = Math.max(0, rec.count - 1);
      if (rec.count === 0) {
        rec.stopTimer = setTimeout(() => {
          this.screencastRefs.delete(tabId);
          void this.rawCommand(tabId, "Page.stopScreencast", {}).catch(() => {});
        }, 400);
      }
    };
  }

  private async drawTabPulse(tabId: number): Promise<void> {
    await this.rawCommand(tabId, "Page.captureScreenshot", {
      format: "jpeg",
      quality: 1,
      captureBeyondViewport: false,
      fromSurface: true
    }).catch(() => {});
  }

  async click(
    tabId: number,
    x: number,
    y: number,
    options: { button?: "left" | "right" | "middle"; clickCount?: number; modifiers?: string } = {}
  ): Promise<void> {
    const button = options.button ?? "left";
    const clickCount = options.clickCount ?? 1;
    const modifiers = parseModifierString(options.modifiers);
    const buttons = button === "right" ? 2 : button === "middle" ? 4 : 1;
    this.lastCursorByTab.set(tabId, [x, y]);

    await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      modifiers
    });

    for (let i = 1; i <= clickCount; i++) {
      await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button,
        buttons,
        clickCount: i,
        modifiers
      });
      await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button,
        buttons: 0,
        clickCount: i,
        modifiers
      });
    }
  }

  async mouseDown(
    tabId: number,
    x: number,
    y: number,
    options: { button?: "left" | "right" | "middle"; modifiers?: string } = {}
  ): Promise<void> {
    const button = options.button ?? "left";
    const modifiers = parseModifierString(options.modifiers);
    const buttons = button === "right" ? 2 : button === "middle" ? 4 : 1;
    this.lastCursorByTab.set(tabId, [x, y]);
    await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      modifiers
    });
    await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button,
      buttons,
      clickCount: 1,
      modifiers
    });
  }

  async mouseUp(
    tabId: number,
    x: number,
    y: number,
    options: { button?: "left" | "right" | "middle"; modifiers?: string } = {}
  ): Promise<void> {
    const button = options.button ?? "left";
    const modifiers = parseModifierString(options.modifiers);
    this.lastCursorByTab.set(tabId, [x, y]);
    await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button,
      buttons: 0,
      clickCount: 1,
      modifiers
    });
  }

  async move(tabId: number, x: number, y: number): Promise<void> {
    this.lastCursorByTab.set(tabId, [x, y]);
    await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y
    });
  }

  async drag(
    tabId: number,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    modifiersStr?: string
  ): Promise<{ html5: boolean }> {
    const modifiers = parseModifierString(modifiersStr);
    this.lastCursorByTab.set(tabId, [startX, startY]);
    this.dragDataByTab.delete(tabId);
    // Synthetic mouse moves never start a native HTML5 drag session (dragstart /
    // drop never fire). With drag interception Chrome hands us the drag data so
    // we can complete it with Input.dispatchDragEvent, like Puppeteer does.
    const intercepting = await this.sendCommand(tabId, "Input.setInterceptDrags", { enabled: true })
      .then(() => true)
      .catch(() => false);
    let html5 = false;
    try {
      await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: startX,
        y: startY,
        modifiers
      });
      await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: startX,
        y: startY,
        button: "left",
        buttons: 1,
        clickCount: 1,
        modifiers
      });

      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const ix = Math.round(startX + ((endX - startX) * i) / steps);
        const iy = Math.round(startY + ((endY - startY) * i) / steps);
        await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: ix,
          y: iy,
          button: "left",
          buttons: 1,
          modifiers
        });
        if (intercepting && this.dragDataByTab.has(tabId)) break;
      }

      const dragData = this.dragDataByTab.get(tabId);
      if (intercepting && dragData) {
        html5 = true;
        for (const type of ["dragEnter", "dragOver", "drop"] as const) {
          await this.sendCommand(tabId, "Input.dispatchDragEvent", {
            type,
            x: endX,
            y: endY,
            data: dragData,
            modifiers
          });
        }
      }

      this.lastCursorByTab.set(tabId, [endX, endY]);
      await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: endX,
        y: endY,
        button: "left",
        buttons: 0,
        clickCount: 1,
        modifiers
      });
    } finally {
      this.dragDataByTab.delete(tabId);
      if (intercepting) {
        await this.rawCommand(tabId, "Input.setInterceptDrags", { enabled: false }).catch(() => {});
      }
    }
    return { html5 };
  }

  async scroll(
    tabId: number,
    x: number,
    y: number,
    direction: "up" | "down" | "left" | "right",
    amount = 3
  ): Promise<void> {
    this.lastCursorByTab.set(tabId, [x, y]);
    const stepPx = Math.max(1, Math.min(10, amount)) * 120;
    const deltaX = direction === "left" ? -stepPx : direction === "right" ? stepPx : 0;
    const deltaY = direction === "up" ? -stepPx : direction === "down" ? stepPx : 0;

    await this.sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX,
      deltaY
    });
  }

  private async keyDownOnly(
    tabId: number,
    def: KeyDefinition,
    modifiers: number,
    commands: string[] = []
  ): Promise<void> {
    const producesText = Boolean(def.text) && (modifiers === 0 || modifiers === 8);
    const params: Record<string, unknown> = {
      type: producesText ? "keyDown" : "rawKeyDown",
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      nativeVirtualKeyCode: def.keyCode,
      modifiers,
      text: producesText ? (def.text ?? "") : "",
      unmodifiedText: def.unmodifiedText ?? (producesText ? (def.text ?? "") : ""),
      location: def.location ?? 0,
      isKeypad: def.isKeypad ?? false
    };
    if (commands.length > 0) {
      params.commands = commands;
    }
    await this.sendCommand(tabId, "Input.dispatchKeyEvent", params);
  }

  private async keyUpOnly(
    tabId: number,
    def: KeyDefinition,
    modifiers: number
  ): Promise<void> {
    await this.sendCommand(tabId, "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      nativeVirtualKeyCode: def.keyCode,
      modifiers,
      location: def.location ?? 0
    });
  }

  private async dispatchSingleKey(
    tabId: number,
    def: KeyDefinition,
    modifiers: number,
    commands: string[] = []
  ): Promise<void> {
    await this.keyDownOnly(tabId, def, modifiers, commands);
    await this.keyUpOnly(tabId, def, modifiers);
  }

  async typeText(tabId: number, text: string): Promise<void> {
    const normalized = text.replace(/\r\n/g, "\n");
    for (const ch of normalized) {
      if (ch === "\n" || ch === "\r") {
        const enterDef = getKeyDefinition("Enter")!;
        await this.dispatchSingleKey(tabId, enterDef, 0);
        continue;
      }
      const def = getKeyDefinition(ch);
      if (def) {
        await this.dispatchSingleKey(tabId, def, def.shiftRequired ? 8 : 0);
      } else {
        await this.sendCommand(tabId, "Input.insertText", { text: ch });
      }
    }
  }

  async pressKeys(tabId: number, text: string, repeat = 1): Promise<void> {
    const steps = parseKeySequence(text, this.platform);
    const count = Math.max(1, Math.min(100, repeat));
    for (let r = 0; r < count; r++) {
      for (const step of steps) {
        if (step.type === "text" && step.text) {
          await this.sendCommand(tabId, "Input.insertText", { text: step.text });
        } else if (step.keyInfo) {
          await this.dispatchSingleKey(
            tabId,
            step.keyInfo,
            step.modifiers,
            step.commands
          );
        }
      }
    }
  }

  async holdKey(
    tabId: number,
    text: string,
    durationSec: number,
    signal?: AbortSignal
  ): Promise<void> {
    const steps = parseKeySequence(text, this.platform);
    const keyStep = steps.find((s) => s.keyInfo);
    if (!keyStep?.keyInfo) {
      throw new Error(`Invalid key '${text}' for hold_key.`);
    }

    const ms = Math.max(50, Math.min(10_000, Math.round(durationSec * 1000)));
    await this.keyDownOnly(tabId, keyStep.keyInfo, keyStep.modifiers, keyStep.commands);
    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(new Error("Aborted"));
        const t = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(t);
          reject(new Error("Aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    } finally {
      await this.keyUpOnly(tabId, keyStep.keyInfo, keyStep.modifiers).catch(() => {});
    }
  }

  private async getMainFrameUrl(tabId: number): Promise<string | undefined> {
    try {
      const tree = await this.sendCommand<{ frameTree?: { frame?: { url?: string } } }>(
        tabId,
        "Page.getFrameTree"
      );
      return tree.frameTree?.frame?.url;
    } catch {
      return undefined;
    }
  }

  async captureScreenshot(
    tabId: number,
    options: {
      scale?: number;
      clip?: { x: number; y: number; width: number; height: number };
      fullPage?: boolean;
      format?: "png" | "jpeg";
    } = {}
  ): Promise<ScreenshotResult> {
    await this.attach(tabId);
    const fg = await this.isForegroundTab(tabId);
    let stopDrawing: (() => void) | null = null;
    if (!fg) {
      stopDrawing = await this.startBackgroundDrawing(tabId);
      await this.drawTabPulse(tabId);
    }

    try {
      const originBefore = await this.getMainFrameUrl(tabId);

      const layout = await this.sendCommand<{
        cssLayoutViewport?: { clientWidth?: number; clientHeight?: number; pageX?: number; pageY?: number };
        layoutViewport?: { clientWidth?: number; clientHeight?: number; pageX?: number; pageY?: number };
        cssVisualViewport?: { pageX?: number; pageY?: number };
        cssContentSize?: { width?: number; height?: number };
        contentSize?: { width?: number; height?: number };
      }>(tabId, "Page.getLayoutMetrics");

      const viewportW =
        layout.cssLayoutViewport?.clientWidth ??
        layout.layoutViewport?.clientWidth ??
        1280;
      const viewportH =
        layout.cssLayoutViewport?.clientHeight ??
        layout.layoutViewport?.clientHeight ??
        800;

      const reqFormat = options.format ?? "png";
      const captureParams: Record<string, unknown> = {
        format: reqFormat,
        fromSurface: true
      };
      let captureW = viewportW;
      let captureH = viewportH;

      if (options.clip) {
        // Callers pass viewport (client) coordinates; CDP clip is in document
        // coordinates, so add the current scroll offset or scrolled pages
        // capture the wrong region.
        const scrollX =
          layout.cssVisualViewport?.pageX ?? layout.cssLayoutViewport?.pageX ?? layout.layoutViewport?.pageX ?? 0;
        const scrollY =
          layout.cssVisualViewport?.pageY ?? layout.cssLayoutViewport?.pageY ?? layout.layoutViewport?.pageY ?? 0;
        captureW = Math.max(1, options.clip.width);
        captureH = Math.max(1, options.clip.height);
        captureParams.clip = {
          x: Math.max(0, options.clip.x) + scrollX,
          y: Math.max(0, options.clip.y) + scrollY,
          width: captureW,
          height: captureH,
          scale: 1
        };
      } else if (options.fullPage) {
        const contentW = Math.max(
          viewportW,
          Math.ceil(layout.cssContentSize?.width ?? layout.contentSize?.width ?? viewportW)
        );
        const contentH = Math.min(
          16_000,
          Math.max(
            viewportH,
            Math.ceil(layout.cssContentSize?.height ?? layout.contentSize?.height ?? viewportH)
          )
        );
        captureW = contentW;
        captureH = contentH;
        captureParams.captureBeyondViewport = true;
        captureParams.clip = {
          x: 0,
          y: 0,
          width: contentW,
          height: contentH,
          scale: 1
        };
      }

      let shot = await this.sendCommand<{ data: string }>(
        tabId,
        "Page.captureScreenshot",
        captureParams
      );

      // Verify tab did not navigate mid-capture
      const originAfter = await this.getMainFrameUrl(tabId);
      if (
        originBefore &&
        originAfter &&
        extractDomain(originBefore) !== extractDomain(originAfter)
      ) {
        shot = await this.sendCommand<{ data: string }>(
          tabId,
          "Page.captureScreenshot",
          captureParams
        );
      }

      const maxDim = options.fullPage && !options.clip ? 4096 : 1600;
      const targetDims = computeScaledDimensions(captureW, captureH, options.scale ?? 1, maxDim);

      let outBase64 = shot.data;
      let outFormat: "png" | "jpeg" = reqFormat;

      if (typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap === "function") {
        const binary = atob(shot.data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: `image/${reqFormat}` });
        const bitmap = await createImageBitmap(blob);
        // CDP captures at devicePixelRatio (2x on Retina). Always normalise to the
        // CSS-pixel target size, otherwise the reported scale (1.0) is wrong and
        // coordinates read off the image land at twice the intended position.
        const sizeMatches =
          Math.abs(bitmap.width - targetDims.width) <= 1 &&
          Math.abs(bitmap.height - targetDims.height) <= 1;
        if (sizeMatches && shot.data.length <= MAX_BASE64_CHARS) {
          bitmap.close();
        } else {
          const canvas = new OffscreenCanvas(targetDims.width, targetDims.height);
          const ctx = canvas.getContext("2d")!;
          ctx.drawImage(bitmap, 0, 0, targetDims.width, targetDims.height);
          bitmap.close();

          let outBlob = await canvas.convertToBlob({ type: `image/${outFormat}`, quality: 0.85 });
          outBase64 = await blobToBase64(outBlob);

          if (outBase64.length > MAX_BASE64_CHARS) {
            outFormat = "jpeg";
            for (const q of [0.8, 0.65, 0.5]) {
              outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: q });
              outBase64 = await blobToBase64(outBlob);
              if (outBase64.length <= MAX_BASE64_CHARS) break;
            }
          }
        }
      }

      if (!options.clip && !options.fullPage) {
        this.lastMetricsByTab.set(tabId, {
          width: targetDims.width,
          height: targetDims.height,
          viewportWidth: viewportW,
          viewportHeight: viewportH,
          scale: targetDims.effectiveScale
        });
      }

      return {
        base64: outBase64,
        format: outFormat,
        width: targetDims.width,
        height: targetDims.height,
        viewportWidth: viewportW,
        viewportHeight: viewportH,
        scale: targetDims.effectiveScale
      };
    } finally {
      stopDrawing?.();
    }
  }

  async handleDialog(
    tabId: number,
    accept: boolean,
    promptText?: string
  ): Promise<void> {
    await this.sessionCommand(tabId, this.dialogSessionByTab.get(tabId), "Page.handleJavaScriptDialog", {
      accept,
      promptText
    });
    this.dialogsByTab.delete(tabId);
    this.dialogSessionByTab.delete(tabId);
  }

  async evaluate(
    tabId: number,
    expression: string,
    options: {
      awaitPromise?: boolean;
      returnByValue?: boolean;
      replMode?: boolean;
      contextId?: number;
      sessionId?: string;
    } = {}
  ): Promise<{ value: unknown; error?: string }> {
    const runEval = (replMode: boolean) =>
      this.sessionCommand<{
        result?: { type?: string; value?: unknown; description?: string; subtype?: string };
        exceptionDetails?: {
          text?: string;
          exception?: { description?: string; value?: unknown };
        };
      }>(tabId, options.sessionId, "Runtime.evaluate", {
        expression,
        awaitPromise: options.awaitPromise ?? true,
        returnByValue: options.returnByValue ?? true,
        replMode,
        userGesture: true,
        ...(options.contextId !== undefined ? { contextId: options.contextId } : {})
      });

    let res = await runEval(options.replMode ?? false);
    if (options.replMode === undefined && res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || "";
      if (msg.includes("await is only valid")) {
        res = await runEval(true);
      }
    }

    if (res.exceptionDetails) {
      const errMsg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Evaluation threw an error";
      return { value: undefined, error: errMsg };
    }

    const r = res.result;
    if (!r) return { value: undefined };
    if (r.value !== undefined) return { value: r.value };
    if (r.type === "undefined") return { value: undefined };
    return { value: r.description ?? `[${r.type}]` };
  }

  /**
   * Find the default (page MAIN world) execution context of a frame that was
   * tagged with `globalThis.__browsmeFrameMark = mark`. Evaluating there via CDP
   * is not subject to the page's CSP (unlike `new Function` in the page).
   * Cross-process iframes (OOPIF) are searched through their auto-attached child sessions.
   */
  async findExecutionContextByMark(
    tabId: number,
    mark: string
  ): Promise<{ contextId: number; sessionId?: string } | undefined> {
    await this.attach(tabId);
    const scan = async (): Promise<{ contextId: number; sessionId?: string } | undefined> => {
      const contexts = this.executionContextsByTab.get(tabId);
      if (!contexts) return undefined;
      for (const info of contexts.values()) {
        if (!info.isDefault) continue;
        const res = await this.sessionCommand<{ result?: { value?: unknown } }>(
          tabId,
          info.sessionId,
          "Runtime.evaluate",
          { expression: "globalThis.__browsmeFrameMark", returnByValue: true, contextId: info.id }
        ).catch(() => undefined);
        if (res?.result?.value === mark) return { contextId: info.id, sessionId: info.sessionId };
      }
      return undefined;
    };
    let found = await scan();
    if (found === undefined) {
      // Contexts may predate our listener (already attached): re-enable to replay them.
      this.executionContextsByTab.delete(tabId);
      for (const sid of [undefined, ...this.getChildSessionIds(tabId)]) {
        await this.rawCommand(tabId, "Runtime.disable", undefined, sid).catch(() => {});
        await this.rawCommand(tabId, "Runtime.enable", undefined, sid).catch(() => {});
      }
      found = await scan();
    }
    return found;
  }

  /**
   * Chrome's computed accessibility tree. Interactive nodes get `ax_<backendId>`
   * refs that bindAxRef() maps into the page's ref registry.
   */
  async getAccessibilityTreeText(
    tabId: number,
    options: { interactiveOnly?: boolean; maxChars?: number; maxDepth?: number } = {}
  ): Promise<{ text: string; refs: number }> {
    await this.sendCommand(tabId, "Accessibility.enable").catch(() => {});
    const res = await this.sendCommand<{
      nodes?: Array<{
        nodeId: string;
        ignored?: boolean;
        role?: { value?: string };
        name?: { value?: string };
        value?: { value?: unknown };
        properties?: Array<{ name: string; value?: { value?: unknown } }>;
        childIds?: string[];
        parentId?: string;
        backendDOMNodeId?: number;
      }>;
    }>(tabId, "Accessibility.getFullAXTree", {});
    const nodes = res.nodes ?? [];
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const INTERACTIVE = new Set([
      "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch",
      "slider", "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "tab",
      "option", "listbox", "treeitem", "textfield", "PopUpButton"
    ]);
    const SKIP = new Set(["none", "generic", "InlineTextBox", "LineBreak", "presentation"]);
    const lines: string[] = [];
    let refs = 0;
    const maxChars = options.maxChars ?? 50_000;
    const maxDepth = options.maxDepth ?? 40;
    let size = 0;
    const visit = (id: string, depth: number) => {
      if (size > maxChars || depth > maxDepth) return;
      const n = byId.get(id);
      if (!n) return;
      const role = String(n.role?.value ?? "");
      const name = String(n.name?.value ?? "").replace(/\s+/g, " ").trim();
      const interactive = INTERACTIVE.has(role);
      const show =
        !n.ignored &&
        !SKIP.has(role) &&
        !(role === "StaticText" && options.interactiveOnly) &&
        (!options.interactiveOnly || interactive) &&
        (role !== "StaticText" || name.length > 0);
      let nextDepth = depth;
      if (show) {
        let line = `${" ".repeat(depth)}${role}`;
        if (name) line += ` "${name.slice(0, 120).replace(/"/g, '\\"')}"`;
        if (interactive && typeof n.backendDOMNodeId === "number") {
          line += ` [ax_${n.backendDOMNodeId}]`;
          refs++;
        }
        const val = n.value?.value;
        if (val !== undefined && val !== "" && interactive) line += ` value="${String(val).slice(0, 80)}"`;
        for (const p of n.properties ?? []) {
          const v = p.value?.value;
          if (["checked", "expanded", "selected", "disabled", "required", "pressed"].includes(p.name) && v && v !== "false") {
            line += ` ${p.name}${v === true || v === "true" ? "" : `=${String(v)}`}`;
          }
        }
        lines.push(line);
        size += line.length + 1;
        nextDepth = depth + 1;
      }
      for (const c of n.childIds ?? []) visit(c, nextDepth);
    };
    const root = nodes.find((n) => !n.parentId);
    if (root) visit(root.nodeId, 0);
    let text = lines.join("\n");
    if (size > maxChars) text += `\n[truncated at ~${maxChars} characters]`;
    return { text, refs };
  }

  /**
   * Make an `ax_<backendNodeId>` ref usable by ref-based tools: tag the DOM node
   * through CDP, then the page-side helper registers it in __browsmeElementMap.
   */
  async tagAxRef(tabId: number, ref: string): Promise<boolean> {
    const m = /^ax_(\d+)$/.exec(ref);
    if (!m) return false;
    const backendNodeId = Number(m[1]);
    await this.sendCommand(tabId, "DOM.getDocument", { depth: 0 });
    const pushed = await this.sendCommand<{ nodeIds?: number[] }>(
      tabId,
      "DOM.pushNodesByBackendIdsToFrontend",
      { backendNodeIds: [backendNodeId] }
    );
    const nodeId = pushed.nodeIds?.[0];
    if (!nodeId) return false;
    await this.sendCommand(tabId, "DOM.setAttributeValue", {
      nodeId,
      name: "data-browsme-axref",
      value: ref
    });
    return true;
  }

  async printToPdf(
    tabId: number,
    options: { landscape?: boolean; printBackground?: boolean; scale?: number } = {}
  ): Promise<string> {
    const res = await this.sendCommand<{ data: string }>(tabId, "Page.printToPDF", {
      landscape: options.landscape ?? false,
      printBackground: options.printBackground ?? true,
      scale: options.scale ?? 1
    });
    return res.data;
  }

  async setFileInputFiles(
    tabId: number,
    uploadMarkerId: string,
    files: string[]
  ): Promise<void> {
    await this.sendCommand(tabId, "DOM.enable");
    const doc = await this.sendCommand<{ root?: { nodeId?: number } }>(
      tabId,
      "DOM.getDocument",
      { depth: 1 }
    );

    if (doc.root?.nodeId) {
      const queried = await this.sendCommand<{ nodeId?: number }>(tabId, "DOM.querySelector", {
        nodeId: doc.root.nodeId,
        selector: `[data-browsme-upload-id="${uploadMarkerId}"]`
      });
      if (queried.nodeId && queried.nodeId > 0) {
        await this.sendCommand(tabId, "DOM.setFileInputFiles", {
          nodeId: queried.nodeId,
          files
        });
        return;
      }
    }

    const deepDoc = await this.sendCommand<{ root?: CdpDomNode }>(tabId, "DOM.getDocument", {
      depth: -1,
      pierce: true
    });
    const matched = findCdpNodeByAttr(
      deepDoc.root,
      "data-browsme-upload-id",
      uploadMarkerId
    );
    if (matched?.backendNodeId) {
      await this.sendCommand(tabId, "DOM.setFileInputFiles", {
        backendNodeId: matched.backendNodeId,
        files
      });
      return;
    }
    if (matched?.nodeId && matched.nodeId > 0) {
      await this.sendCommand(tabId, "DOM.setFileInputFiles", {
        nodeId: matched.nodeId,
        files
      });
      return;
    }

    // Cross-process iframes live in child sessions with their own DOM.
    for (const sid of this.getChildSessionIds(tabId)) {
      const childDoc = await this.sessionCommand<{ root?: CdpDomNode }>(tabId, sid, "DOM.getDocument", {
        depth: -1,
        pierce: true
      }).catch(() => undefined);
      const hit = findCdpNodeByAttr(childDoc?.root, "data-browsme-upload-id", uploadMarkerId);
      if (hit?.backendNodeId || (hit?.nodeId && hit.nodeId > 0)) {
        await this.sessionCommand(tabId, sid, "DOM.setFileInputFiles", {
          ...(hit.backendNodeId ? { backendNodeId: hit.backendNodeId } : { nodeId: hit.nodeId }),
          files
        });
        return;
      }
    }

    throw new Error(`Marked file input '${uploadMarkerId}' not found in DOM.`);
  }

  async dispatchFileDrop(
    tabId: number,
    x: number,
    y: number,
    files: string[]
  ): Promise<void> {
    this.lastCursorByTab.set(tabId, [x, y]);
    const dragData = { items: [], files, dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"] as const) {
      await this.sendCommand(tabId, "Input.dispatchDragEvent", {
        type,
        x,
        y,
        data: dragData
      });
    }
  }
}

interface CdpDomNode {
  nodeId?: number;
  backendNodeId?: number;
  attributes?: string[];
  children?: CdpDomNode[];
  shadowRoots?: CdpDomNode[];
  contentDocument?: CdpDomNode;
}

function findCdpNodeByAttr(
  node: CdpDomNode | undefined,
  attrName: string,
  attrValue: string
): CdpDomNode | undefined {
  if (!node) return undefined;
  const attrs = node.attributes;
  if (Array.isArray(attrs)) {
    for (let i = 0; i + 1 < attrs.length; i += 2) {
      if (attrs[i] === attrName && attrs[i + 1] === attrValue) {
        return node;
      }
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findCdpNodeByAttr(child, attrName, attrValue);
      if (hit) return hit;
    }
  }
  if (Array.isArray(node.shadowRoots)) {
    for (const sr of node.shadowRoots) {
      const hit = findCdpNodeByAttr(sr, attrName, attrValue);
      if (hit) return hit;
    }
  }
  if (node.contentDocument) {
    const hit = findCdpNodeByAttr(node.contentDocument, attrName, attrValue);
    if (hit) return hit;
  }
  return undefined;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}
