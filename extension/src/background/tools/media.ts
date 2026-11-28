import type { GifRecordingOptions, ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

async function injectFilesToRef(
  tabId: number,
  frameId: number,
  ref: string,
  files: Array<{ name: string; data: string; mimeType: string }>
): Promise<ToolResult> {
  const res = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (
      targetRef: string,
      fileList: Array<{ name: string; data: string; mimeType: string }>
    ) => {
      const entry = window.__browsmeElementMap?.[targetRef];
      const el = entry?.deref();
      if (!el || !el.isConnected) {
        return {
          ok: false,
          errorCode: "ref_stale",
          error: `Element '${targetRef}' not found or disconnected.`
        };
      }
      if (
        el.tagName.toLowerCase() !== "input" ||
        (el.getAttribute("type") || "").toLowerCase() !== "file"
      ) {
        return {
          ok: false,
          errorCode: "invalid_arguments",
          error: `Element '${targetRef}' is not an <input type="file">.`
        };
      }

      const dt = new DataTransfer();
      for (const f of fileList) {
        const bin = atob(f.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const fileObj = new File([bytes], f.name, {
          type: f.mimeType || "application/octet-stream"
        });
        dt.items.add(fileObj);
      }

      const input = el as HTMLInputElement;
      input.files = dt.files;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, count: dt.files.length };
    },
    args: [ref, files]
  });

  const out = res[0]?.result as
    | { ok: true; count: number }
    | { ok: false; errorCode: string; error: string }
    | undefined;

  if (!out?.ok) {
    return {
      success: false,
      error: out?.error || "File upload failed.",
      errorCode: (out?.errorCode as ToolResult["errorCode"]) || "tool_execution_failed"
    };
  }
  return {
    success: true,
    output: `Uploaded ${out.count} file(s) to '${ref}'.`,
    data: { ref, frameId, uploadedCount: out.count }
  };
}

async function dragDropFileToCoordinate(
  tabId: number,
  x: number,
  y: number,
  file: { name: string; data: string; mimeType: string }
): Promise<ToolResult> {
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    func: (
      cx: number,
      cy: number,
      f: { name: string; data: string; mimeType: string }
    ) => {
      const target = document.elementFromPoint(cx, cy) || document.body;
      if (!target) return { ok: false, error: "No target element at coordinate." };

      const bin = atob(f.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const fileObj = new File([bytes], f.name, {
        type: f.mimeType || "application/octet-stream"
      });
      const dt = new DataTransfer();
      dt.items.add(fileObj);

      for (const evtType of ["dragenter", "dragover", "drop"]) {
        const evt = new DragEvent(evtType, {
          bubbles: true,
          cancelable: true,
          clientX: cx,
          clientY: cy,
          dataTransfer: dt
        });
        target.dispatchEvent(evt);
      }
      return { ok: true, tagName: target.tagName.toLowerCase() };
    },
    args: [x, y, file]
  });

  const out = res[0]?.result as
    | { ok: true; tagName: string }
    | { ok: false; error: string }
    | undefined;
  if (!out?.ok) {
    return {
      success: false,
      error: out?.error || "Drag-and-drop upload failed.",
      errorCode: "tool_execution_failed"
    };
  }
  return {
    success: true,
    output: `Dropped '${file.name}' onto <${out.tagName}> at (${x}, ${y}).`
  };
}

export async function handleGifCreator(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "");
  const settings = ctx.permissions.getSettings();
  const tabId =
    typeof args.tabId === "number"
      ? args.tabId
      : (await ctx.tabs.resolveTabId(undefined, settings)).id;

  if (action === "start_recording") {
    const status = ctx.gifRecorder.start(tabId);
    return {
      success: true,
      output: `Started GIF recording${tabId ? ` on tab ${tabId}` : ""}. Take screenshots or perform actions, then export.`,
      data: status
    };
  }

  if (action === "stop_recording") {
    const status = ctx.gifRecorder.stop();
    return {
      success: true,
      output: `Stopped GIF recording (${status.frameCount} frame(s) captured).`,
      data: status
    };
  }

  if (action === "clear") {
    const status = ctx.gifRecorder.clear();
    return {
      success: true,
      output: "Cleared GIF recording frames.",
      data: status
    };
  }

  if (action === "export") {
    const filename =
      typeof args.filename === "string" && args.filename.trim()
        ? args.filename.trim()
        : `browsme-recording-${Date.now()}.gif`;
    const opts = (args.options || {}) as GifRecordingOptions;
    const exported = await ctx.gifRecorder.exportGif(opts, filename);

    if (Array.isArray(args.coordinate) && args.coordinate.length === 2 && tabId) {
      return dragDropFileToCoordinate(
        tabId,
        Number(args.coordinate[0]),
        Number(args.coordinate[1]),
        { name: filename, data: exported.base64, mimeType: "image/gif" }
      );
    }

    const shouldDownload = args.download !== false;
    if (shouldDownload) {
      await chrome.storage.local.set({
        exportedGifData: {
          base64: exported.base64,
          filename: exported.filename,
          width: exported.width,
          height: exported.height,
          size: exported.size,
          timestamp: Date.now()
        }
      });

      try {
        await chrome.downloads.download({
          url: `data:image/gif;base64,${exported.base64}`,
          filename: exported.filename,
          saveAs: false
        });
      } catch {
        await chrome.tabs.create({
          url: chrome.runtime.getURL("gif_viewer.html"),
          active: true
        });
      }
    }

    return {
      success: true,
      output: `Exported GIF '${exported.filename}' (${exported.width}x${exported.height}, ${exported.frameCount} frames, ${Math.round(exported.size / 1024)} KB).`,
      data: {
        filename: exported.filename,
        width: exported.width,
        height: exported.height,
        size: exported.size,
        frameCount: exported.frameCount
      }
    };
  }

  return {
    success: false,
    error: `Unknown gif_creator action '${action}'.`,
    errorCode: "invalid_arguments"
  };
}

export async function handleFileUpload(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const ref = typeof args.ref === "string" ? args.ref.trim() : "";
  const filesRaw = Array.isArray(args.files) ? args.files : [];
  if (!ref || filesRaw.length === 0) {
    return {
      success: false,
      error: "'ref' and non-empty 'files' array are required.",
      errorCode: "invalid_arguments"
    };
  }

  const files = filesRaw.map((f) => {
    const item = f as { name?: unknown; data?: unknown; mimeType?: unknown };
    if (typeof item.name !== "string" || typeof item.data !== "string") {
      throw new Error("Each file item requires string 'name' and base64 'data'.");
    }
    return {
      name: item.name,
      data: item.data,
      mimeType: typeof item.mimeType === "string" ? item.mimeType : "application/octet-stream"
    };
  });

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;
  await ctx.tabs.ensureA11yScript(tab.id!, frameId);
  return injectFilesToRef(tab.id!, frameId, ref, files);
}

export async function handleUploadImage(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const imageId = typeof args.imageId === "string" ? args.imageId.trim() : "";
  if (!imageId) {
    return {
      success: false,
      error: "'imageId' is required.",
      errorCode: "invalid_arguments"
    };
  }

  const entry = ctx.images.get(imageId);
  if (!entry) {
    return {
      success: false,
      error: `Image '${imageId}' not found in store. Take a screenshot first.`,
      errorCode: "element_not_found"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const filename =
    typeof args.filename === "string" && args.filename.trim()
      ? args.filename.trim()
      : `browsme-${imageId}.${entry.format}`;
  const mimeType = `image/${entry.format}`;

  if (typeof args.ref === "string" && args.ref.trim()) {
    const frameId = typeof args.frameId === "number" ? args.frameId : 0;
    await ctx.tabs.ensureA11yScript(tabId, frameId);
    return injectFilesToRef(tabId, frameId, args.ref.trim(), [
      { name: filename, data: entry.base64, mimeType }
    ]);
  }

  if (Array.isArray(args.coordinate) && args.coordinate.length === 2) {
    return dragDropFileToCoordinate(
      tabId,
      Number(args.coordinate[0]),
      Number(args.coordinate[1]),
      { name: filename, data: entry.base64, mimeType }
    );
  }

  return {
    success: false,
    error: "Provide either 'ref' or 'coordinate' for upload_image.",
    errorCode: "invalid_arguments"
  };
}

export async function handlePagePdf(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;

  const base64 = await ctx.cdp.printToPdf(tabId, {
    landscape: Boolean(args.landscape),
    printBackground: args.printBackground !== false,
    scale: typeof args.scale === "number" ? args.scale : 1
  });

  const filename =
    typeof args.filename === "string" && args.filename.trim()
      ? args.filename.trim()
      : `browsme-page-${Date.now()}.pdf`;

  if (args.download) {
    const downloadId = await chrome.downloads.download({
      url: `data:application/pdf;base64,${base64}`,
      filename,
      saveAs: false
    });
    return {
      success: true,
      output: `Saved PDF '${filename}' (downloadId: ${downloadId}).`,
      data: { downloadId, filename, byteLength: Math.floor((base64.length * 3) / 4) }
    };
  }

  return {
    success: true,
    output: `Generated PDF (${Math.round((base64.length * 3) / 4 / 1024)} KB base64).`,
    data: {
      filename,
      mimeType: "application/pdf",
      base64
    }
  };
}
