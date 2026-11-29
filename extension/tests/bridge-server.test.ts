import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import { BrowsmeBridgeServer, isTrustedBridgeHost, isTrustedBridgeOrigin, mcpSessionLabel, prettifyClientName } from "@browsme/bridge";
import { TOOL_DEFINITIONS } from "@browsme/shared";

describe("BrowsmeBridgeServer integration", () => {
  let server: BrowsmeBridgeServer | null = null;
  let wsClient: WebSocket | null = null;

  afterEach(async () => {
    if (wsClient && wsClient.readyState === WebSocket.OPEN) {
      wsClient.close();
    }
    wsClient = null;
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it("handles WebSocket handshake, hello metadata, HTTP status, and >100KB tool round-trip", async () => {
    server = new BrowsmeBridgeServer({ host: "127.0.0.1", port: 0 });
    const info = await server.start();

    const baseHttp = `http://${info.host}:${info.port}`;
    const initialStatus = await fetch(`${baseHttp}/api/status`).then((r) => r.json());
    expect(initialStatus.connected).toBe(false);

    const largePayload = "A".repeat(120_000);

    await new Promise<void>((resolve, reject) => {
      const sock = new WebSocket(info.wsUrl);
      wsClient = sock;
      sock.addEventListener("open", () => {
        sock.send(
          JSON.stringify({
            type: "hello",
            protocolVersion: "1.0",
            client: "browsme-extension",
            extensionVersion: "1.0.0",
            tools: TOOL_DEFINITIONS
          })
        );
        resolve();
      });
      sock.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          id: string;
          tool: string;
          args: Record<string, unknown>;
        };
        if (msg.type === "tool_request") {
          sock.send(
            JSON.stringify({
              type: "tool_response",
              id: msg.id,
              tool: msg.tool,
              result: {
                success: true,
                output: `echo:${msg.tool}`,
                data: { echoArgs: msg.args, large: largePayload }
              }
            })
          );
        }
      });
      sock.addEventListener("error", () => reject(new Error("WS client error")));
    });

    await new Promise((r) => setTimeout(r, 30));

    const connectedStatus = await fetch(`${baseHttp}/api/status`).then((r) => r.json());
    expect(connectedStatus.connected).toBe(true);
    expect(connectedStatus.toolCount).toBe(38);

    const toolsRes = await fetch(`${baseHttp}/api/tools`).then((r) => r.json());
    expect(toolsRes.tools.length).toBe(38);

    const toolRes = await fetch(`${baseHttp}/api/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tool: "read_page",
        args: { filter: "interactive" }
      })
    }).then((r) => r.json());

    expect(toolRes.success).toBe(true);
    expect(toolRes.output).toBe("echo:read_page");
    expect(toolRes.data.large.length).toBe(120_000);
  });

  it("rejects web-page origins and DNS-rebinding hosts so websites cannot drive the browser", async () => {
    server = new BrowsmeBridgeServer({ host: "127.0.0.1", port: 0 });
    const info = await server.start();

    const rawRequest = (headers: Record<string, string>, method = "POST", pathName = "/api/tool") =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
        const req = http.request(
          { host: info.host, port: info.port, path: pathName, method, headers },
          (res) => {
            let body = "";
            res.on("data", (c) => (body += c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
          }
        );
        req.on("error", reject);
        if (method === "POST") req.end(JSON.stringify({ tool: "tabs_context", args: {} }));
        else req.end();
      });

    const evil = await rawRequest({ Origin: "https://evil.example", "Content-Type": "text/plain" });
    expect(evil.status).toBe(403);
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();

    const preflight = await rawRequest({ Origin: "https://evil.example" }, "OPTIONS");
    expect(preflight.status).toBe(403);

    const rebound = await rawRequest({ Host: "attacker.example:9229" }, "GET", "/api/status");
    expect(rebound.status).toBe(403);

    // CLI / MCP style requests (no Origin) still work
    const cli = await rawRequest({}, "GET", "/api/status");
    expect(cli.status).toBe(200);

    // WebSocket handshake from a web page origin must be refused
    const wsStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        host: info.host,
        port: info.port,
        path: "/browsme",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          Origin: "https://evil.example"
        }
      });
      req.on("response", (res) => resolve(res.statusCode ?? 0));
      req.on("upgrade", () => resolve(101));
      req.on("error", reject);
      req.end();
    });
    expect(wsStatus).toBe(403);
    expect(server.isConnected).toBe(false);

    expect(isTrustedBridgeOrigin(undefined)).toBe(true);
    expect(isTrustedBridgeOrigin("chrome-extension://abcdefghijklmnopabcdefghijklmnop")).toBe(true);
    expect(isTrustedBridgeOrigin("null")).toBe(false);
    expect(isTrustedBridgeHost("localhost:9229", "127.0.0.1")).toBe(true);
    expect(isTrustedBridgeHost("[::1]:9229", "127.0.0.1")).toBe(true);
    expect(isTrustedBridgeHost("evil.test", "127.0.0.1")).toBe(false);
  });

  it("serves MCP over HTTP POST /mcp and adopts the extension's API token from a native hello", async () => {
    server = new BrowsmeBridgeServer({ host: "127.0.0.1", port: 0, enableWebSocket: false });
    const info = await server.start();
    const base = `http://${info.host}:${info.port}`;
    server.attachTransport({
      kind: "native",
      isOpen: true,
      send(msg: unknown) {
        const req = msg as { type: string; id: string; tool: string };
        if (req.type === "tool_request") {
          server!.handleExtensionMessage({
            type: "tool_response",
            id: req.id,
            tool: req.tool,
            result: { success: true, output: "Found 1 cookie(s).", data: { cookies: [{ name: "sid" }] } }
          });
        }
      }
    });

    const rpc = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body)
      });

    const init = await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    expect(list.result.tools.length).toBe(TOOL_DEFINITIONS.length);
    const call = await (
      await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "cookies_manage", arguments: { action: "get" } } })
    ).json();
    expect(call.result.isError).toBe(false);
    expect(call.result.content[1].text).toContain('"sid"');

    // Native hello carries the API token -> HTTP API and /mcp now require it
    server.handleExtensionMessage({ type: "hello", protocolVersion: "1.0", client: "browsme-extension", extensionVersion: "1.0.0", tools: [], apiToken: "s3cret" });
    expect((await fetch(`${base}/api/status`)).status).toBe(401);
    expect((await rpc({ jsonrpc: "2.0", id: 4, method: "ping" })).status).toBe(401);
    const authed = await fetch(`${base}/api/status`, { headers: { Authorization: "Bearer s3cret" } });
    expect(authed.status).toBe(200);
    expect((await authed.json()).authRequired).toBe(true);
    const authedRpc = await (await rpc({ jsonrpc: "2.0", id: 5, method: "ping" }, { Authorization: "Bearer s3cret" })).json();
    expect(authedRpc.result).toEqual({});
  });

  it("never lets a native hello override an operator BROWSME_TOKEN", async () => {
    server = new BrowsmeBridgeServer({ host: "127.0.0.1", port: 0, enableWebSocket: false, authToken: "env-token" });
    const info = await server.start();
    server.attachTransport({ kind: "native", isOpen: true, send() {} });
    server.handleExtensionMessage({ type: "hello", protocolVersion: "1.0", client: "browsme-extension", extensionVersion: "1.0.0", tools: [], apiToken: "" });
    const res = await fetch(`http://${info.host}:${info.port}/api/status`, { headers: { Authorization: "Bearer env-token" } });
    expect(res.status).toBe(200);
    expect((await fetch(`http://${info.host}:${info.port}/api/status`)).status).toBe(401);
  });

  it("forwards session labels from HTTP and maps MCP HTTP sessions to client names", async () => {
    server = new BrowsmeBridgeServer({ host: "127.0.0.1", port: 0, enableWebSocket: false });
    const info = await server.start();
    const base = `http://${info.host}:${info.port}`;
    const sessions: Array<string | undefined> = [];
    server.attachTransport({
      kind: "native",
      isOpen: true,
      send(msg: unknown) {
        const req = msg as { type: string; id: string; tool: string; session?: string };
        if (req.type !== "tool_request") return;
        sessions.push(req.session);
        server!.handleExtensionMessage({ type: "tool_response", id: req.id, tool: req.tool, result: { success: true } });
      }
    });

    await fetch(`${base}/api/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "tabs_context", args: {}, session: "Nightly job" })
    });
    await fetch(`${base}/api/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Browsme-Session": "Header session" },
      body: JSON.stringify({ tool: "tabs_context", args: {} })
    });

    const init = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "claude-code" } } })
    });
    const sid = init.headers.get("mcp-session-id");
    expect(sid).toBeTruthy();
    await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Mcp-Session-Id": sid! },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "tabs_context", arguments: {} } })
    });

    expect(sessions[0]).toBe("Nightly job");
    expect(sessions[1]).toBe("Header session");
    expect(sessions[2]).toMatch(/^Claude Code · [0-9a-f]{4}$/);
  });

  it("builds readable, unique-per-process MCP session labels", () => {
    expect(prettifyClientName("claude-code")).toBe("Claude Code");
    expect(prettifyClientName("my_cool.agent")).toBe("My Cool Agent");
    expect(mcpSessionLabel("cursor")).toMatch(/^Cursor · [0-9a-f]{4}$/);
    expect(mcpSessionLabel("cursor", "Fixed name")).toBe("Fixed name");
    expect(mcpSessionLabel(undefined)).toMatch(/^MCP · /);
  });
});
