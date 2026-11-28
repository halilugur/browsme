import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const MAX_WS_PAYLOAD_BYTES = 256 * 1024 * 1024;

export interface WsConnection {
  sendText(text: string): void;
  close(code?: number, reason?: string): void;
  readonly isOpen: boolean;
}

export interface WsHandlers {
  onMessage: (text: string) => void;
  onClose: (code: number, reason: string) => void;
  onError: (err: Error) => void;
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function acceptWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  handlers: WsHandlers
): WsConnection | null {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || !key) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return null;
  }

  const accept = createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");

  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n"
    ].join("\r\n")
  );

  let open = true;
  let closedNotified = false;
  let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragOpcode: number | null = null;
  let fragChunks: Buffer[] = [];

  const notifyClose = (code: number, reason: string) => {
    if (closedNotified) return;
    closedNotified = true;
    open = false;
    handlers.onClose(code, reason);
  };

  const conn: WsConnection = {
    get isOpen() {
      return open && !socket.destroyed;
    },
    sendText(text: string) {
      if (!open || socket.destroyed) return;
      socket.write(encodeFrame(0x1, Buffer.from(text, "utf8")));
    },
    close(code = 1000, reason = "") {
      if (!open || socket.destroyed) return;
      open = false;
      const reasonBuf = Buffer.from(reason, "utf8");
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      socket.end(encodeFrame(0x8, payload));
      notifyClose(code, reason);
    }
  };

  const processBuffer = () => {
    while (buffer.length >= 2) {
      const b0 = buffer[0]!;
      const b1 = buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < offset + 2) return;
        payloadLen = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (buffer.length < offset + 8) return;
        const bigLen = buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          conn.close(1009, "Frame too large");
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const maskKey = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i]! ^ maskKey[i & 3]!;
        }
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }

      buffer = buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
        if (!socket.destroyed) {
          socket.end(encodeFrame(0x8, payload.subarray(0, 2)));
        }
        notifyClose(code, reason);
        return;
      }

      if (opcode === 0x9) {
        // Ping -> Pong
        if (!socket.destroyed) {
          socket.write(encodeFrame(0xA, payload));
        }
        continue;
      }

      if (opcode === 0xA) {
        // Pong
        continue;
      }

      if (opcode === 0x0) {
        // Continuation
        if (fragOpcode === null) continue;
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const origOpcode = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          if (origOpcode === 0x1) handlers.onMessage(full.toString("utf8"));
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (!fin) {
          fragOpcode = opcode;
          fragChunks = [payload];
        } else if (opcode === 0x1) {
          handlers.onMessage(payload.toString("utf8"));
        }
      }
    }
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    try {
      processBuffer();
    } catch (err) {
      handlers.onError(err instanceof Error ? err : new Error(String(err)));
      conn.close(1002, "Protocol error");
    }
  });

  socket.on("error", (err) => {
    handlers.onError(err);
    notifyClose(1006, err.message);
  });

  socket.on("close", () => {
    notifyClose(1000, "Socket closed");
  });

  if (buffer.length > 0) {
    processBuffer();
  }

  return conn;
}
