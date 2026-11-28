import { afterEach, describe, expect, it } from "vitest";
import { BrowsmeBridgeServer } from "@browsme/bridge";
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
    expect(connectedStatus.toolCount).toBe(32);

    const toolsRes = await fetch(`${baseHttp}/api/tools`).then((r) => r.json());
    expect(toolsRes.tools.length).toBe(32);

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
});
