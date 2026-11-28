import type {
  GifActionMeta,
  GifFrameInput,
  GifRecorderStatus,
  GifRecordingOptions
} from "@browsme/shared";
import type { OffscreenManager } from "./offscreen.js";

export class GifRecorder {
  private recording = false;
  private tabId: number | undefined;
  private startedAt: number | undefined;
  private frames: GifFrameInput[] = [];
  private lastFrameAt = 0;

  constructor(private offscreen: OffscreenManager) {}

  getStatus(): GifRecorderStatus {
    return {
      recording: this.recording,
      tabId: this.tabId,
      frameCount: this.frames.length,
      startedAt: this.startedAt
    };
  }

  isRecordingForTab(tabId: number): boolean {
    return this.recording && (this.tabId === undefined || this.tabId === tabId);
  }

  start(tabId?: number): GifRecorderStatus {
    this.recording = true;
    this.tabId = tabId;
    this.startedAt = Date.now();
    this.frames = [];
    this.lastFrameAt = Date.now();
    return this.getStatus();
  }

  stop(): GifRecorderStatus {
    this.recording = false;
    return this.getStatus();
  }

  clear(): GifRecorderStatus {
    this.recording = false;
    this.frames = [];
    this.startedAt = undefined;
    this.tabId = undefined;
    return this.getStatus();
  }

  addFrame(
    frame: Omit<GifFrameInput, "delay">,
    action?: GifActionMeta
  ): void {
    if (!this.recording) return;
    const now = Date.now();
    const delay = this.lastFrameAt
      ? Math.max(300, Math.min(3000, now - this.lastFrameAt))
      : 800;
    this.lastFrameAt = now;
    this.frames.push({
      ...frame,
      delay,
      action
    });
    if (this.frames.length > 80) {
      this.frames.shift();
    }
  }

  async exportGif(
    options: GifRecordingOptions = {},
    filename = `browsme-${Date.now()}.gif`
  ): Promise<{
    base64: string;
    size: number;
    width: number;
    height: number;
    frameCount: number;
    filename: string;
  }> {
    if (this.frames.length === 0) {
      throw new Error(
        "No frames recorded yet. Start recording and capture screenshots/actions first."
      );
    }

    const result = await this.offscreen.generateGif(this.frames, options);
    await this.offscreen.revokeBlobUrl(result.blobUrl);

    return {
      base64: result.base64,
      size: result.size,
      width: result.width,
      height: result.height,
      frameCount: this.frames.length,
      filename
    };
  }
}
