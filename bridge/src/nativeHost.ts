import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  ChunkAssembler,
  DEFAULT_CHUNK_CHARS,
  NATIVE_HOST_MAX_SINGLE_BYTES,
  isBridgeChunkMessage,
  splitJsonToBridgeChunks
} from "@browsme/shared";
import { BrowsmeBridgeServer, type ExtensionTransport } from "./bridgeServer.js";
import { NativeMessageDecoder, encodeNativeMessage } from "./nativeFraming.js";

export interface NativeHostSessionOptions {
  input?: Readable;
  output?: Writable;
  stderr?: Writable;
  host?: string;
  port?: number;
  authToken?: string;
  bindRetries?: number;
  bindRetryDelayMs?: number;
  heartbeatIntervalMs?: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class NativeHostSession {
  readonly bridge: BrowsmeBridgeServer;
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly stderr: Writable;
  private readonly bindRetries: number;
  private readonly bindRetryDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly decoder = new NativeMessageDecoder();
  private readonly chunkAssembler = new ChunkAssembler();
  private transport: ExtensionTransport | null = null;
  private open = false;
  private binding = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private httpErrorMessage: string | undefined;

  private readonly onData = (chunk: Buffer | string) => {
    try {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const messages = this.decoder.push(buf);
      for (const raw of messages) {
        this.handleDecodedMessage(raw);
      }
    } catch (err) {
      this.stderr.write(
        `[browsme-native-host] Decode error: ${err instanceof Error ? err.message : String(err)}\n`
      );
    }
  };

  constructor(options: NativeHostSessionOptions = {}) {
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.stderr = options.stderr ?? process.stderr;
    this.bindRetries = Math.max(0, options.bindRetries ?? 6);
    this.bindRetryDelayMs = Math.max(10, options.bindRetryDelayMs ?? 150);
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 20_000;

    this.bridge = new BrowsmeBridgeServer({
      host: options.host ?? "127.0.0.1",
      port: options.port ?? 9229,
      authToken: options.authToken ?? "",
      enableWebSocket: false
    });
  }

  get httpUrl(): string | null {
    return this.bridge.httpUrl;
  }

  get httpError(): string | undefined {
    return this.httpErrorMessage;
  }

  async start(): Promise<{ httpUrl: string | null; httpError?: string }> {
    this.open = true;
    const self = this;
    const isTransportOpen = () => this.open;
    const closeSession = () => {
      this.open = false;
    };

    const transport: ExtensionTransport = {
      kind: "native",
      get isOpen() {
        return isTransportOpen();
      },
      send(message: unknown) {
        self.writeNativePayload(message);
      },
      close() {
        closeSession();
      }
    };
    this.transport = transport;
    this.bridge.attachTransport(transport);
    this.input.on("data", this.onData);
    this.startHeartbeat();

    await this.bindHttpWithRetries();
    return { httpUrl: this.bridge.httpUrl, httpError: this.httpErrorMessage };
  }

  async stop(): Promise<void> {
    this.open = false;
    this.stopHeartbeat();
    this.chunkAssembler.clear();
    this.input.off("data", this.onData);
    if (this.transport) {
      this.bridge.detachTransport(this.transport);
      this.transport = null;
    }
    await this.bridge.stop();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.open) return;
      this.sendNative({ type: "ping", timestamp: Date.now() });
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async bindHttpWithRetries(): Promise<void> {
    if (this.binding || this.bridge.httpUrl || !this.open) return;
    this.binding = true;
    try {
      for (let attempt = 0; attempt <= this.bindRetries; attempt++) {
        if (!this.open) return;
        try {
          await this.bridge.start();
          this.httpErrorMessage = undefined;
          return;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          const msg = err instanceof Error ? err.message : String(err);
          this.httpErrorMessage =
            code === "EADDRINUSE"
              ? `Port in use (${msg}) — stop any other Browsme bridge daemon`
              : msg;
          if (code !== "EADDRINUSE" || attempt === this.bindRetries) {
            this.stderr.write(
              `[browsme-native-host] HTTP bridge unavailable: ${this.httpErrorMessage}\n`
            );
            return;
          }
          await delay(this.bindRetryDelayMs);
        }
      }
    } finally {
      this.binding = false;
    }
  }

  private handleDecodedMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;

    if (isBridgeChunkMessage(raw)) {
      const assembled = this.chunkAssembler.push(raw);
      if (assembled.status === "pending") return;
      if (assembled.status === "error") {
        this.stderr.write(`[browsme-native-host] Chunk error: ${assembled.error}\n`);
        return;
      }
      this.handleDecodedMessage(assembled.payload);
      return;
    }

    const msg = raw as Record<string, unknown>;

    if (msg.type === "ping") {
      if (!this.bridge.httpUrl && !this.binding) {
        void this.bindHttpWithRetries();
      }
      this.sendNative({
        type: "pong",
        timestamp: Date.now(),
        host: "com.browsme.host",
        ...(this.bridge.httpUrl ? { httpUrl: this.bridge.httpUrl } : {}),
        ...(this.httpErrorMessage && !this.bridge.httpUrl
          ? { httpError: this.httpErrorMessage }
          : {})
      });
      return;
    }

    this.bridge.handleExtensionMessage(raw, (reply) => this.sendNative(reply));
  }

  private writeNativePayload(obj: unknown): void {
    if (!this.open) return;
    const json = JSON.stringify(obj);
    const jsonBuf = Buffer.from(json, "utf8");
    if (jsonBuf.length <= NATIVE_HOST_MAX_SINGLE_BYTES) {
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32LE(jsonBuf.length, 0);
      this.output.write(Buffer.concat([header, jsonBuf]));
      return;
    }

    const chunks = splitJsonToBridgeChunks(json, DEFAULT_CHUNK_CHARS);
    for (const chunk of chunks) {
      this.output.write(encodeNativeMessage(chunk));
    }
  }

  private sendNative(obj: unknown): void {
    this.writeNativePayload(obj);
  }
}

async function runMain(): Promise<void> {
  const host = process.env.BROWSME_HOST || "127.0.0.1";
  const port = Number(process.env.BROWSME_PORT || 9229);
  const authToken = process.env.BROWSME_TOKEN || "";

  const session = new NativeHostSession({ host, port, authToken });
  await session.start();

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await session.stop().catch(() => {});
    process.exit(0);
  };

  process.stdin.on("end", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === fileURLToPath(import.meta.url);

if (isMain) {
  void runMain();
}
