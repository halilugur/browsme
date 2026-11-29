import type { GifFrameInput, GifRecordingOptions } from "@browsme/shared";

export class OffscreenManager {
  private creating: Promise<void> | null = null;

  async ensureDocument(): Promise<void> {
    if (!chrome.offscreen) return;

    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT]
    });
    if (contexts.length > 0) return;

    if (this.creating) return this.creating;

    this.creating = chrome.offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: [
          chrome.offscreen.Reason.AUDIO_PLAYBACK,
          chrome.offscreen.Reason.BLOBS,
          chrome.offscreen.Reason.CLIPBOARD
        ],
        justification:
          "Keep MV3 bridge alive, play notification audio, render GIF exports, and read/write the clipboard for the clipboard tool"
      })
      .finally(() => {
        this.creating = null;
      });

    return this.creating;
  }

  async playNotificationSound(volume = 0.5): Promise<void> {
    try {
      await this.ensureDocument();
      const audioUrl = chrome.runtime.getURL("sounds/notification.mp3");
      await chrome.runtime.sendMessage({
        type: "OFFSCREEN_PLAY_SOUND",
        audioUrl,
        volume
      });
    } catch {
      // Ignore if audio playback cannot run
    }
  }

  async generateGif(
    frames: GifFrameInput[],
    options: GifRecordingOptions = {}
  ): Promise<{ base64: string; blobUrl: string; size: number; width: number; height: number }> {
    await this.ensureDocument();
    const res = await chrome.runtime.sendMessage({
      type: "GENERATE_GIF",
      frames,
      options
    });
    if (!res?.success || !res.result) {
      throw new Error(res?.error || "Offscreen GIF encoding failed.");
    }
    return res.result;
  }

  async clipboard(op: "read" | "write", text?: string): Promise<string> {
    await this.ensureDocument();
    const res = (await chrome.runtime.sendMessage({ type: "OFFSCREEN_CLIPBOARD", op, text })) as
      | { success: boolean; text?: string; error?: string }
      | undefined;
    if (!res?.success) throw new Error(res?.error || "Clipboard access failed.");
    return res.text ?? "";
  }

  async revokeBlobUrl(blobUrl: string): Promise<void> {
    try {
      await chrome.runtime.sendMessage({ type: "REVOKE_BLOB_URL", blobUrl });
    } catch {
      // Ignore
    }
  }
}
