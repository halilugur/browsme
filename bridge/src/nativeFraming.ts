export const MAX_NATIVE_FRAME_BYTES = 64 * 1024 * 1024;

export function encodeNativeMessage(payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(json.length, 0);
  return Buffer.concat([header, json]);
}

export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer =
      this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);

    const messages: unknown[] = [];
    while (this.buffer.length >= 4) {
      const len = this.buffer.readUInt32LE(0);
      if (len > MAX_NATIVE_FRAME_BYTES) {
        throw new Error(`Native message exceeds 64MB limit (${len} bytes)`);
      }
      if (this.buffer.length < 4 + len) break;

      const jsonBuf = this.buffer.subarray(4, 4 + len);
      this.buffer =
        4 + len === this.buffer.length ? Buffer.alloc(0) : this.buffer.subarray(4 + len);
      const parsed = JSON.parse(jsonBuf.toString("utf8"));
      messages.push(parsed);
    }
    return messages;
  }
}
