import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import { BrowsmeBridgeServer, isTrustedBridgeHost, isTrustedBridgeOrigin } from "@browsme/bridge";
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
    expect(connectedStatus.toolCount).toBe(37);

    const toolsRes = await fetch(`${baseHttp}/api/tools`).then((r) => r.json());
    expect(toolsRes.tools.length).toBe(37);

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
});
