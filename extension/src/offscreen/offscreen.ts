import type { GifFrameInput, GifRecordingOptions } from "@browsme/shared";

declare class GIF {
  constructor(options: {
    workers?: number;
    quality?: number;
    width: number;
    height: number;
    workerScript: string;
    repeat?: number;
    debug?: boolean;
  });
  on(event: "finished", cb: (blob: Blob) => void): void;
  on(event: "abort", cb: () => void): void;
  on(event: "progress", cb: (p: number) => void): void;
  addFrame(canvas: HTMLCanvasElement, options?: { delay?: number }): void;
  render(): void;
}

// MV3 Service Worker keepalive ping every 20s
setInterval(() => {
  chrome.runtime.sendMessage({ type: "SW_KEEPALIVE" }).catch(() => {});
}, 20_000);

let audioContext: AudioContext | null = null;
function getAudioContext(): AudioContext {
  if (!audioContext) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioContext = new AudioCtx();
  }
  return audioContext;
}

async function playAudioWithWebAudio(audioUrl: string, volume: number): Promise<void> {
  const ctx = getAudioContext();
  const response = await fetch(audioUrl);
  const arrayBuffer = await response.arrayBuffer();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;

  const gainNode = ctx.createGain();
  gainNode.gain.value = volume;

  source.connect(gainNode);
  gainNode.connect(ctx.destination);

  if (ctx.state === "suspended") {
    await ctx.resume();
  }

  source.start(0);
  return new Promise((resolve) => {
    source.onended = () => resolve();
  });
}

function drawClickIndicator(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scaleFactor = 1
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 15 * scaleFactor, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 240, 255, 0.30)";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, 11 * scaleFactor, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 195, 215, 0.50)";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, 11 * scaleFactor, 0, Math.PI * 2);
  ctx.strokeStyle = "#00F0FF";
  ctx.lineWidth = 2 * scaleFactor;
  ctx.stroke();
  ctx.restore();
}

function drawDragPath(
  ctx: CanvasRenderingContext2D,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  scaleFactor = 1
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.lineTo(endX, endY);
  ctx.strokeStyle = "#ef4444";
  ctx.lineWidth = 3 * scaleFactor;
  ctx.stroke();

  const angle = Math.atan2(endY - startY, endX - startX);
  const arrowLength = 15 * scaleFactor;
  ctx.beginPath();
  ctx.moveTo(endX, endY);
  ctx.lineTo(
    endX - arrowLength * Math.cos(angle - Math.PI / 6),
    endY - arrowLength * Math.sin(angle - Math.PI / 6)
  );
  ctx.lineTo(
    endX - arrowLength * Math.cos(angle + Math.PI / 6),
    endY - arrowLength * Math.sin(angle + Math.PI / 6)
  );
  ctx.closePath();
  ctx.fillStyle = "#ef4444";
  ctx.fill();

  for (const [cx, cy, stroke] of [
    [startX, startY, "#0284c7"],
    [endX, endY, "#ef4444"]
  ] as const) {
    ctx.beginPath();
    ctx.arc(cx, cy, 6 * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2 * scaleFactor;
    ctx.stroke();
  }
  ctx.restore();
}

function drawActionLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  scaleFactor = 1
): void {
  ctx.save();
  const fontSize = 14 * scaleFactor;
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  const metrics = ctx.measureText(text);
  const textWidth = metrics.width;
  const textHeight = 20 * scaleFactor;
  const padding = 8 * scaleFactor;

  let labelX = x + 20 * scaleFactor;
  let labelY = y - 10 * scaleFactor;
  if (labelX + textWidth + padding * 2 > ctx.canvas.width) {
    labelX = x - textWidth - padding * 2 - 20 * scaleFactor;
  }
  if (labelY < 0) labelY = y + 20 * scaleFactor;

  const bgWidth = textWidth + padding * 2;
  const bgHeight = textHeight + padding;
  const radius = 6 * scaleFactor;

  ctx.beginPath();
  ctx.roundRect(labelX, labelY, bgWidth, bgHeight, radius);
  ctx.shadowColor = "rgba(0, 0, 0, 0.3)";
  ctx.shadowBlur = 4 * scaleFactor;
  ctx.shadowOffsetY = 2 * scaleFactor;
  ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
  ctx.fill();

  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = "#ffffff";
  ctx.fillText(text, labelX + padding, labelY + padding * 0.7);
  ctx.restore();
}

function drawProgressBar(
  ctx: CanvasRenderingContext2D,
  progress: number,
  scaleFactor = 1
): void {
  ctx.save();
  const barHeight = 4 * scaleFactor;
  const y = ctx.canvas.height - barHeight;
  ctx.fillStyle = "rgba(0, 0, 0, 0.3)";
  ctx.fillRect(0, y, ctx.canvas.width, barHeight);
  ctx.fillStyle = "#0284c7";
  ctx.fillRect(0, y, ctx.canvas.width * progress, barHeight);
  ctx.restore();
}

function drawBrowsmeWatermark(ctx: CanvasRenderingContext2D, scaleFactor = 1): void {
  ctx.save();
  const padding = 8 * scaleFactor;
  const size = 28 * scaleFactor;
  const x = ctx.canvas.width - padding - size;
  const y = ctx.canvas.height - padding - size - 4 * scaleFactor;

  const grad = ctx.createLinearGradient(x, y, x + size, y + size);
  grad.addColorStop(0, "#312e81");
  grad.addColorStop(1, "#0284c7");

  ctx.beginPath();
  ctx.roundRect(x, y, size, size, size * 0.24);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size * 0.28, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.lineWidth = Math.max(1.5, size * 0.08);
  ctx.stroke();

  ctx.fillStyle = "#38bdf8";
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size * 0.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function padCanvasToSize(
  canvas: HTMLCanvasElement,
  width: number,
  height: number
): HTMLCanvasElement {
  if (canvas.width === width && canvas.height === height) return canvas;
  const padded = document.createElement("canvas");
  padded.width = width;
  padded.height = height;
  const ctx = padded.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(canvas, 0, 0);
  return padded;
}

async function generateGif(
  frames: GifFrameInput[],
  options: GifRecordingOptions = {}
): Promise<{ base64: string; blobUrl: string; size: number; width: number; height: number }> {
  const opts = {
    showClickIndicators: options.showClickIndicators ?? true,
    showDragPaths: options.showDragPaths ?? true,
    showActionLabels: options.showActionLabels ?? true,
    showProgressBar: options.showProgressBar ?? true,
    showWatermark: options.showWatermark ?? true,
    quality: options.quality ?? 10
  };

  const images = await Promise.all(
    frames.map(
      (frame) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error("Failed to decode GIF frame image"));
          img.src = `data:image/${frame.format || "png"};base64,${frame.base64}`;
        })
    )
  );

  const width = Math.max(...images.map((i) => i.width));
  const height = Math.max(...images.map((i) => i.height));

  const enhanced = images.map((img, idx) => {
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);

    const frame = frames[idx]!;
    const scaleFactor =
      frame.viewportWidth && canvas.width ? canvas.width / frame.viewportWidth : 1;

    if (frame.action) {
      const act = frame.action;
      if (
        opts.showClickIndicators &&
        act.coordinate &&
        (act.type.includes("click") || act.type === "scroll")
      ) {
        const sx = act.coordinate[0] * scaleFactor;
        const sy = act.coordinate[1] * scaleFactor;
        drawClickIndicator(ctx, sx, sy, scaleFactor);
        if (opts.showActionLabels && act.description) {
          drawActionLabel(ctx, act.description, sx, sy, scaleFactor);
        }
      } else if (
        opts.showDragPaths &&
        act.type === "left_click_drag" &&
        act.start_coordinate &&
        act.coordinate
      ) {
        const sx = act.start_coordinate[0] * scaleFactor;
        const sy = act.start_coordinate[1] * scaleFactor;
        const ex = act.coordinate[0] * scaleFactor;
        const ey = act.coordinate[1] * scaleFactor;
        drawDragPath(ctx, sx, sy, ex, ey, scaleFactor);
        if (opts.showActionLabels && act.description) {
          drawActionLabel(ctx, act.description, ex, ey, scaleFactor);
        }
      } else if (opts.showActionLabels && act.description) {
        drawActionLabel(ctx, act.description, 20 * scaleFactor, 20 * scaleFactor, scaleFactor);
      }
    }

    const progress = (idx + 1) / images.length;
    if (opts.showProgressBar) drawProgressBar(ctx, progress, scaleFactor);
    if (opts.showWatermark) drawBrowsmeWatermark(ctx, scaleFactor);

    return padCanvasToSize(canvas, width, height);
  });

  const delays = frames.map((f, idx) => {
    const base = f.delay || 800;
    return idx === frames.length - 1 ? base + 2000 : base;
  });

  return new Promise((resolve, reject) => {
    const gif = new GIF({
      workers: 2,
      quality: opts.quality,
      width,
      height,
      workerScript: chrome.runtime.getURL("gif.worker.js"),
      repeat: 0,
      debug: false
    });

    gif.on("finished", (blob: Blob) => {
      const blobUrl = URL.createObjectURL(blob);
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || "");
        const base64 = res.split(",")[1] || "";
        resolve({ base64, blobUrl, size: blob.size, width, height });
      };
      reader.onerror = () => reject(new Error("Failed to read encoded GIF blob"));
      reader.readAsDataURL(blob);
    });

    gif.on("abort", () => reject(new Error("GIF encoding aborted")));

    enhanced.forEach((canvas, idx) => {
      gif.addFrame(canvas, { delay: delays[idx] });
    });

    gif.render();
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "OFFSCREEN_PLAY_SOUND") {
    playAudioWithWebAudio(message.audioUrl, message.volume ?? 0.5)
      .then(() => sendResponse({ success: true }))
      .catch((err) =>
        sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) })
      );
    return true;
  }

  if (message.type === "OFFSCREEN_CLIPBOARD") {
    // Offscreen documents are never focused, so navigator.clipboard is unavailable;
    // execCommand on a textarea is the supported path (requires clipboardRead/Write).
    try {
      const ta = document.createElement("textarea");
      document.body.appendChild(ta);
      if (message.op === "write") {
        ta.value = String(message.text ?? "");
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        sendResponse(ok ? { success: true } : { success: false, error: "execCommand('copy') failed" });
      } else {
        ta.focus();
        const ok = document.execCommand("paste");
        const text = ta.value;
        ta.remove();
        sendResponse(ok ? { success: true, text } : { success: false, error: "execCommand('paste') failed" });
      }
    } catch (err) {
      sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
    return false;
  }

  if (message.type === "REVOKE_BLOB_URL") {
    if (typeof message.blobUrl === "string") {
      URL.revokeObjectURL(message.blobUrl);
    }
    sendResponse({ success: true });
    return false;
  }

  if (message.type === "GENERATE_GIF") {
    generateGif(message.frames || [], message.options || {})
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) =>
        sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) })
      );
    return true;
  }

  return false;
});
