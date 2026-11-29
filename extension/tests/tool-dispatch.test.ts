import { beforeEach, describe, expect, it, vi } from "vitest";
import { splitToBridgeChunks, type BridgeOutgoingMessage } from "@browsme/shared";
import { BridgeManager } from "../src/background/bridge.js";
import { CdpManager } from "../src/background/cdp.js";
import { GifRecorder } from "../src/background/gifRecorder.js";
import { ImageStore } from "../src/background/imageStore.js";
import { IndicatorManager } from "../src/background/indicators.js";
import { OffscreenManager } from "../src/background/offscreen.js";
import { PermissionManager } from "../src/background/permissions.js";
import { ShortcutManager } from "../src/background/shortcuts.js";
import { TabManager } from "../src/background/tabs.js";
import { ToolRegistry } from "../src/background/tools/index.js";
import { WorkflowRecorderManager } from "../src/background/workflowRecorder.js";

function installChromeMock() {
  const storageMem: Record<string, unknown> = {};
  const debuggerCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const debuggerListeners: Array<(source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void> = [];
  let lastUploadMarker = "browsme_test_marker";
  let shadowFallbackDom = false;
  let simulateSelectHit = false;

  // Tab 101 starts inside the default agent session's group ("Browsme Agent"),
  // i.e. as if the user had dragged it in — so tool-mechanics tests can drive it
  // from the "native" source. Confinement tests use named sessions instead.
  const groups = new Map<number, { id: number; title?: string; color?: string; windowId: number }>([
    [900, { id: 900, title: "Browsme Agent", color: "blue", windowId: 1 }]
  ]);
  let nextGroupId = 55;
  const mockTabs = [
    {
      id: 101,
      windowId: 1,
      groupId: 900,
      index: 0,
      title: "Example App",
      url: "https://example.com/app",
      active: true,
      pinned: false,
      audible: false,
      status: "complete"
    }
  ];

  let nextTabId = 102;
  const chromeMock = {
    runtime: {
      id: "browsme-test-id",
      lastError: undefined as { message: string } | undefined,
      getManifest: () => ({ version: "1.0.0" }),
      getURL: (p: string) => `chrome-extension://browsme-test-id/${p}`,
      getPlatformInfo: (cb: (info: { os: string }) => void) => cb({ os: "mac" }),
      sendMessage: vi.fn(async () => ({ ok: true }))
    },
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[]) => {
          if (typeof keys === "string") return { [keys]: storageMem[keys] };
          const out: Record<string, unknown> = {};
          for (const k of keys) out[k] = storageMem[k];
          return out;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(storageMem, items);
        }),
        remove: vi.fn(async (key: string) => {
          delete storageMem[key];
        })
      }
    },
    tabs: {
      query: vi.fn(async (q: { active?: boolean; groupId?: number } = {}) =>
        mockTabs.filter(
          (t) => (q.active === undefined || t.active === q.active) && (q.groupId === undefined || t.groupId === q.groupId)
        )
      ),
      get: vi.fn(async (tabId: number) => {
        const t = mockTabs.find((x) => x.id === tabId);
        if (!t) throw new Error(`No tab with id: ${tabId}.`);
        return t;
      }),
      create: vi.fn(async (props: { url?: string; active?: boolean }) => {
        const id = nextTabId++;
        const created = {
          id,
          windowId: 1,
          groupId: -1,
          index: mockTabs.length,
          title: "New Tab",
          url: props.url || "about:blank",
          active: props.active ?? true,
          pinned: false,
          audible: false,
          status: "complete"
        };
        mockTabs.push(created);
        return created;
      }),
      update: vi.fn(async (tabId: number, props: { url?: string; active?: boolean }) => {
        const t = mockTabs.find((x) => x.id === tabId) ?? mockTabs[0]!;
        if (props.url) t.url = props.url;
        if (props.active !== undefined) t.active = props.active;
        return t;
      }),
      remove: vi.fn(async (ids: number | number[]) => {
        const set = new Set(Array.isArray(ids) ? ids : [ids]);
        for (let i = mockTabs.length - 1; i >= 0; i--) {
          if (set.has(mockTabs[i]!.id)) mockTabs.splice(i, 1);
        }
      }),
      goBack: vi.fn(async () => {}),
      goForward: vi.fn(async () => {}),
      reload: vi.fn(async () => {}),
      group: vi.fn(async (opts: { tabIds: number[] | number; groupId?: number }) => {
        const id = opts.groupId ?? nextGroupId++;
        if (!groups.has(id)) groups.set(id, { id, windowId: 1 });
        for (const tid of Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds]) {
          const t = mockTabs.find((x) => x.id === tid);
          if (t) t.groupId = id;
        }
        return id;
      }),
      ungroup: vi.fn(async (ids: number[] | number) => {
        for (const tid of Array.isArray(ids) ? ids : [ids]) {
          const t = mockTabs.find((x) => x.id === tid);
          if (t) t.groupId = -1;
        }
      }),
      sendMessage: vi.fn(async () => ({ success: true }))
    },
    windows: {
      getLastFocused: vi.fn(async () => ({ id: 1, focused: true, type: "normal" })),
      create: vi.fn(async () => {
        throw new Error("tests should reuse window 1");
      }),
      getAll: vi.fn(async () => [
        { id: 1, focused: true, state: "normal", width: 1280, height: 800, tabs: mockTabs }
      ]),
      update: vi.fn(async (_id: number, props: { width?: number; height?: number; state?: string }) => ({
        id: 1,
        focused: true,
        state: props.state || "normal",
        width: props.width || 1280,
        height: props.height || 800,
        tabs: mockTabs
      }))
    },
    tabGroups: {
      query: vi.fn(async (q: { title?: string } = {}) =>
        Array.from(groups.values()).filter((g) => q.title === undefined || g.title === q.title)
      ),
      get: vi.fn(async (id: number) => {
        const g = groups.get(id);
        if (!g) throw new Error(`No group with id: ${id}.`);
        return g;
      }),
      update: vi.fn(async (id: number, props: { title?: string; color?: string }) => {
        const g = groups.get(id);
        if (g) Object.assign(g, props);
        return g ?? {};
      })
    },
    webNavigation: {
      getAllFrames: vi.fn(async () => [
        { frameId: 0, parentFrameId: -1, url: "https://example.com/app" },
        { frameId: 2, parentFrameId: 0, url: "https://example.com/embed" }
      ])
    },
    scripting: {
      executeScript: vi.fn(async (opts: { func: (...a: unknown[]) => unknown; args?: unknown[] }) => {
        const fnSrc = opts.func.toString();
        if (fnSrc.includes("findData")) {
          return [
            {
              result: {
                pageContent: "",
                viewport: { width: 1280, height: 800 },
                findNodes: [
                  {
                    ref: "ref_1",
                    depth: 1,
                    role: "button",
                    name: "Checkout",
                    meta: {
                      visible: true,
                      inViewport: true,
                      disabled: false,
                      texts: { text: "Checkout" }
                    }
                  }
                ]
              }
            }
          ];
        }
        if (fnSrc.includes("fileInputRefs")) {
          return [
            {
              result: {
                pageContent: 'button "Checkout" [ref_1]',
                viewport: { width: 1280, height: 800 },
                fileInputRefs: []
              }
            }
          ];
        }
        if (fnSrc.includes("typeof window.__browsmeGenerateAccessibilityTree")) {
          return [{ result: true }];
        }
        if (fnSrc.includes("window.__browsmeResolveElement")) {
          return [{ result: { found: true, x: 150, y: 220, width: 80, height: 32 } }];
        }
        if (fnSrc.includes("HTMLInputElement.prototype")) {
          return [{ result: { ok: true, message: "Set input 'ref_1' value." } }];
        }
        if (fnSrc.includes("window.sessionStorage")) {
          return [{ result: { ok: true, items: { theme: "dark" } } }];
        }
        if (fnSrc.includes("markFileInputForCdp") || (fnSrc.includes("data-browsme-upload-id") && fnSrc.includes("setAttribute"))) {
          lastUploadMarker = String(opts.args?.[2] ?? "browsme_test_marker");
          return [{ result: { ok: true, label: "#file-input" } }];
        }
        if (fnSrc.includes("removeAttribute") && fnSrc.includes("data-browsme-upload-id")) {
          return [{ result: { count: 1, names: ["archive.zip"], totalBytes: 1024 } }];
        }
        if (fnSrc.includes("DataTransfer") && fnSrc.includes("dt.items.add")) {
          return [{ result: { ok: true, count: 1, totalBytes: 12, tagName: "div" } }];
        }
        if (fnSrc.includes("queryWithShadows") && fnSrc.includes("isElemVisible")) {
          return [{ result: { ok: true, reason: "DOM conditions met" } }];
        }
        if (fnSrc.includes("rawRows") && fnSrc.includes("tableCount")) {
          return [
            {
              result: {
                ok: true,
                tableCount: 1,
                headers: ["Tool", "Status"],
                rows: [{ Tool: "wait_for", Status: "Ready" }],
                rawRows: [["wait_for", "Ready"]],
                rowCount: 1,
                truncated: false
              }
            }
          ];
        }
        return [{ result: { title: "Example", url: "https://example.com/app", text: "Hello Browsme", length: 13 } }];
      })
    },
    debugger: {
      attach: vi.fn(async () => {}),
      detach: vi.fn(async () => {}),
      onEvent: {
        addListener: (fn: (source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void) => {
          debuggerListeners.push(fn);
        }
      },
      onDetach: { addListener: vi.fn() },
      sendCommand: vi.fn(
        (
          _target: { tabId: number },
          method: string,
          params: Record<string, unknown> | undefined,
          cb: (res: unknown) => void
        ) => {
          debuggerCalls.push({ method, params });
          if (method === "Page.getLayoutMetrics") {
            cb({
              cssLayoutViewport: { clientWidth: 1280, clientHeight: 800 },
              cssContentSize: { width: 1280, height: 2400 }
            });
          } else if (method === "Page.captureScreenshot") {
            cb({ data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" });
          } else if (method === "Network.getResponseBody") {
            cb({ body: '{"ok":true,"items":[1,2]}', base64Encoded: false });
          } else if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (simulateSelectHit && expr.includes("closest('select')")) {
              cb({ result: { type: "string", value: "select" } });
            } else {
              cb({ result: { type: "number", value: 42 } });
            }
          } else if (method === "Page.printToPDF") {
            cb({ data: "JVBERi0xLjQ=" });
          } else if (method === "DOM.getDocument") {
            if (params?.pierce) {
              cb({
                root: {
                  nodeId: 1,
                  children: [
                    {
                      nodeId: 2,
                      shadowRoots: [
                        {
                          nodeId: 3,
                          children: [
                            {
                              nodeId: 4,
                              backendNodeId: 909,
                              attributes: ["type", "file", "data-browsme-upload-id", lastUploadMarker]
                            }
                          ]
                        }
                      ]
                    }
                  ]
                }
              });
            } else {
              cb({ root: { nodeId: 1 } });
            }
          } else if (method === "DOM.querySelector") {
            cb({ nodeId: shadowFallbackDom ? 0 : 77 });
          } else {
            cb({});
          }
        }
      )
    },
    cookies: {
      getAll: vi.fn(async () => [{ name: "sid", value: "abc", domain: "example.com" }]),
      set: vi.fn(async (d: unknown) => d),
      remove: vi.fn(async (d: unknown) => d)
    },
    downloads: {
      search: vi.fn(async () => [{ id: 7, filename: "report.pdf", url: "https://example.com/report.pdf", state: "complete", bytesReceived: 100, totalBytes: 100 }]),
      download: vi.fn(async () => 8),
      cancel: vi.fn(async () => {}),
      open: vi.fn(async () => {}),
      show: vi.fn()
    },
    history: {
      search: vi.fn(async () => [{ id: "1", url: "https://example.com", title: "Example", visitCount: 3 }])
    },
    bookmarks: {
      search: vi.fn(async () => [{ id: "10", title: "Docs", url: "https://example.com/docs" }]),
      getRecent: vi.fn(async () => []),
      getChildren: vi.fn(async () => []),
      getTree: vi.fn(async () => []),
      create: vi.fn(async (b: { title: string; url?: string }) => ({ id: "11", ...b })),
      removeTree: vi.fn(async () => {})
    },
    alarms: {
      getAll: vi.fn(async () => []),
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => {})
    }
  };

  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;

  return {
    chromeMock,
    mockTabs,
    groups,
    debuggerCalls,
    setShadowFallbackDom(enabled: boolean) {
      shadowFallbackDom = enabled;
    },
    setSimulateSelectHit(enabled: boolean) {
      simulateSelectHit = enabled;
    },
    emitCdpEvent(tabId: number, method: string, params: Record<string, unknown>) {
      for (const l of debuggerListeners) l({ tabId }, method, params);
    },
    emitSessionEvent(tabId: number, sessionId: string, method: string, params: Record<string, unknown>) {
      for (const l of debuggerListeners) l({ tabId, sessionId } as { tabId?: number }, method, params);
    }
  };
}

describe("ToolRegistry and Bridge end-to-end dispatch", () => {
  let env: ReturnType<typeof installChromeMock>;
  let registry: ToolRegistry;
  let bridge: BridgeManager;
  let permissions: PermissionManager;
  let indicators: IndicatorManager;

  beforeEach(() => {
    env = installChromeMock();
    const cdp = new CdpManager();
    cdp.initializeListeners();
    const offscreen = new OffscreenManager();
    permissions = new PermissionManager();
    indicators = new IndicatorManager();
    registry = new ToolRegistry({
      cdp,
      tabs: new TabManager(),
      permissions,
      images: new ImageStore(),
      indicators,
      gifRecorder: new GifRecorder(offscreen),
      offscreen,
      shortcuts: new ShortcutManager(),
      workflowRecorder: new WorkflowRecorderManager()
    });
    bridge = new BridgeManager((tool, args, src, meta) => registry.execute(tool, args, src, meta));
  });

  it("executes computer screenshot, stores imageId, and clicks by ref", async () => {
    const shot = await registry.execute("computer", { action: "screenshot", tabId: 101 });
    expect(shot.success).toBe(true);
    expect(shot.imageId).toBe("img_1");
    expect(shot.images?.[0]?.mimeType).toBe("image/png");

    const click = await registry.execute("computer", {
      action: "left_click",
      ref: "ref_1",
      tabId: 101
    });
    expect(click.success).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Input.dispatchMouseEvent")).toBe(true);
  });

  it("executes read_page, find, form_input, and javascript_tool", async () => {
    const tree = await registry.execute("read_page", { tabId: 101 });
    expect(tree.success).toBe(true);
    expect(tree.output).toContain("[ref_1]");

    const found = await registry.execute("find", { query: "checkout button", tabId: 101 });
    expect(found.success).toBe(true);
    expect(found.output).toContain("ref_1");

    const form = await registry.execute("form_input", {
      ref: "ref_1",
      value: "hello",
      tabId: 101
    });
    expect(form.success).toBe(true);

    const js = await registry.execute("javascript_tool", {
      action: "javascript_exec",
      text: "21 * 2",
      tabId: 101
    });
    expect(js.success).toBe(true);
    expect(js.output).toBe("42");
  });

  it("executes tabs, navigation, console/network diagnostics, and browser data tools", async () => {
    const nav = await registry.execute("navigate", { url: "example.org/test", tabId: 101 });
    expect(nav.success).toBe(true);
    expect((nav.data as { url: string }).url).toBe("https://example.org/test");

    const created = await registry.execute("tabs_create", { url: "https://browsme.dev" });
    expect(created.success).toBe(true);
    // autoGroupNewTabs defaults to true -> chrome.tabs.group called
    expect((globalThis as unknown as { chrome: { tabs: { group: unknown } } }).chrome.tabs.group).toHaveBeenCalled();

    const ctx = await registry.execute("tabs_context", {});
    expect(ctx.success).toBe(true);
    expect((ctx.data as { tabCount: number }).tabCount).toBe(2);

    // Emit CDP console and network events and read them back with token redaction
    await registry.execute("read_console_messages", { tabId: 101 }); // ensures attach
    env.emitCdpEvent(101, "Runtime.consoleAPICalled", {
      type: "error",
      args: [{ value: "Failed fetch" }],
      timestamp: Date.now()
    });
    env.emitCdpEvent(101, "Network.requestWillBeSent", {
      requestId: "r1",
      request: { url: "https://api.example.com/data?token=topsecret", method: "GET" },
      documentURL: "https://example.com/app",
      type: "Fetch"
    });
    env.emitCdpEvent(101, "Network.responseReceived", {
      requestId: "r1",
      response: { status: 200, statusText: "OK", mimeType: "application/json" }
    });

    const con = await registry.execute("read_console_messages", { tabId: 101, onlyErrors: true });
    expect(con.output).toContain("Failed fetch");

    const net = await registry.execute("read_network_requests", { tabId: 101 });
    expect(net.output).toContain("200");
    expect(net.output).toContain("token=REDACTED");
    expect(net.output).not.toContain("topsecret");

    expect((await registry.execute("cookies_manage", { action: "get" })).success).toBe(true);
    expect((await registry.execute("storage_manage", { storage: "local", action: "get_all", tabId: 101 })).success).toBe(true);
    expect((await registry.execute("downloads_manage", { action: "list" })).success).toBe(true);
    expect((await registry.execute("history_search", { text: "example" })).success).toBe(true);
    expect((await registry.execute("bookmarks_manage", { action: "create", title: "Home", url: "https://example.com" })).success).toBe(true);
  });

  it("saves and executes multi-step shortcuts and handles bridge tool_request round-trip", async () => {
    const saveRes = await registry.execute("shortcuts_save", {
      name: "Read Workflow",
      steps: [
        { tool: "navigate", args: { url: "https://example.com" } },
        { tool: "get_page_text", args: {} }
      ]
    });
    expect(saveRes.success).toBe(true);

    const runRes = await registry.execute("shortcuts_execute", {
      name: "Read Workflow",
      tabId: 101
    });
    expect(runRes.success).toBe(true);
    expect(runRes.output).toContain("2/2");

    const replies: BridgeOutgoingMessage[] = [];
    await bridge.handleIncomingMessage(
      JSON.stringify({
        type: "tool_request",
        id: "bridge-42",
        tool: "list_frames",
        args: { tabId: 101 }
      }),
      "websocket",
      (msg) => replies.push(msg)
    );

    expect(replies).toHaveLength(1);
    const reply = replies[0]!;
    expect(reply.type).toBe("tool_response");
    if (reply.type === "tool_response") {
      expect(reply.id).toBe("bridge-42");
      expect(reply.result.success).toBe(true);
      expect(reply.result.output).toContain("frameId=2");
    }
  });

  it("supports new computer actions, screenshot coordinate scaling, browser_batch, beforeunload policy, and workflow_recorder", async () => {
    const scaledShot = await registry.execute("computer", {
      action: "screenshot",
      scale: 0.5,
      tabId: 101
    });
    expect(scaledShot.success).toBe(true);

    // Click using screenshot coordinate space (100, 100) at 0.5 scale -> viewport (200, 200)
    const middle = await registry.execute("computer", {
      action: "middle_click",
      coordinate: [100, 100],
      coordinate_space: "screenshot",
      tabId: 101
    });
    expect(middle.success).toBe(true);
    expect((middle.data as { x: number; y: number }).x).toBe(200);
    expect((middle.data as { x: number; y: number }).y).toBe(200);

    const pos = await registry.execute("computer", { action: "cursor_position", tabId: 101 });
    expect((pos.data as { coordinate: [number, number] }).coordinate).toEqual([200, 200]);

    const down = await registry.execute("computer", {
      action: "left_mouse_down",
      coordinate: [210, 220],
      tabId: 101
    });
    expect(down.success).toBe(true);
    const up = await registry.execute("computer", {
      action: "left_mouse_up",
      coordinate: [210, 220],
      tabId: 101
    });
    expect(up.success).toBe(true);

    const hold = await registry.execute("computer", {
      action: "hold_key",
      text: "Shift",
      duration: 0.05,
      tabId: 101
    });
    expect(hold.success).toBe(true);

    // Test browser_batch
    const batch = await registry.execute("browser_batch", {
      tabId: 101,
      actions: [
        { tool: "computer", args: { action: "mouse_move", coordinate: [50, 60] } },
        { tool: "get_page_text", args: {} }
      ]
    });
    expect(batch.success).toBe(true);
    expect(batch.output).toContain("2/2");

    // Test beforeunload automatic handling
    await registry.execute("handle_dialog", {
      action: "set_beforeunload_policy",
      policy: "accept",
      tabId: 101
    });
    env.emitCdpEvent(101, "Page.javascriptDialogOpening", {
      type: "beforeunload",
      message: "Leave page?",
      url: "https://example.com/app"
    });
    expect(
      env.debuggerCalls.some(
        (c) => c.method === "Page.handleJavaScriptDialog" && c.params?.accept === true
      )
    ).toBe(true);

    // Test workflow_recorder tool start -> event -> stop -> save_as_shortcut
    expect((await registry.execute("workflow_recorder", { action: "start" })).success).toBe(true);
    const wfStatus = await registry.execute("workflow_recorder", { action: "status" });
    expect(wfStatus.output).toContain("Recording active");
    expect((await registry.execute("workflow_recorder", { action: "stop" })).success).toBe(true);

    // Stop all detaches debugger and clears idle timers
    registry.stopAll();
    expect((globalThis as unknown as { chrome: { debugger: { detach: unknown } } }).chrome.debugger.detach).toHaveBeenCalled();
  });

  it("closes agent-created non-audible tabs via closeAgentTabs while preserving user and audible tabs", async () => {
    const t1 = await registry.execute("tabs_create", { url: "https://example.com/a" }, "native");
    const t2 = await registry.execute("tabs_create", { url: "https://example.com/music" }, "native");
    expect(t1.success).toBe(true);
    expect(t2.success).toBe(true);

    const id1 = (t1.data as { id: number }).id;
    const id2 = (t2.data as { id: number }).id;
    env.mockTabs.find((t) => t.id === id2)!.audible = true;

    const closeRes = await registry.execute("tabs_close", { closeAgentTabs: true }, "native");
    expect(closeRes.success).toBe(true);
    expect((closeRes.data as { closedTabIds: number[] }).closedTabIds).toEqual([id1]);
    expect(env.mockTabs.map((t) => t.id)).toEqual([101, id2]);
  });

  it("auto-closes idle agent tabs and still hides indicators when a non-visual tool runs last", async () => {
    vi.useFakeTimers();
    try {
      await permissions.load();
      await permissions.updateSettings({
        indicators: {
          ...permissions.getSettings().indicators,
          autoHideAfterIdleMs: 1000,
          autoCloseAgentTabsSec: 5
        }
      });

      const created = await registry.execute(
        "tabs_create",
        { url: "https://example.com/idle" },
        "native"
      );
      expect(created.success).toBe(true);
      const tabId = (created.data as { id: number }).id;

      await registry.execute(
        "navigate",
        { url: "https://example.com/idle", tabId, waitUntilLoad: false },
        "native"
      );
      expect(indicators.hasActiveIndicators()).toBe(true);

      // Non-visual tool finishes last — must not strand indicators or skip idle close
      await registry.execute("tabs_context", {}, "native");

      await vi.advanceTimersByTimeAsync(1100);
      expect(indicators.hasActiveIndicators()).toBe(false);
      expect(env.mockTabs.some((t) => t.id === tabId)).toBe(true);

      await vi.advanceTimersByTimeAsync(4100);
      expect(env.mockTabs.map((t) => t.id)).toEqual([101]);
    } finally {
      registry.stopAll();
      vi.useRealTimers();
    }
  });

  it("auto-reconnects native host on transient disconnect but not on not-found or manual disconnect", async () => {
    vi.useFakeTimers();
    try {
      const msgListeners: Array<(msg: unknown) => void> = [];
      const discListeners: Array<() => void> = [];
      const connectNative = vi.fn(() => {
        msgListeners.length = 0;
        discListeners.length = 0;
        return {
          postMessage: vi.fn((msg: { type?: string }) => {
            if (msg.type === "ping") {
              setTimeout(() => {
                for (const fn of [...msgListeners]) {
                  fn({ type: "pong", httpUrl: "http://127.0.0.1:9229" });
                }
              }, 0);
            }
          }),
          disconnect: vi.fn(),
          onMessage: {
            addListener: (fn: (msg: unknown) => void) => msgListeners.push(fn),
            removeListener: (fn: (msg: unknown) => void) => {
              const i = msgListeners.indexOf(fn);
              if (i >= 0) msgListeners.splice(i, 1);
            }
          },
          onDisconnect: {
            addListener: (fn: () => void) => discListeners.push(fn),
            removeListener: (fn: () => void) => {
              const i = discListeners.indexOf(fn);
              if (i >= 0) discListeners.splice(i, 1);
            }
          }
        };
      });

      const chromeGlobal = (globalThis as unknown as {
        chrome: { runtime: Record<string, unknown> };
      }).chrome;
      chromeGlobal.runtime.connectNative = connectNative;

      const bm = new BridgeManager((t, a, s) => registry.execute(t, a, s));
      const p1 = bm.pingNativeHost("com.browsme.host");
      await vi.advanceTimersByTimeAsync(10);
      expect((await p1).ok).toBe(true);
      expect(connectNative).toHaveBeenCalledTimes(1);

      // Transient disconnect -> schedules 1s reconnect automatically
      chromeGlobal.runtime.lastError = { message: "Native host exited" };
      for (const fn of [...discListeners]) fn();
      chromeGlobal.runtime.lastError = undefined;
      expect(bm.isNativeConnected()).toBe(false);

      await vi.advanceTimersByTimeAsync(1100);
      expect(connectNative).toHaveBeenCalledTimes(2);
      expect(bm.isNativeConnected()).toBe(true);

      // Manual disconnect -> must NOT auto-reconnect
      bm.disconnectNativeHost(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(connectNative).toHaveBeenCalledTimes(2);

      // "Specified native messaging host not found" -> must NOT auto-reconnect
      const p2 = bm.pingNativeHost("com.browsme.host");
      await vi.advanceTimersByTimeAsync(10);
      await p2;
      chromeGlobal.runtime.lastError = { message: "Specified native messaging host not found." };
      for (const fn of [...discListeners]) fn();
      chromeGlobal.runtime.lastError = undefined;
      expect(bm.getStatus().native.state).toBe("unavailable");
      await vi.advanceTimersByTimeAsync(5000);
      expect(connectNative).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uploads local paths via CDP DOM.setFileInputFiles (direct + Shadow DOM fallback) and coordinate drag-drop", async () => {
    // Direct DOM match
    const directRes = await registry.execute("file_upload", {
      tabId: 101,
      ref: "ref_file",
      paths: ["/tmp/big-video.mp4"]
    });
    expect(directRes.success).toBe(true);
    expect((directRes.data as { method: string }).method).toBe("cdp_setFileInputFiles");
    expect(
      env.debuggerCalls.some(
        (c) =>
          c.method === "DOM.setFileInputFiles" &&
          c.params?.nodeId === 77 &&
          Array.isArray(c.params?.files) &&
          c.params.files[0] === "/tmp/big-video.mp4"
      )
    ).toBe(true);

    // Shadow DOM / pierced fallback via backendNodeId
    env.setShadowFallbackDom(true);
    const shadowRes = await registry.execute("file_upload", {
      tabId: 101,
      selector: "#shadow-file",
      paths: ["/tmp/shadow-bundle.zip"]
    });
    expect(shadowRes.success).toBe(true);
    expect(
      env.debuggerCalls.some(
        (c) =>
          c.method === "DOM.setFileInputFiles" &&
          c.params?.backendNodeId === 909 &&
          (c.params?.files as string[])[0] === "/tmp/shadow-bundle.zip"
      )
    ).toBe(true);

    // Coordinate drag-and-drop with local file paths
    const dropRes = await registry.execute("file_upload", {
      tabId: 101,
      coordinate: [320, 240],
      paths: ["/tmp/drop.png"]
    });
    expect(dropRes.success).toBe(true);
    expect(
      env.debuggerCalls.some(
        (c) => c.method === "Input.dispatchDragEvent" && c.params?.type === "drop"
      )
    ).toBe(true);
  });

  it("reassembles chunked nativePort incoming tool_request messages in BridgeManager", async () => {
    const msgListeners: Array<(msg: unknown) => void> = [];
    const posted: unknown[] = [];

    const chromeGlobal = (globalThis as unknown as {
      chrome: { runtime: Record<string, unknown> };
    }).chrome;
    chromeGlobal.runtime.connectNative = vi.fn(() => ({
      postMessage: vi.fn((msg: { type?: string }) => {
        posted.push(msg);
        if (msg.type === "ping") {
          setTimeout(() => {
            for (const fn of [...msgListeners]) {
              fn({ type: "pong", httpUrl: "http://127.0.0.1:9229" });
            }
          }, 0);
        }
      }),
      disconnect: vi.fn(),
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => msgListeners.push(fn),
        removeListener: (fn: (msg: unknown) => void) => {
          const i = msgListeners.indexOf(fn);
          if (i >= 0) msgListeners.splice(i, 1);
        }
      },
      onDisconnect: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      }
    }));

    const bm = new BridgeManager((t, a, s) => registry.execute(t, a, s));
    const pingRes = await bm.pingNativeHost("com.browsme.host");
    expect(pingRes.ok).toBe(true);

    const chunks = splitToBridgeChunks(
      {
        type: "tool_request",
        id: "chunked_req_1",
        tool: "list_frames",
        args: { tabId: 101, padding: "x".repeat(4000) }
      },
      1200
    );
    expect(chunks.length).toBeGreaterThan(2);

    for (const chunk of chunks) {
      for (const fn of [...msgListeners]) fn(chunk);
    }

    await vi.waitFor(() => {
      const resp = posted.find(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          (m as { type?: string; id?: string }).type === "tool_response" &&
          (m as { id?: string }).id === "chunked_req_1"
      ) as { result?: { success?: boolean; output?: string } } | undefined;
      expect(resp?.result?.success).toBe(true);
      expect(resp?.result?.output).toContain("frameId=2");
    });
  });

  it("opens agent tabs in the background without stealing window focus and keeps glow steady across clicks/reloads", async () => {
    const chromeMock = env.chromeMock;

    // 1. tabs_create defaults active=false so user focus is not stolen
    const bgTab = await registry.execute("tabs_create", { url: "https://example.com/bg" }, "native");
    expect(bgTab.success).toBe(true);
    expect(chromeMock.tabs.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ active: false, url: "https://example.com/bg" })
    );
    const bgTabId = (bgTab.data as { id: number }).id;

    // 2. tabs_activate from agent selects agent tab WITHOUT calling tabs.update or windows.update
    chromeMock.tabs.update.mockClear();
    chromeMock.windows.update.mockClear();
    const agentAct = await registry.execute("tabs_activate", { tabId: bgTabId }, "native");
    expect(agentAct.success).toBe(true);
    expect(chromeMock.tabs.update).not.toHaveBeenCalled();
    expect(chromeMock.windows.update).not.toHaveBeenCalled();

    // 2b. Tool called without tabId after tabs_activate resolves to bgTabId, NOT user's active tab 101
    chromeMock.scripting.executeScript.mockClear();
    await registry.execute("get_page_text", {}, "native");
    expect(chromeMock.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ tabId: bgTabId }) })
    );

    // 2c. tabs_activate with bringToFront: true DOES switch the tab via tabs.update
    const frontAct = await registry.execute(
      "tabs_activate",
      { tabId: bgTabId, bringToFront: true },
      "native"
    );
    expect(frontAct.success).toBe(true);
    expect(chromeMock.tabs.update).toHaveBeenCalledWith(bgTabId, { active: true });
    expect(chromeMock.windows.update).not.toHaveBeenCalled();

    // 3. tabs_activate from sidepanel DOES switch tab and focus the Chrome window
    const panelAct = await registry.execute("tabs_activate", { tabId: bgTabId }, "sidepanel");
    expect(panelAct.success).toBe(true);
    expect(chromeMock.windows.update).toHaveBeenCalledWith(1, { focused: true });

    // 4. left_click dodges banner without hiding glow; screenshot hides/restores capture overlay
    chromeMock.tabs.sendMessage.mockClear();
    const clickRes = await registry.execute(
      "computer",
      { action: "left_click", coordinate: [200, 120], tabId: bgTabId },
      "native"
    );
    expect(clickRes.success).toBe(true);
    const clickMsgTypes = chromeMock.tabs.sendMessage.mock.calls.map(
      (c: unknown[]) => (c[1] as { type?: string }).type
    );
    expect(clickMsgTypes).toContain("DODGE_BANNER_FOR_POINTER");
    expect(clickMsgTypes).not.toContain("HIDE_FOR_TOOL_USE");

    chromeMock.tabs.sendMessage.mockClear();
    const shotRes = await registry.execute(
      "computer",
      { action: "screenshot", tabId: bgTabId },
      "native"
    );
    expect(shotRes.success).toBe(true);
    const shotMsgTypes = chromeMock.tabs.sendMessage.mock.calls.map(
      (c: unknown[]) => (c[1] as { type?: string }).type
    );
    expect(shotMsgTypes).toContain("HIDE_FOR_TOOL_USE");
    expect(shotMsgTypes).toContain("SHOW_AFTER_TOOL_USE");

    // 5. syncTabOnLoad restores SHOW_AGENT_INDICATORS after full navigation
    chromeMock.tabs.sendMessage.mockClear();
    await indicators.syncTabOnLoad(bgTabId);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(
      bgTabId,
      expect.objectContaining({ type: "SHOW_AGENT_INDICATORS" })
    );

    // 6. form_input and file_upload move phantom cursor to action targets
    chromeMock.tabs.sendMessage.mockClear();
    const filled = await registry.execute(
      "form_input",
      { ref: "ref_1", value: "test@example.com", tabId: bgTabId },
      "native"
    );
    expect(filled.success).toBe(true);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(
      bgTabId,
      expect.objectContaining({
        type: "UPDATE_PHANTOM_CURSOR",
        x: 150,
        y: 220,
        pressed: true,
        label: "Fill input"
      })
    );

    chromeMock.tabs.sendMessage.mockClear();
    const dropped = await registry.execute(
      "file_upload",
      { tabId: bgTabId, coordinate: [410, 290], paths: ["/tmp/asset.png"] },
      "native"
    );
    expect(dropped.success).toBe(true);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(
      bgTabId,
      expect.objectContaining({
        type: "UPDATE_PHANTOM_CURSOR",
        x: 410,
        y: 290,
        pressed: true,
        label: "Drop file"
      })
    );
  });

  it("evaluates Promises with replMode=false by default and falls back to replMode=true for top-level await", async () => {
    const res1 = await registry.execute(
      "javascript_tool",
      { tabId: 101, action: "javascript_exec", text: "Promise.resolve(42)" },
      "native"
    );
    expect(res1.success).toBe(true);
    const evalCalls1 = env.debuggerCalls.filter((c) => c.method === "Runtime.evaluate");
    expect(evalCalls1.at(-1)?.params?.replMode).toBe(false);
    expect(evalCalls1.at(-1)?.params?.awaitPromise).toBe(true);

    type DebuggerSendFn = (
      target: { tabId: number },
      method: string,
      params: Record<string, unknown> | undefined,
      cb: (res: unknown) => void
    ) => void;
    const dbg = (
      globalThis as unknown as {
        chrome: { debugger: { sendCommand: DebuggerSendFn } };
      }
    ).chrome.debugger;
    const origSend = dbg.sendCommand;

    const replModes: boolean[] = [];
    dbg.sendCommand = vi.fn<DebuggerSendFn>((target, method, params, cb) => {
      if (method === "Runtime.evaluate") {
        const rm = Boolean(params?.replMode);
        replModes.push(rm);
        if (!rm) {
          cb({
            exceptionDetails: {
              exception: {
                description: "SyntaxError: await is only valid in async functions"
              }
            }
          });
          return;
        }
        cb({ result: { type: "string", value: "top-await-ok" } });
        return;
      }
      origSend(target, method, params, cb);
    });

    const res2 = await registry.execute(
      "javascript_tool",
      { tabId: 101, action: "javascript_exec", text: "await Promise.resolve('top-await-ok')" },
      "native"
    );
    expect(res2.success).toBe(true);
    expect(res2.output).toBe("top-await-ok");
    expect(replModes).toEqual([false, true]);
  });

  it("supports wait_for, read_network_response, fullPage/ref screenshot, emulate_device, network_intercept, and extract_table", async () => {
    // 1. wait_for (selector + url + networkIdle)
    const wf = await registry.execute("wait_for", {
      tabId: 101,
      selector: "#ready",
      url: "example.com",
      networkIdle: true,
      idleMs: 100
    });
    expect(wf.success).toBe(true);
    // File chooser interception must NOT be armed permanently on attach (it would
    // swallow the user's own upload clicks); it is scoped to agent input actions.
    expect(
      env.debuggerCalls.some(
        (c) => c.method === "Page.setInterceptFileChooserDialog" && c.params?.enabled === true
      )
    ).toBe(false);

    // 2. fullPage screenshot & element ref clip screenshot
    const fullShot = await registry.execute("computer", {
      action: "screenshot",
      fullPage: true,
      tabId: 101
    });
    expect(fullShot.success).toBe(true);
    expect(
      env.debuggerCalls.some(
        (c) =>
          c.method === "Page.captureScreenshot" &&
          c.params?.captureBeyondViewport === true &&
          (c.params?.clip as { height?: number })?.height === 2400
      )
    ).toBe(true);

    const refShot = await registry.execute("computer", {
      action: "screenshot",
      ref: "ref_1",
      tabId: 101
    });
    expect(refShot.success).toBe(true);
    expect(
      env.debuggerCalls.some(
        (c) =>
          c.method === "Page.captureScreenshot" &&
          (c.params?.clip as { width?: number; height?: number })?.width === 80 &&
          (c.params?.clip as { height?: number })?.height === 32
      )
    ).toBe(true);

    // 3. read_network_response with header redaction
    await registry.execute("read_network_requests", { tabId: 101 });
    env.emitCdpEvent(101, "Network.requestWillBeSent", {
      requestId: "req_body_1",
      request: {
        url: "https://api.example.com/v1/users?token=abc",
        method: "GET",
        headers: { Authorization: "Bearer supersecret", Accept: "application/json" }
      },
      documentURL: "https://example.com/app",
      type: "Fetch"
    });
    env.emitCdpEvent(101, "Network.responseReceived", {
      requestId: "req_body_1",
      response: {
        status: 200,
        statusText: "OK",
        mimeType: "application/json",
        headers: { "Set-Cookie": "sid=xyz", "Content-Type": "application/json" }
      }
    });
    env.emitCdpEvent(101, "Network.loadingFinished", { requestId: "req_body_1" });

    const bodyRes = await registry.execute("read_network_response", {
      tabId: 101,
      urlPattern: "api.example.com/v1/users"
    });
    expect(bodyRes.success).toBe(true);
    expect(bodyRes.output).toContain('"ok": true');
    const bodyData = bodyRes.data as {
      requestHeaders?: Record<string, string>;
      responseHeaders?: Record<string, string>;
    };
    expect(bodyData.requestHeaders?.Authorization).toBe("REDACTED");
    expect(bodyData.requestHeaders?.Accept).toBe("application/json");
    expect(bodyData.responseHeaders?.["Set-Cookie"]).toBe("REDACTED");

    // 4. emulate_device preset + dark mode + geo + network + reset
    const emu = await registry.execute("emulate_device", {
      tabId: 101,
      preset: "iphone_15",
      colorScheme: "dark",
      geolocation: { latitude: 41.0082, longitude: 28.9784 },
      network: "fast_3g"
    });
    expect(emu.success).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Emulation.setDeviceMetricsOverride")).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Emulation.setEmulatedMedia")).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Emulation.setGeolocationOverride")).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Network.emulateNetworkConditions")).toBe(true);

    const emuReset = await registry.execute("emulate_device", { tabId: 101, action: "reset" });
    expect(emuReset.success).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Emulation.clearDeviceMetricsOverride")).toBe(true);

    // 5. network_intercept mock / block / unmatched / clear
    const mockRule = await registry.execute("network_intercept", {
      tabId: 101,
      action: "add_rule",
      urlPattern: "*api/mock*",
      mode: "mock",
      status: 201,
      body: '{"mocked":true}'
    });
    expect(mockRule.success).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Fetch.enable")).toBe(true);

    const blockRule = await registry.execute("network_intercept", {
      tabId: 101,
      action: "add_rule",
      urlPattern: "*ads.tracker*",
      mode: "block"
    });
    expect(blockRule.success).toBe(true);

    env.emitCdpEvent(101, "Fetch.requestPaused", {
      requestId: "f_1",
      request: { url: "https://example.com/api/mock?x=1", method: "GET" }
    });
    env.emitCdpEvent(101, "Fetch.requestPaused", {
      requestId: "f_2",
      request: { url: "https://ads.tracker.net/p.js", method: "GET" }
    });
    env.emitCdpEvent(101, "Fetch.requestPaused", {
      requestId: "f_3",
      request: { url: "https://example.com/app.js", method: "GET" }
    });
    await new Promise((r) => setTimeout(r, 15));

    expect(env.debuggerCalls.some((c) => c.method === "Fetch.fulfillRequest" && c.params?.responseCode === 201)).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Fetch.failRequest" && c.params?.requestId === "f_2")).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Fetch.continueRequest" && c.params?.requestId === "f_3")).toBe(true);

    const listRules = await registry.execute("network_intercept", { tabId: 101, action: "list_rules" });
    expect(listRules.success).toBe(true);
    expect((listRules.data as { rules: Array<{ hitCount: number }> }).rules[0]?.hitCount).toBe(1);

    const clearRules = await registry.execute("network_intercept", { tabId: 101, action: "clear_rules" });
    expect(clearRules.success).toBe(true);
    expect(env.debuggerCalls.some((c) => c.method === "Fetch.disable")).toBe(true);

    // 6. extract_table
    const tbl = await registry.execute("extract_table", { tabId: 101, index: 0 });
    expect(tbl.success).toBe(true);
    expect((tbl.data as { rowCount: number }).rowCount).toBe(1);
    expect(tbl.output).toContain('"Tool": "wait_for"');

    // 7. Regression: responseReceivedExtraInfo Set-Cookie redaction + navigation/cache networkIdle cleanup
    env.emitCdpEvent(101, "Network.requestWillBeSent", {
      requestId: "req_stuck_1",
      request: { url: "https://example.com/hanging", method: "GET" },
      documentURL: "https://example.com/app",
      type: "Fetch"
    });
    env.emitCdpEvent(101, "Page.frameNavigated", {
      frame: { url: "https://example.com/next" }
    });
    env.emitCdpEvent(101, "Network.requestWillBeSent", {
      requestId: "req_cached_1",
      request: { url: "https://example.com/style.css", method: "GET" },
      documentURL: "https://example.com/next",
      type: "Stylesheet"
    });
    env.emitCdpEvent(101, "Network.requestServedFromCache", { requestId: "req_cached_1" });
    env.emitCdpEvent(101, "Network.requestWillBeSent", {
      requestId: "req_extra_1",
      request: { url: "https://example.com/auth", method: "POST" },
      documentURL: "https://example.com/next",
      type: "Fetch"
    });
    env.emitCdpEvent(101, "Network.requestWillBeSentExtraInfo", {
      requestId: "req_extra_1",
      headers: { Cookie: "session=rawcookie" }
    });
    env.emitCdpEvent(101, "Network.responseReceived", {
      requestId: "req_extra_1",
      response: { status: 200, statusText: "OK", mimeType: "application/json", headers: { "Content-Type": "application/json" } }
    });
    env.emitCdpEvent(101, "Network.responseReceivedExtraInfo", {
      requestId: "req_extra_1",
      headers: { "Set-Cookie": "sid=secret123; HttpOnly" }
    });
    env.emitCdpEvent(101, "Network.loadingFinished", { requestId: "req_extra_1" });

    const idleWait = await registry.execute("wait_for", {
      tabId: 101,
      networkIdle: true,
      idleMs: 100,
      timeoutMs: 1500
    });
    expect(idleWait.success).toBe(true);

    const extraResp = await registry.execute("read_network_response", {
      tabId: 101,
      requestId: "req_extra_1"
    });
    expect(extraResp.success).toBe(true);
    const extraData = extraResp.data as {
      requestHeaders?: Record<string, string>;
      responseHeaders?: Record<string, string>;
    };
    expect(extraData.requestHeaders?.Cookie).toBe("REDACTED");
    expect(extraData.responseHeaders?.["Set-Cookie"]).toBe("REDACTED");

    // 8. Regression: emulate_device gracefully warns on Chrome trusted-client restrictions
    const origSendCommand = env.chromeMock.debugger.sendCommand;
    env.chromeMock.debugger.sendCommand = vi.fn(
      (
        target: { tabId: number },
        method: string,
        params: Record<string, unknown> | undefined,
        cb: (res: unknown) => void
      ) => {
        if (method === "Emulation.setTimezoneOverride") {
          env.chromeMock.runtime.lastError = { message: '{"code":-32000,"message":"Timezone override is only available to trusted clients"}' };
          cb(undefined);
          env.chromeMock.runtime.lastError = undefined;
          return;
        }
        if (method === "Emulation.setLocaleOverride") {
          env.chromeMock.runtime.lastError = { message: '{"code":-32000,"message":"Locale override is only available to trusted clients"}' };
          cb(undefined);
          env.chromeMock.runtime.lastError = undefined;
          return;
        }
        origSendCommand(target, method, params, cb);
      }
    );
    try {
      const restrictedEmu = await registry.execute("emulate_device", {
        tabId: 101,
        timezoneId: "Europe/Istanbul",
        locale: "tr-TR"
      });
      expect(restrictedEmu.success).toBe(true);
      const restrictedData = restrictedEmu.data as { acceptLanguage?: string; warnings?: string[] };
      expect(restrictedData.acceptLanguage).toBe("tr-TR");
      expect(restrictedData.warnings?.length).toBe(2);
    } finally {
      env.chromeMock.debugger.sendCommand = origSendCommand;
    }

    // 9. Regression: computer type shifted ASCII (_, @, uppercase, ?) & Enter / Shift+Enter
    env.debuggerCalls.length = 0;
    const typeRes = await registry.execute("computer", {
      tabId: 101,
      action: "type",
      text: "Hello_World@Test.com?!"
    });
    expect(typeRes.success).toBe(true);

    const keyDownEvents = env.debuggerCalls
      .filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.type !== "keyUp")
      .map((c) => c.params as Record<string, unknown>);

    for (const ch of ["H", "_", "W", "@", "T", "?", "!"]) {
      const ev = keyDownEvents.find((p) => p.key === ch);
      expect(ev, `Missing dispatchKeyEvent for '${ch}'`).toBeDefined();
      expect(ev?.type).toBe("keyDown");
      expect(ev?.modifiers).toBe(8);
      expect(ev?.text).toBe(ch);
      expect(ev?.nativeVirtualKeyCode).toBe(ev?.windowsVirtualKeyCode);
      expect("commands" in (ev || {})).toBe(false);
    }

    env.debuggerCalls.length = 0;
    expect((await registry.execute("computer", { tabId: 101, action: "key", text: "Enter" })).success).toBe(true);
    expect((await registry.execute("computer", { tabId: 101, action: "key", text: "Shift+Enter" })).success).toBe(true);

    const enterEvents = env.debuggerCalls
      .filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.type !== "keyUp")
      .map((c) => c.params as Record<string, unknown>);
    expect(enterEvents).toHaveLength(2);
    for (const ev of enterEvents) {
      expect(ev.type).toBe("keyDown");
      expect(ev.text).toBe("\r");
      expect(ev.windowsVirtualKeyCode).toBe(13);
      expect(ev.nativeVirtualKeyCode).toBe(13);
      expect("commands" in ev).toBe(false);
    }
    expect(enterEvents[0]?.modifiers).toBe(0);
    expect(enterEvents[1]?.modifiers).toBe(8);

    // 10. Regression: no offscreen sound on failed agent calls, file-chooser intercept on attach,
    //     right_click contextmenu suppression, and native <select> click guard
    env.chromeMock.runtime.sendMessage.mockClear();
    const failRes = await registry.execute("unknown_tool_xyz", {}, "native");
    expect(failRes.success).toBe(false);
    const soundCalls = env.chromeMock.runtime.sendMessage.mock.calls.filter(
      (c: unknown[]) => (c[0] as { type?: string })?.type === "OFFSCREEN_PLAY_SOUND"
    );
    expect(soundCalls).toHaveLength(0);

    env.debuggerCalls.length = 0;
    const rcRes = await registry.execute(
      "computer",
      { tabId: 101, action: "right_click", coordinate: [120, 140] },
      "native"
    );
    expect(rcRes.success).toBe(true);
    const evalCtxIdx = env.debuggerCalls.findIndex(
      (c) =>
        c.method === "Runtime.evaluate" &&
        String(c.params?.expression ?? "").includes("contextmenu")
    );
    const mouseDownIdx = env.debuggerCalls.findIndex(
      (c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed"
    );
    expect(evalCtxIdx).toBeGreaterThanOrEqual(0);
    expect(mouseDownIdx).toBeGreaterThan(evalCtxIdx);

    env.setSimulateSelectHit(true);
    env.debuggerCalls.length = 0;
    const selectClick = await registry.execute(
      "computer",
      { tabId: 101, action: "left_click", coordinate: [120, 140] },
      "native"
    );
    env.setSimulateSelectHit(false);
    expect(selectClick.success).toBe(false);
    expect(selectClick.errorCode).toBe("invalid_arguments");
    expect(env.debuggerCalls.some((c) => c.method === "Input.dispatchMouseEvent")).toBe(false);
  });
  it("scopes file-chooser interception to agent clicks and reports a suppressed picker", async () => {
    const origSend = env.chromeMock.debugger.sendCommand;
    env.chromeMock.debugger.sendCommand = vi.fn(
      (
        target: { tabId: number },
        method: string,
        params: Record<string, unknown> | undefined,
        cb: (res: unknown) => void
      ) => {
        origSend(target, method, params, cb);
        if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") {
          env.emitCdpEvent(101, "Page.fileChooserOpened", { mode: "selectSingle", backendNodeId: 5 });
        }
      }
    );
    try {
      env.debuggerCalls.length = 0;
      const res = await registry.execute(
        "computer",
        { tabId: 101, action: "left_click", coordinate: [30, 40] },
        "native"
      );
      expect(res.success).toBe(true);
      expect(res.output).toContain("file picker");
      expect((res.data as { fileChooserBlocked?: boolean }).fileChooserBlocked).toBe(true);
      const toggles = env.debuggerCalls
        .filter((c) => c.method === "Page.setInterceptFileChooserDialog")
        .map((c) => c.params?.enabled);
      expect(toggles).toEqual([true, false]);
      const enableIdx = env.debuggerCalls.findIndex(
        (c) => c.method === "Page.setInterceptFileChooserDialog" && c.params?.enabled === true
      );
      const pressIdx = env.debuggerCalls.findIndex(
        (c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed"
      );
      expect(enableIdx).toBeLessThan(pressIdx);
    } finally {
      env.chromeMock.debugger.sendCommand = origSend;
    }
  });

  it("does not auto-dismiss a user-initiated beforeunload prompt and exposes it to handle_dialog", async () => {
    await registry.execute("read_console_messages", { tabId: 101 }, "native"); // attach
    env.debuggerCalls.length = 0;
    env.emitCdpEvent(101, "Page.javascriptDialogOpening", {
      type: "beforeunload",
      message: "Leave site?",
      url: "https://example.com/app"
    });
    expect(env.debuggerCalls.some((c) => c.method === "Page.handleJavaScriptDialog")).toBe(false);
    const got = await registry.execute("handle_dialog", { tabId: 101, action: "get" }, "native");
    expect(got.output).toContain("beforeunload");

    // navigate arms the policy only for its own navigation and disarms it afterwards
    await registry.execute("navigate", { tabId: 101, url: "https://example.com/next" }, "native");
    env.debuggerCalls.length = 0;
    env.emitCdpEvent(101, "Page.javascriptDialogOpening", {
      type: "beforeunload",
      message: "Leave site?",
      url: "https://example.com/next"
    });
    expect(env.debuggerCalls.some((c) => c.method === "Page.handleJavaScriptDialog")).toBe(false);
  });

  it("keeps the debugger attached while device emulation is active, then allows idle detach after reset", async () => {
    vi.useFakeTimers();
    try {
      await permissions.load();
      await permissions.updateSettings({
        indicators: { ...permissions.getSettings().indicators, autoDetachDebuggerSec: 1 }
      });
      // Re-read auto-detach setting the way bootstrap does
      (registry as unknown as { deps: { cdp: CdpManager } }).deps.cdp.setAutoDetachSeconds(1);

      const emu = await registry.execute(
        "emulate_device",
        { tabId: 101, preset: "iphone_15" },
        "native"
      );
      expect(emu.success).toBe(true);
      env.chromeMock.debugger.detach.mockClear();
      await vi.advanceTimersByTimeAsync(3000);
      expect(env.chromeMock.debugger.detach).not.toHaveBeenCalled();

      await registry.execute("emulate_device", { tabId: 101, action: "reset" }, "native");
      await vi.advanceTimersByTimeAsync(3000);
      expect(env.chromeMock.debugger.detach).toHaveBeenCalled();
    } finally {
      registry.stopAll();
      vi.useRealTimers();
    }
  });

  it("stops a hanging tool immediately and reports live activity while it runs", async () => {
    const origSend = env.chromeMock.debugger.sendCommand;
    env.chromeMock.debugger.sendCommand = vi.fn(
      (
        target: { tabId: number },
        method: string,
        params: Record<string, unknown> | undefined,
        cb: (res: unknown) => void
      ) => {
        if (method === "Runtime.evaluate") return; // never answers (e.g. awaiting a stuck Promise)
        origSend(target, method, params, cb);
      }
    );
    try {
      const pending = registry.execute(
        "javascript_tool",
        { tabId: 101, action: "javascript_exec", text: "new Promise(() => {})" },
        "native"
      );
      await vi.waitFor(() => expect(registry.getActivity().running.length).toBe(1));
      const act = registry.getActivity().running[0]!;
      expect(act.tool).toBe("javascript_tool");
      expect(act.label).toBe("Running script");
      expect(act.tabId).toBe(101);

      const t0 = Date.now();
      registry.stopAll();
      const res = await pending;
      expect(Date.now() - t0).toBeLessThan(500);
      expect(res.success).toBe(false);
      expect(res.errorCode).toBe("aborted");
      expect(registry.getActivity().running).toHaveLength(0);
    } finally {
      env.chromeMock.debugger.sendCommand = origSend;
    }
  });

  it("injects indicator scripts on demand when a tab has no content script yet", async () => {
    const send = env.chromeMock.tabs.sendMessage;
    let injected = false;
    send.mockImplementation(async () => {
      if (!injected) throw new Error("Could not establish connection. Receiving end does not exist.");
      return { success: true };
    });
    env.chromeMock.scripting.executeScript.mockImplementationOnce((async (opts: { files?: string[] }) => {
      injected = Array.isArray(opts.files) && opts.files.includes("content/visual-indicator.js");
      return [{ result: undefined }];
    }) as never);
    try {
      await indicators.show(101, permissions.getSettings(), "Browsme · Clicking");
      expect(injected).toBe(true);
      const shown = send.mock.calls.filter(
        (c: unknown[]) => (c[1] as { type?: string }).type === "SHOW_AGENT_INDICATORS"
      );
      expect(shown.length).toBeGreaterThanOrEqual(2); // failed attempt + retry after injection
    } finally {
      send.mockImplementation(async () => ({ success: true }));
    }
  });

  it("confines an agent session to its own tab group: it cannot see or target the user's tabs", async () => {
    const meta = { session: "Claude Code · ab12" };
    const ctx0 = await registry.execute("tabs_context", {}, "native", meta);
    expect(ctx0.output).toContain("No tab group for this session");
    expect(ctx0.output).not.toContain("[101]");

    const implicit = await registry.execute("read_page", {}, "native", meta);
    expect(implicit.success).toBe(false);
    expect(implicit.errorCode).toBe("tab_not_found");
    expect(implicit.error).toContain("createIfEmpty");

    for (const [tool, args] of [
      ["get_page_text", { tabId: 101 }],
      ["computer", { tabId: 101, action: "left_click", coordinate: [5, 5] }],
      ["navigate", { tabId: 101, url: "https://elsewhere.example" }],
      ["tabs_activate", { tabId: 101, bringToFront: true }],
      ["tabs_close", { tabId: 101 }],
      ["tabs_group", { tabIds: [101], ungroup: true }]
    ] as const) {
      const r = await registry.execute(tool, args as Record<string, unknown>, "native", meta);
      expect(r.success, tool).toBe(false);
      expect(r.errorCode, tool).toBe("tab_not_found");
      expect(r.error, tool).toContain("drag it into the 'Claude Code · ab12' tab group");
    }
    // The user's tab is untouched
    expect(env.mockTabs.find((t) => t.id === 101)?.url).toBe("https://example.com/app");
    expect(env.mockTabs.find((t) => t.id === 101)?.groupId).toBe(900);
  });

  it("creates exactly one session group and tab even for parallel first calls, and reuses it", async () => {
    const meta = { session: "Claude Code · 77aa" };
    const before = env.mockTabs.length;
    const results = await Promise.all([
      registry.execute("tabs_context", { createIfEmpty: true }, "native", meta),
      registry.execute("navigate", { url: "https://a.example" }, "native", meta),
      registry.execute("tabs_context", { createIfEmpty: true }, "native", meta)
    ]);
    expect(results.filter((r) => !r.success).map((r) => r.error)).toEqual([]);
    expect(env.mockTabs.length).toBe(before + 1);
    const sessionTab = env.mockTabs[env.mockTabs.length - 1]!;
    const group = env.groups.get(sessionTab.groupId)!;
    expect(group.title).toMatch(/Claude Code · 77aa$/);

    // Repeated navigations stay in the same tab
    await registry.execute("navigate", { url: "https://b.example" }, "native", meta);
    await registry.execute("navigate", { url: "https://c.example" }, "native", meta);
    expect(env.mockTabs.length).toBe(before + 1);
    expect(sessionTab.url).toBe("https://c.example");

    const ctx = await registry.execute("tabs_context", {}, "native", meta);
    expect(ctx.output).toContain(`[${sessionTab.id}] (current)`);
    expect(ctx.output).not.toContain("[101]");
    expect((ctx.data as { tabCount: number }).tabCount).toBe(1);

    // tabs_create adds a second tab to the same group
    const extra = await registry.execute("tabs_create", { url: "https://d.example" }, "native", meta);
    expect((extra.data as { groupId: number }).groupId).toBe(sessionTab.groupId);
  });

  it("lets the user share a tab by dragging it into the agent's group, and revoke it by dragging it out", async () => {
    const meta = { session: "Gemini CLI" };
    await registry.execute("tabs_context", { createIfEmpty: true }, "native", meta);
    const gid = env.mockTabs[env.mockTabs.length - 1]!.groupId;
    const user = env.mockTabs.find((t) => t.id === 101)!;

    expect((await registry.execute("get_page_text", { tabId: 101 }, "native", meta)).success).toBe(false);
    user.groupId = gid; // user drags the tab into the agent's group
    expect((await registry.execute("get_page_text", { tabId: 101 }, "native", meta)).success).toBe(true);
    expect((await registry.execute("tabs_context", {}, "native", meta)).output).toContain("[101]");
    user.groupId = -1; // ... and drags it back out
    expect((await registry.execute("get_page_text", { tabId: 101 }, "native", meta)).success).toBe(false);

    // closeAgentTabs never closes a tab the user shared
    user.groupId = gid;
    const closed = await registry.execute("tabs_close", { closeAgentTabs: true }, "native", meta);
    expect((closed.data as { closedTabIds: number[] }).closedTabIds).not.toContain(101);
    expect(env.mockTabs.some((t) => t.id === 101)).toBe(true);
  });

  it("gives each agent session its own colored group and shows ⌛ / ✅ status in the title", async () => {
    const a = await registry.execute("tabs_create", { url: "https://a.example" }, "native", { session: "Claude Code · 1111" });
    const b = await registry.execute("tabs_create", { url: "https://b.example" }, "native", { session: "Codex · 2222" });
    const ga = env.groups.get((a.data as { groupId: number }).groupId)!;
    const gb = env.groups.get((b.data as { groupId: number }).groupId)!;
    expect(ga.id).not.toBe(gb.id);
    expect(ga.color).not.toBe(gb.color);
    await new Promise((r) => setTimeout(r, 0));
    expect(ga.title).toBe("✅ Claude Code · 1111");
    expect(gb.title).toBe("✅ Codex · 2222");

    // While a tool runs the title carries ⌛
    const origSend = env.chromeMock.debugger.sendCommand;
    let release: () => void = () => {};
    env.chromeMock.debugger.sendCommand = vi.fn((t, m, p, cb) => {
      if (m === "Runtime.evaluate") {
        release = () => cb({ result: { type: "number", value: 1 } });
        return;
      }
      origSend(t, m, p, cb);
    }) as never;
    try {
      const pending = registry.execute(
        "javascript_tool",
        { text: "1" },
        "native",
        { session: "Codex · 2222" }
      );
      await vi.waitFor(() => expect(gb.title).toBe("⌛ Codex · 2222"));
      release();
      await pending;
      await vi.waitFor(() => expect(gb.title).toBe("✅ Codex · 2222"));
    } finally {
      env.chromeMock.debugger.sendCommand = origSend;
    }
  });

  it("keeps the legacy active-tab behaviour when agentTabPolicy is 'active_tab'", async () => {
    await permissions.load();
    await permissions.updateSettings({ agentTabPolicy: "active_tab" });
    const res = await registry.execute("get_page_text", {}, "native", { session: "Legacy" });
    expect(res.success).toBe(true);
    expect(env.chromeMock.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ tabId: 101 }) })
    );
  });

  it("forwards the bridge session label from tool_request to the registry", async () => {
    env.chromeMock.tabGroups.update.mockClear();
    const replies: BridgeOutgoingMessage[] = [];
    await bridge.handleIncomingMessage(
      JSON.stringify({
        type: "tool_request",
        id: "s-1",
        tool: "tabs_create",
        args: { url: "https://example.com" },
        session: "  My Script  "
      }),
      "native",
      (m) => replies.push(m)
    );
    expect(replies[0]?.type).toBe("tool_response");
    expect(env.chromeMock.tabGroups.update).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({ title: expect.stringMatching(/My Script$/) })
    );
  });

  it("does not reset interval schedule alarms on every service-worker start", async () => {
    env.chromeMock.alarms.getAll.mockResolvedValue([
      { name: "browsme_schedule_sc_keep", periodInMinutes: 60, scheduledTime: Date.now() + 1_000 }
    ] as never);
    env.chromeMock.alarms.create.mockClear();
    const shortcuts = (registry as unknown as { deps: { shortcuts: ShortcutManager } }).deps.shortcuts;
    await env.chromeMock.storage.local.set({
      browsme_shortcuts: [
        {
          id: "sc_keep",
          name: "Hourly",
          steps: [{ id: "s1", tool: "tabs_context", args: {} }],
          schedule: { enabled: true, frequency: "interval", intervalMinutes: 60 },
          createdAt: 1,
          updatedAt: 1
        }
      ]
    });
    await shortcuts.load();
    expect(env.chromeMock.alarms.create).not.toHaveBeenCalled();
    expect(env.chromeMock.alarms.clear).not.toHaveBeenCalled();
  });
  it("offsets iframe element coordinates by the exact hosting <iframe> (postMessage probe)", async () => {
    const exec = env.chromeMock.scripting.executeScript;
    const orig = exec.getMockImplementation()!;
    exec.mockImplementation((async (opts: { func: (...a: unknown[]) => unknown; args?: unknown[] }) => {
      const src = opts.func.toString();
      if (src.includes("__browsmeFrameProbes") && src.includes("delete")) {
        return [{ result: { left: 10, top: 20 } }];
      }
      if (src.includes("__browsmeFrameProbe")) return [{ result: undefined }];
      return orig(opts as never);
    }) as never);
    try {
      const res = await registry.execute(
        "computer",
        { tabId: 101, action: "hover", ref: "ref_1", frameId: 2 },
        "native"
      );
      expect(res.success).toBe(true);
      expect((res.data as { x: number; y: number }).x).toBe(160);
      expect((res.data as { x: number; y: number }).y).toBe(240);
    } finally {
      exec.mockImplementation(orig);
    }
  });

  it("runs iframe javascript_tool through the frame's CDP execution context (CSP-safe)", async () => {
    const exec = env.chromeMock.scripting.executeScript;
    const orig = exec.getMockImplementation()!;
    let mark = "";
    let usedNewFunction = false;
    exec.mockImplementation((async (opts: { func: (...a: unknown[]) => unknown; args?: unknown[] }) => {
      const src = opts.func.toString();
      if (src.includes("__browsmeFrameMark")) {
        mark = String(opts.args?.[0]);
        return [{ result: undefined }];
      }
      if (src.includes("new Function")) usedNewFunction = true;
      return orig(opts as never);
    }) as never);
    const origSend = env.chromeMock.debugger.sendCommand;
    env.chromeMock.debugger.sendCommand = vi.fn(
      (
        target: { tabId: number },
        method: string,
        params: Record<string, unknown> | undefined,
        cb: (res: unknown) => void
      ) => {
        if (method === "Runtime.evaluate" && params?.contextId === 7) {
          if (params.expression === "globalThis.__browsmeFrameMark") {
            cb({ result: { type: "string", value: mark } });
          } else {
            cb({ result: { type: "string", value: `frame:${String(params.expression)}` } });
          }
          return;
        }
        origSend(target, method, params, cb);
      }
    );
    try {
      await registry.execute("read_console_messages", { tabId: 101 }, "native"); // attach
      env.emitCdpEvent(101, "Runtime.executionContextCreated", {
        context: { id: 7, auxData: { isDefault: true, frameId: "F2" } }
      });
      const res = await registry.execute(
        "javascript_tool",
        { tabId: 101, frameId: 2, text: "document.title" },
        "native"
      );
      expect(res.success).toBe(true);
      expect(res.output).toBe("frame:document.title");
      expect((res.data as { method: string }).method).toBe("cdp_context");
      expect(usedNewFunction).toBe(false);
    } finally {
      exec.mockImplementation(orig);
      env.chromeMock.debugger.sendCommand = origSend;
    }
  });

  it("does not override window.open and restores the user's tab after a page popup", async () => {
    const created: Array<(t: chrome.tabs.Tab) => void> = [];
    (env.chromeMock.tabs as unknown as Record<string, unknown>).onCreated = {
      addListener: (fn: (t: chrome.tabs.Tab) => void) => created.push(fn),
      removeListener: (fn: (t: chrome.tabs.Tab) => void) => {
        const i = created.indexOf(fn);
        if (i >= 0) created.splice(i, 1);
      }
    };
    const exec = env.chromeMock.scripting.executeScript;
    const injectedSources: string[] = [];
    const orig = exec.getMockImplementation()!;
    exec.mockImplementation((async (opts: { func: (...a: unknown[]) => unknown }) => {
      injectedSources.push(opts.func.toString());
      return orig(opts as never);
    }) as never);
    env.chromeMock.tabs.query.mockImplementation((async (q?: { active?: boolean }) =>
      q?.active ? [env.mockTabs[0]] : env.mockTabs) as never);

    const origSend = env.chromeMock.debugger.sendCommand;
    env.chromeMock.debugger.sendCommand = vi.fn(
      (
        target: { tabId: number },
        method: string,
        params: Record<string, unknown> | undefined,
        cb: (res: unknown) => void
      ) => {
        origSend(target, method, params, cb);
        if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") {
          const popup = {
            id: 900,
            windowId: 1,
            groupId: -1,
            index: 5,
            title: "Login",
            url: "https://auth.example.com/",
            active: true,
            pinned: false,
            audible: false,
            status: "complete",
            openerTabId: 101
          };
          env.mockTabs.push(popup);
          for (const fn of [...created]) fn(popup as unknown as chrome.tabs.Tab);
        }
      }
    );
    try {
      env.chromeMock.tabs.update.mockClear();
      const res = await registry.execute(
        "computer",
        { tabId: 101, action: "left_click", coordinate: [50, 50] },
        "native"
      );
      expect(res.success).toBe(true);
      expect(injectedSources.some((src) => src.includes("window.open ="))).toBe(false);
      expect(env.chromeMock.tabs.update).toHaveBeenCalledWith(101, { active: true });
      expect((res.data as { openedTabs?: Array<{ id: number }> }).openedTabs?.[0]?.id).toBe(900);
      expect(created).toHaveLength(0); // listener removed
    } finally {
      env.chromeMock.debugger.sendCommand = origSend;
      exec.mockImplementation(orig);
    }
  });
  // ---- helpers for the release feature tests ----
  type ExecOpts = { func: (...a: unknown[]) => unknown; args?: unknown[]; files?: string[]; world?: string };
  const withExec = async (
    route: (src: string, opts: ExecOpts) => unknown[] | undefined,
    body: () => Promise<void>
  ) => {
    const exec = env.chromeMock.scripting.executeScript;
    const orig = exec.getMockImplementation()!;
    exec.mockImplementation((async (opts: ExecOpts) => {
      const routed = opts.func ? route(opts.func.toString(), opts) : undefined;
      return routed ?? orig(opts as never);
    }) as never);
    try {
      await body();
    } finally {
      exec.mockImplementation(orig);
    }
  };
  type SendFn = (
    target: { tabId: number; sessionId?: string },
    method: string,
    params: Record<string, unknown> | undefined,
    cb: (res: unknown) => void
  ) => void;
  const withSend = async (wrap: (orig: SendFn) => SendFn, body: () => Promise<void>) => {
    const orig = env.chromeMock.debugger.sendCommand as unknown as SendFn;
    env.chromeMock.debugger.sendCommand = vi.fn(wrap(orig)) as never;
    try {
      await body();
    } finally {
      env.chromeMock.debugger.sendCommand = orig as never;
    }
  };

  it("clicks by CSS selector and falls back to the recorded coordinate", async () => {
    let found = true;
    await withExec(
      (src) =>
        src.includes("No element matches selector")
          ? [{ result: found ? { found: true, x: 33, y: 44, width: 10, height: 10 } : { found: false, error: "No element matches selector '#x'." } }]
          : undefined,
      async () => {
        const hit = await registry.execute("computer", { tabId: 101, action: "left_click", selector: "#buy" }, "native");
        expect((hit.data as { x: number }).x).toBe(33);
        found = false;
        const fallback = await registry.execute(
          "computer",
          { tabId: 101, action: "left_click", selector: "#gone", coordinate: [7, 8] },
          "native"
        );
        expect((fallback.data as { x: number; y: number })).toMatchObject({ x: 7, y: 8 });
        const fail = await registry.execute("computer", { tabId: 101, action: "left_click", selector: "#gone" }, "native");
        expect(fail.success).toBe(false);
        expect(fail.error).toContain("No element matches");
      }
    );
  });

  it("returns set-of-marks refs with an annotated screenshot", async () => {
    await withExec(
      (src) =>
        src.includes("__browsmeCollectMarks")
          ? [{ result: [{ ref: "ref_7", role: "button", name: "Pay", x: 10, y: 20, width: 50, height: 20 }] }]
          : undefined,
      async () => {
        const shot = await registry.execute("computer", { tabId: 101, action: "screenshot", annotate: true }, "native");
        expect(shot.success).toBe(true);
        expect(shot.output).toContain('[1] ref_7 button "Pay"');
        expect((shot.data as { marks: Array<{ mark: number; ref: string }> }).marks[0]).toMatchObject({ mark: 1, ref: "ref_7" });
      }
    );
  });

  it("reads Chrome's accessibility tree and binds ax_ refs for ref-based tools", async () => {
    await withSend(
      (orig) => (target, method, params, cb) => {
        if (method === "Accessibility.getFullAXTree") {
          cb({
            nodes: [
              { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Shop" }, childIds: ["2", "3"] },
              { nodeId: "2", parentId: "1", role: { value: "button" }, name: { value: "Checkout" }, backendDOMNodeId: 55, childIds: [] },
              { nodeId: "3", parentId: "1", role: { value: "generic" }, ignored: true, childIds: [] }
            ]
          });
          return;
        }
        if (method === "DOM.pushNodesByBackendIdsToFrontend") {
          cb({ nodeIds: [(params?.backendNodeIds as number[])[0] === 55 ? 901 : 0] });
          return;
        }
        orig(target, method, params, cb);
      },
      async () => {
        const tree = await registry.execute("read_page", { tabId: 101, source: "accessibility" }, "native");
        expect(tree.output).toContain('button "Checkout" [ax_55]');
        expect(tree.output).not.toContain("generic");

        let registered = "";
        await withExec(
          (src, opts) => {
            if (src.includes("data-browsme-axref")) {
              registered = String(opts.args?.[0]);
              return [{ result: true }];
            }
            return undefined;
          },
          async () => {
            const click = await registry.execute("computer", { tabId: 101, action: "left_click", ref: "ax_55" }, "native");
            expect(click.success).toBe(true);
          }
        );
        expect(registered).toBe("ax_55");
        expect(
          env.debuggerCalls.some((c) => c.method === "DOM.setAttributeValue" && c.params?.value === "ax_55" && c.params?.nodeId === 901)
        ).toBe(true);
      }
    );
  });

  it("pauses agent calls while the user has taken over and resumes them", async () => {
    registry.setPaused(true);
    expect(registry.isPaused()).toBe(true);
    const pending = registry.execute("tabs_context", {}, "native");
    let settled = false;
    void pending.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false);
    // Side Panel actions are never held
    expect((await registry.execute("tabs_context", {}, "sidepanel")).success).toBe(true);
    registry.setPaused(false);
    expect((await pending).success).toBe(true);
  });

  it("reads and writes the clipboard through the offscreen document", async () => {
    const send = env.chromeMock.runtime.sendMessage;
    (env.chromeMock as unknown as { offscreen: unknown }).offscreen = {
      createDocument: vi.fn(async () => {}),
      Reason: { AUDIO_PLAYBACK: "AUDIO_PLAYBACK", BLOBS: "BLOBS", CLIPBOARD: "CLIPBOARD" }
    };
    (env.chromeMock.runtime as unknown as Record<string, unknown>).getContexts = vi.fn(async () => [{}]);
    (env.chromeMock.runtime as unknown as Record<string, unknown>).ContextType = { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" };
    send.mockImplementation((async (msg: { type?: string; op?: string; text?: string }) => {
      if (msg.type === "OFFSCREEN_CLIPBOARD") {
        return msg.op === "read" ? { success: true, text: "copied!" } : { success: true };
      }
      return { ok: true };
    }) as never);
    const w = await registry.execute("clipboard", { action: "write", text: "hello" }, "native");
    expect(w.success).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "OFFSCREEN_CLIPBOARD", op: "write", text: "hello" }));
    const r = await registry.execute("clipboard", { action: "read" }, "native");
    expect(r.output).toBe("copied!");
  });

  it("waits for a download to complete", async () => {
    let polls = 0;
    env.chromeMock.downloads.search.mockImplementation((async () => {
      polls++;
      return [{ id: 7, filename: "/d/report.pdf", url: "https://x/r.pdf", state: polls < 3 ? "in_progress" : "complete", bytesReceived: 1, totalBytes: 1 }];
    }) as never);
    const res = await registry.execute("downloads_manage", { action: "wait", downloadId: 7, timeoutMs: 5000 }, "native");
    expect(res.success).toBe(true);
    expect(res.output).toContain("complete");
    expect(polls).toBeGreaterThanOrEqual(3);
  });

  it("completes HTML5 drag-and-drop through drag interception", async () => {
    await withSend(
      (orig) => (target, method, params, cb) => {
        orig(target, method, params, cb);
        if (method === "Input.dispatchMouseEvent" && params?.type === "mouseMoved" && params?.buttons === 1) {
          env.emitCdpEvent(101, "Input.dragIntercepted", { data: { items: [{ mimeType: "text/plain", data: "card-1" }], dragOperationsMask: 1 } });
        }
      },
      async () => {
        env.debuggerCalls.length = 0;
        const res = await registry.execute(
          "computer",
          { tabId: 101, action: "left_click_drag", start_coordinate: [10, 10], coordinate: [300, 200] },
          "native"
        );
        expect(res.success).toBe(true);
        expect((res.data as { html5: boolean }).html5).toBe(true);
        const dragTypes = env.debuggerCalls.filter((c) => c.method === "Input.dispatchDragEvent").map((c) => c.params?.type);
        expect(dragTypes).toEqual(["dragEnter", "dragOver", "drop"]);
        const toggles = env.debuggerCalls.filter((c) => c.method === "Input.setInterceptDrags").map((c) => c.params?.enabled);
        expect(toggles).toEqual([true, false]);
      }
    );
  });

  it("routes OOPIF child sessions: console capture and javascript_tool context", async () => {
    let mark = "";
    await withExec(
      (src, opts) => {
        if (src.includes("__browsmeFrameMark")) {
          mark = String(opts.args?.[0]);
          return [{ result: undefined }];
        }
        return undefined;
      },
      async () => {
        await withSend(
          (orig) => (target, method, params, cb) => {
            if (target.sessionId === "S1" && method === "Runtime.evaluate") {
              cb({
                result: {
                  type: "string",
                  value: params?.expression === "globalThis.__browsmeFrameMark" ? mark : "oopif-ok"
                }
              });
              return;
            }
            orig(target, method, params, cb);
          },
          async () => {
            await registry.execute("read_console_messages", { tabId: 101 }, "native");
            expect(env.debuggerCalls.some((c) => c.method === "Target.setAutoAttach" && c.params?.flatten === true)).toBe(true);
            env.emitCdpEvent(101, "Target.attachedToTarget", {
              sessionId: "S1",
              targetInfo: { type: "iframe", url: "https://pay.other.com/" }
            });
            // events from the child session carry source.sessionId
            env.emitSessionEvent(101, "S1", "Runtime.consoleAPICalled", {
              type: "error",
              args: [{ value: "iframe boom" }],
              timestamp: Date.now()
            });
            env.emitSessionEvent(101, "S1", "Runtime.executionContextCreated", {
              context: { id: 1, auxData: { isDefault: true } }
            });
            const con = await registry.execute("read_console_messages", { tabId: 101, onlyErrors: true }, "native");
            expect(con.output).toContain("iframe boom");
            const js = await registry.execute("javascript_tool", { tabId: 101, frameId: 2, text: "location.host" }, "native");
            expect(js.output).toBe("oopif-ok");
          }
        );
      }
    );
  });

  it("keeps separate current tabs per caller lane", async () => {
    const tabs = (registry as unknown as { deps: { tabs: TabManager } }).deps.tabs;
    const a = await registry.execute("tabs_create", { url: "https://a.example" }, "native");
    const aId = (a.data as { id: number }).id;
    const b = await registry.execute("tabs_create", { url: "https://b.example" }, "websocket");
    const bId = (b.data as { id: number }).id;
    expect(tabs.getAgentCurrentTab("native:Browsme Agent")).toBe(aId);
    expect(tabs.getAgentCurrentTab("websocket:Browsme Agent")).toBe(bId);
    env.chromeMock.scripting.executeScript.mockClear();
    await registry.execute("get_page_text", {}, "native");
    expect(env.chromeMock.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ tabId: aId }) })
    );
    // Side Panel never records/uses an agent tab
    await registry.execute("tabs_activate", { tabId: bId }, "sidepanel");
    expect(tabs.getAgentCurrentTab("sidepanel")).toBeUndefined();
  });

  it("persists execution logs across service-worker restarts via storage.session", async () => {
    const mem: Record<string, unknown> = {};
    (env.chromeMock.storage as unknown as Record<string, unknown>).session = {
      get: vi.fn(async (k: string) => ({ [k]: mem[k] })),
      set: vi.fn(async (items: Record<string, unknown>) => Object.assign(mem, items))
    };
    await registry.execute("tabs_context", {}, "native");
    await new Promise((r) => setTimeout(r, 450));
    expect(Array.isArray(mem.browsme_execution_logs)).toBe(true);

    const fresh = new ToolRegistry((registry as unknown as { deps: never }).deps);
    await fresh.restoreLogs();
    expect(fresh.getLogs()[0]?.tool).toBe("tabs_context");
  });
});
