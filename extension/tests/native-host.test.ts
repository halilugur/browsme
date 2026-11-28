import http from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  NativeHostSession,
  NativeMessageDecoder,
  computeUnpackedExtensionId,
  encodeNativeMessage
} from "@browsme/bridge";
import { TOOL_DEFINITIONS } from "@browsme/shared";

describe("Chrome Native Messaging framing, embedded HTTP bridge, and extension ID calculation", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("encodes and decodes 32-bit length-prefixed JSON across arbitrary chunk splits", () => {
    const decoder = new NativeMessageDecoder();
    const buf1 = encodeNativeMessage({ type: "ping", text: "Merhaba dünya 🚀" });
    const buf2 = encodeNativeMessage({ type: "pong", ok: true });
    const combined = Buffer.concat([buf1, buf2]);

    const out: unknown[] = [];
    out.push(...decoder.push(combined.subarray(0, 2)));
    out.push(...decoder.push(combined.subarray(2, 10)));
    out.push(...decoder.push(combined.subarray(10)));

    expect(out).toEqual([
      { type: "ping", text: "Merhaba dünya 🚀" },
      { type: "pong", ok: true }
    ]);
  });

  it("computes deterministic 32-char Chrome unpacked extension ID (a-p alphabet)", () => {
    const id = computeUnpackedExtensionId("/path/to/browsme/extension/dist");
    expect(id).toMatch(/^[a-p]{32}$/);
    expect(computeUnpackedExtensionId("/path/to/browsme/extension/dist")).toBe(
      id
    );
  });

  it("serves local HTTP/CLI/MCP bridge directly from NativeHostSession stdio transport", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new NativeMessageDecoder();
    const largePayload = "B".repeat(120_000);

    const received: Array<Record<string, unknown>> = [];
    const waiters: Array<(msg: Record<string, unknown>) => void> = [];

    output.on("data", (chunk: Buffer) => {
      for (const raw of decoder.push(chunk)) {
        const msg = raw as Record<string, unknown>;
        if (msg.type === "tool_request") {
          input.write(
            encodeNativeMessage({
              type: "tool_response",
              id: msg.id,
              tool: msg.tool,
              result: {
                success: true,
                output: `native:${String(msg.tool)}`,
                data: { echoArgs: msg.args, large: largePayload }
              }
            })
          );
        }
        const waiter = waiters.shift();
        if (waiter) waiter(msg);
        else received.push(msg);
      }
    });

    const nextMessage = () =>
      received.length > 0
        ? Promise.resolve(received.shift()!)
        : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));

    const session = new NativeHostSession({
      input,
      output,
      stderr,
      host: "127.0.0.1",
      port: 0
    });
    cleanups.push(() => session.stop());

    const started = await session.start();
    expect(started.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const httpUrl = started.httpUrl!;

    input.write(
      encodeNativeMessage({
        type: "hello",
        protocolVersion: "1.0",
        client: "browsme-extension",
        extensionVersion: "1.0.0",
        tools: TOOL_DEFINITIONS
      })
    );
    input.write(encodeNativeMessage({ type: "ping", timestamp: Date.now() }));

    const pong = await nextMessage();
    expect(pong.type).toBe("pong");
    expect(pong.host).toBe("com.browsme.host");
    expect(pong.httpUrl).toBe(httpUrl);

    const status = (await fetch(`${httpUrl}/api/status`).then((r) => r.json())) as Record<
      string,
      unknown
    >;
    expect(status.connected).toBe(true);
    expect(status.transport).toBe("native");
    expect(status.wsUrl).toBeNull();
    expect(status.toolCount).toBe(TOOL_DEFINITIONS.length);

    const toolRes = (await fetch(`${httpUrl}/api/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tool: "read_page",
        args: { filter: "interactive" }
      })
    }).then((r) => r.json())) as {
      success: boolean;
      output?: string;
      data?: { large?: string };
    };

    expect(toolRes.success).toBe(true);
    expect(toolRes.output).toBe("native:read_page");
    expect(toolRes.data?.large?.length).toBe(120_000);
  });

  it("keeps native stdio alive and reports httpError on EADDRINUSE instead of crashing", async () => {
    const blocker = http.createServer((_, res) => {
      res.writeHead(200);
      res.end("busy");
    });
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    cleanups.push(
      () => new Promise<void>((resolve) => blocker.close(() => resolve()))
    );

    const addr = blocker.address();
    const busyPort = typeof addr === "object" && addr ? addr.port : 0;

    const input = new PassThrough();
    const output = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new NativeMessageDecoder();

    const session = new NativeHostSession({
      input,
      output,
      stderr,
      host: "127.0.0.1",
      port: busyPort,
      bindRetries: 1,
      bindRetryDelayMs: 15
    });
    cleanups.push(() => session.stop());

    const started = await session.start();
    expect(started.httpUrl).toBeNull();
    expect(started.httpError).toContain("Port in use");

    const pongPromise = new Promise<Record<string, unknown>>((resolve) => {
      output.on("data", (chunk: Buffer) => {
        for (const msg of decoder.push(chunk)) {
          resolve(msg as Record<string, unknown>);
        }
      });
    });

    input.write(encodeNativeMessage({ type: "ping", timestamp: Date.now() }));
    const pong = await pongPromise;
    expect(pong.type).toBe("pong");
    expect(pong.host).toBe("com.browsme.host");
    expect(pong.httpUrl).toBeUndefined();
    expect(String(pong.httpError)).toContain("Port in use");
  });

  it("emits periodic keepalive heartbeats and stops cleanly on session.stop()", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new NativeMessageDecoder();
    const pings: Array<Record<string, unknown>> = [];

    output.on("data", (chunk: Buffer) => {
      for (const msg of decoder.push(chunk)) {
        pings.push(msg as Record<string, unknown>);
      }
    });

    const session = new NativeHostSession({
      input,
      output,
      stderr,
      host: "127.0.0.1",
      port: 0,
      heartbeatIntervalMs: 25
    });
    cleanups.push(() => session.stop());

    await session.start();
    await new Promise((r) => setTimeout(r, 85));
    await session.stop();

    expect(pings.length).toBeGreaterThanOrEqual(2);
    expect(pings.every((p) => p.type === "ping")).toBe(true);
    const countAfterStop = pings.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(pings.length).toBe(countAfterStop);
  });
});
