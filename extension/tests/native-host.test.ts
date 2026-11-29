import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  BrowsmeBridgeServer,
  NativeHostSession,
  NativeMessageDecoder,
  computeUnpackedExtensionId,
  encodeNativeMessage,
  getNativeHostTargets
} from "@browsme/bridge";
import {
  ChunkAssembler,
  TOOL_DEFINITIONS,
  isBridgeChunkMessage,
  splitToBridgeChunks
} from "@browsme/shared";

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

  it("chunks >1MB NativeHostSession messages safely under Chrome's 1MB pipe limit and reassembles chunks", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new NativeMessageDecoder();
    const hostToExtAssembler = new ChunkAssembler();
    const rawFrameSizes: number[] = [];

    output.on("data", (chunk: Buffer) => {
      for (const raw of decoder.push(chunk)) {
        const encoded = encodeNativeMessage(raw);
        rawFrameSizes.push(encoded.length);
        expect(encoded.length).toBeLessThan(1_048_576);

        let msg: Record<string, unknown> | undefined;
        if (isBridgeChunkMessage(raw)) {
          const assembled = hostToExtAssembler.push(raw);
          if (assembled.status === "complete") {
            msg = assembled.payload as Record<string, unknown>;
          }
        } else {
          msg = raw as Record<string, unknown>;
        }

        if (msg?.type === "tool_request") {
          const args = msg.args as { files?: Array<{ data?: string }> };
          const reply = {
            type: "tool_response",
            id: msg.id,
            tool: msg.tool,
            result: {
              success: true,
              output: "chunked ok",
              data: { receivedChars: args.files?.[0]?.data?.length ?? 0 }
            }
          };
          for (const frame of splitToBridgeChunks(reply, 128 * 1024)) {
            input.write(encodeNativeMessage(frame));
          }
        }
      }
    });

    const session = new NativeHostSession({
      input,
      output,
      stderr,
      host: "127.0.0.1",
      port: 0,
      heartbeatIntervalMs: 0
    });
    cleanups.push(() => session.stop());

    const started = await session.start();
    const hugeBase64 = "A".repeat(1_800_000);
    const toolRes = (await fetch(`${started.httpUrl}/api/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tool: "file_upload",
        args: {
          selector: "#up",
          files: [{ name: "huge.bin", data: hugeBase64, mimeType: "application/octet-stream" }]
        }
      })
    }).then((r) => r.json())) as {
      success: boolean;
      data?: { receivedChars?: number };
    };

    expect(toolRes.success).toBe(true);
    expect(toolRes.data?.receivedChars).toBe(1_800_000);
    expect(rawFrameSizes.length).toBeGreaterThanOrEqual(3);
  });

  it("handles ChunkAssembler out-of-order delivery, duplicate chunks, and bounds validation", () => {
    const assembler = new ChunkAssembler(8192);
    const payload = { hello: "world", list: [1, 2, 3, 4], text: "z".repeat(2500) };
    const chunks = splitToBridgeChunks(payload, 1024);
    expect(chunks.length).toBeGreaterThan(2);

    // Deliver out of order with a duplicate index
    for (let i = chunks.length - 1; i >= 1; i--) {
      expect(assembler.push(chunks[i]!).status).toBe("pending");
    }
    expect(assembler.push(chunks[chunks.length - 1]!).status).toBe("pending");
    const done = assembler.push(chunks[0]!);
    expect(done.status).toBe("complete");
    if (done.status === "complete") {
      expect(done.payload).toEqual(payload);
    }

    // Reject invalid index / oversized chunk
    expect(
      assembler.push({ type: "chunk", chunkId: "bad", index: 2, total: 2, data: "x" }).status
    ).toBe("error");
    expect(
      assembler.push({
        type: "chunk",
        chunkId: "big",
        index: 0,
        total: 1,
        data: "x".repeat(9000)
      }).status
    ).toBe("error");
  });

  it("resolves local upload paths on bridge and rejects missing files before dispatch", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "browsme-upload-test-"));
    cleanups.push(async () => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const tmpFile = path.join(tmpDir, "sample.txt");
    fs.writeFileSync(tmpFile, "hello browsme");

    const sent: Array<Record<string, unknown>> = [];
    const bridge = new BrowsmeBridgeServer({ host: "127.0.0.1", port: 0, enableWebSocket: false });
    cleanups.push(() => bridge.stop());

    bridge.attachTransport({
      kind: "native",
      isOpen: true,
      send(msg: unknown) {
        const req = msg as Record<string, unknown>;
        sent.push(req);
        if (req.type === "tool_request") {
          bridge.handleExtensionMessage({
            type: "tool_response",
            id: req.id,
            tool: req.tool,
            result: { success: true, data: req.args }
          });
        }
      }
    });

    const rel = path.relative(process.cwd(), tmpFile);
    const okRes = await bridge.callTool("file_upload", { ref: "ref_1", paths: [rel] });
    expect(okRes.success).toBe(true);
    expect((okRes.data as { paths: string[] }).paths[0]).toBe(tmpFile);
    expect(sent).toHaveLength(1);

    const missingRes = await bridge.callTool("file_upload", {
      ref: "ref_1",
      paths: [path.join(tmpDir, "does-not-exist.bin")]
    });
    expect(missingRes.success).toBe(false);
    expect(missingRes.errorCode).toBe("invalid_arguments");
    expect(sent).toHaveLength(1);
  });

  it("targets every Chromium-based browser and Windows registry keys for native host install", () => {
    const mac = getNativeHostTargets("darwin", "/Users/u");
    expect(mac.find((t) => t.always)?.manifestDir).toBe(
      "/Users/u/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    );
    expect(mac.map((t) => t.browser)).toEqual(
      expect.arrayContaining(["Chromium", "Brave", "Microsoft Edge", "Google Chrome Canary"])
    );
    const linux = getNativeHostTargets("linux", "/home/u");
    expect(linux.some((t) => t.manifestDir === "/home/u/.config/chromium/NativeMessagingHosts")).toBe(true);
    const win = getNativeHostTargets("win32", "C:\\Users\\u");
    expect(win[0]?.registryKey).toBe("HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.browsme.host");
    expect(win.some((t) => t.registryKey?.includes("Microsoft\\Edge"))).toBe(true);
  });
});
