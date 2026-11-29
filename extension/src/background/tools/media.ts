import type { GifRecordingOptions, ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

const SCRIPT_BASE64_CHUNK_CHARS = 4 * 1024 * 1024;

interface FilePayload {
  name: string;
  data: string;
  mimeType: string;
}

interface InputTarget {
  ref?: string;
  selector?: string;
}

declare global {
  interface Window {
    __browsmeUploadBuffers?: Record<string, Uint8Array[][]>;
  }
}

function stripBase64DataUrl(raw: string): string {
  return raw.replace(/^data:[^;]*;base64,/i, "").trim();
}

async function initUploadBuffers(
  tabId: number,
  frameId: number | undefined,
  uploadId: string,
  fileCount: number
): Promise<void> {
  const target: chrome.scripting.InjectionTarget =
    frameId !== undefined ? { tabId, frameIds: [frameId] } : { tabId };
  await chrome.scripting.executeScript({
    target,
    func: (id: string, count: number) => {
      if (!window.__browsmeUploadBuffers) window.__browsmeUploadBuffers = {};
      window.__browsmeUploadBuffers[id] = Array.from({ length: count }, () => []);
    },
    args: [uploadId, fileCount]
  });
}

async function appendUploadBufferChunk(
  tabId: number,
  frameId: number | undefined,
  uploadId: string,
  fileIndex: number,
  base64Chunk: string
): Promise<void> {
  const target: chrome.scripting.InjectionTarget =
    frameId !== undefined ? { tabId, frameIds: [frameId] } : { tabId };
  await chrome.scripting.executeScript({
    target,
    func: (id: string, idx: number, chunk: string) => {
      const bin = atob(chunk);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const buckets = window.__browsmeUploadBuffers?.[id];
      if (!buckets || !buckets[idx]) {
        throw new Error(`Upload buffer '${id}' missing in page context.`);
      }
      buckets[idx]!.push(bytes);
    },
    args: [uploadId, fileIndex, base64Chunk]
  });
}

async function cleanupUploadBuffers(
  tabId: number,
  frameId: number | undefined,
  uploadId: string
): Promise<void> {
  const target: chrome.scripting.InjectionTarget =
    frameId !== undefined ? { tabId, frameIds: [frameId] } : { tabId };
  await chrome.scripting
    .executeScript({
      target,
      func: (id: string) => {
        if (window.__browsmeUploadBuffers) {
          delete window.__browsmeUploadBuffers[id];
        }
      },
      args: [uploadId]
    })
    .catch(() => {});
}

async function stageChunkedFilesInPage(
  tabId: number,
  frameId: number | undefined,
  files: FilePayload[]
): Promise<string> {
  const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await initUploadBuffers(tabId, frameId, uploadId, files.length);
  try {
    for (let fi = 0; fi < files.length; fi++) {
      const clean = files[fi]!.data;
      if (clean.length === 0) continue;
      for (let offset = 0; offset < clean.length; offset += SCRIPT_BASE64_CHUNK_CHARS) {
        const slice = clean.slice(offset, offset + SCRIPT_BASE64_CHUNK_CHARS);
        await appendUploadBufferChunk(tabId, frameId, uploadId, fi, slice);
      }
    }
    return uploadId;
  } catch (err) {
    await cleanupUploadBuffers(tabId, frameId, uploadId);
    throw err;
  }
}

async function markFileInputForCdp(
  tabId: number,
  frameId: number,
  target: InputTarget,
  markerId: string
): Promise<
  | { ok: true; label: string; point?: { x: number; y: number } }
  | { ok: false; errorCode: string; error: string }
> {
  const res = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (refArg: string, selectorArg: string, marker: string) => {
      const isFile = (node: Element | null | undefined): node is HTMLInputElement =>
        Boolean(
          node &&
            node.tagName.toLowerCase() === "input" &&
            (node.getAttribute("type") || "").toLowerCase() === "file"
        );

      const queryAllWithShadows = (sel: string): Element[] => {
        const out: Element[] = [];
        const visit = (root: Document | ShadowRoot) => {
          try {
            out.push(...Array.from(root.querySelectorAll(sel)));
          } catch {
            // Ignore invalid selector in root
          }
          const all = root.querySelectorAll("*");
          for (let i = 0; i < all.length; i++) {
            const sr = (all[i] as HTMLElement).shadowRoot;
            if (sr) visit(sr);
          }
        };
        visit(document);
        return out;
      };

      const unwrapToFileInput = (el: Element | null): HTMLInputElement | null => {
        if (!el) return null;
        if (isFile(el)) return el;
        if (el.tagName.toLowerCase() === "label") {
          const forId = (el as HTMLLabelElement).htmlFor;
          if (forId) {
            const byId = document.getElementById(forId);
            if (isFile(byId)) return byId;
          }
        }
        const nested = el.querySelector('input[type="file"]');
        if (isFile(nested)) return nested;
        const parentLabel = el.closest?.("label");
        const inLabel = parentLabel?.querySelector('input[type="file"]');
        return isFile(inLabel) ? inLabel : null;
      };

      let input: HTMLInputElement | null = null;
      if (refArg) {
        const el = window.__browsmeElementMap?.[refArg]?.deref();
        if (!el || !el.isConnected) {
          return {
            ok: false as const,
            errorCode: "ref_stale",
            error: `Element '${refArg}' not found or disconnected.`
          };
        }
        input = unwrapToFileInput(el);
        if (!input) {
          return {
            ok: false as const,
            errorCode: "invalid_arguments",
            error: `Element '${refArg}' is not an <input type="file"> (or a label/container for one).`
          };
        }
      } else if (selectorArg) {
        let found: Element | null = null;
        try {
          found = document.querySelector(selectorArg);
        } catch (err) {
          return {
            ok: false as const,
            errorCode: "invalid_arguments",
            error: `Invalid selector '${selectorArg}': ${err instanceof Error ? err.message : String(err)}`
          };
        }
        if (!found) {
          const deepMatches = queryAllWithShadows(selectorArg);
          found = deepMatches[0] ?? null;
        }
        if (!found) {
          return {
            ok: false as const,
            errorCode: "element_not_found",
            error: `No element matched selector '${selectorArg}'.`
          };
        }
        input = unwrapToFileInput(found);
        if (!input) {
          return {
            ok: false as const,
            errorCode: "invalid_arguments",
            error: `Selector '${selectorArg}' did not resolve to an <input type="file">.`
          };
        }
      } else {
        const all = queryAllWithShadows('input[type="file"]');
        if (all.length === 0) {
          return {
            ok: false as const,
            errorCode: "element_not_found",
            error: "No <input type='file'> found on page. Pass 'ref', 'selector', or 'coordinate'."
          };
        }
        if (all.length > 1) {
          return {
            ok: false as const,
            errorCode: "invalid_arguments",
            error: `Found ${all.length} <input type='file'> elements; specify 'ref' or 'selector'.`
          };
        }
        input = all[0] as HTMLInputElement;
      }

      input.setAttribute("data-browsme-upload-id", marker);
      const rectOf = (node: Element | null | undefined) => {
        if (!node) return undefined;
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        return undefined;
      };
      const forLabel = input.id
        ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)
        : null;
      const point =
        rectOf(input) ??
        rectOf(forLabel) ??
        rectOf(input.closest?.("label")) ??
        rectOf(input.parentElement);
      const label = input.id
        ? `#${input.id}`
        : input.name
          ? `input[name="${input.name}"]`
          : refArg || selectorArg || 'input[type="file"]';
      return { ok: true as const, label, point };
    },
    args: [target.ref ?? "", target.selector ?? "", markerId]
  });

  return (
    (res[0]?.result as
      | { ok: true; label: string; point?: { x: number; y: number } }
      | { ok: false; errorCode: string; error: string }
      | undefined) ?? {
      ok: false,
      errorCode: "tool_execution_failed",
      error: "Failed to resolve target file input."
    }
  );
}

async function cleanupAndVerifyFileInput(
  tabId: number,
  frameId: number,
  markerId: string
): Promise<{ count: number; names: string[]; totalBytes: number }> {
  const res = await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (marker: string) => {
        const findMarked = (root: Document | ShadowRoot): HTMLInputElement | null => {
          const direct = root.querySelector(`[data-browsme-upload-id="${marker}"]`);
          if (direct) return direct as HTMLInputElement;
          const all = root.querySelectorAll("*");
          for (let i = 0; i < all.length; i++) {
            const sr = (all[i] as HTMLElement).shadowRoot;
            if (sr) {
              const hit = findMarked(sr);
              if (hit) return hit;
            }
          }
          return null;
        };

        const input = findMarked(document);
        if (!input) return { count: 0, names: [] as string[], totalBytes: 0 };
        input.removeAttribute("data-browsme-upload-id");
        const list = Array.from(input.files ?? []);
        return {
          count: list.length,
          names: list.map((f) => f.name),
          totalBytes: list.reduce((sum, f) => sum + f.size, 0)
        };
      },
      args: [markerId]
    })
    .catch(() => []);

  return (
    (res[0]?.result as { count: number; names: string[]; totalBytes: number } | undefined) ?? {
      count: 0,
      names: [],
      totalBytes: 0
    }
  );
}

async function uploadPathsToTarget(
  tabId: number,
  frameId: number,
  target: InputTarget,
  paths: string[],
  ctx: ToolContext
): Promise<ToolResult> {
  const markerId = `browsme_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const marked = await markFileInputForCdp(tabId, frameId, target, markerId);
  if (!marked.ok) {
    return {
      success: false,
      error: marked.error,
      errorCode: marked.errorCode as ToolResult["errorCode"]
    };
  }

  if (marked.point) {
    await ctx.indicators.moveCursor(tabId, marked.point.x, marked.point.y, {
      pressed: true,
      label: "Upload file"
    });
  }

  let stats = { count: paths.length, names: [] as string[], totalBytes: 0 };
  try {
    await ctx.cdp.setFileInputFiles(tabId, markerId, paths);
  } finally {
    stats = await cleanupAndVerifyFileInput(tabId, frameId, markerId);
  }

  const attachedCount = stats.count || paths.length;
  return {
    success: true,
    output: `Attached ${attachedCount} local file(s) to ${marked.label} via CDP (${stats.totalBytes} bytes).`,
    data: {
      method: "cdp_setFileInputFiles",
      ...(target.ref ? { ref: target.ref } : {}),
      ...(target.selector ? { selector: target.selector } : {}),
      frameId,
      paths,
      uploadedCount: attachedCount,
      names: stats.names,
      totalBytes: stats.totalBytes
    }
  };
}

async function injectFilesToTarget(
  tabId: number,
  frameId: number,
  target: InputTarget,
  files: FilePayload[],
  ctx?: ToolContext
): Promise<ToolResult> {
  const totalChars = files.reduce((sum, f) => sum + f.data.length, 0);
  const useChunked = totalChars > SCRIPT_BASE64_CHUNK_CHARS;
  const uploadId = useChunked ? await stageChunkedFilesInPage(tabId, frameId, files) : "";

  try {
    const metaOrFiles = useChunked
      ? files.map((f) => ({ name: f.name, data: "", mimeType: f.mimeType }))
      : files;

    const res = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (
        refArg: string,
        selectorArg: string,
        fileList: Array<{ name: string; data: string; mimeType: string }>,
        stagedId: string
      ) => {
        const isFile = (node: Element | null | undefined): node is HTMLInputElement =>
          Boolean(
            node &&
              node.tagName.toLowerCase() === "input" &&
              (node.getAttribute("type") || "").toLowerCase() === "file"
          );

        const queryAllWithShadows = (sel: string): Element[] => {
          const out: Element[] = [];
          const visit = (root: Document | ShadowRoot) => {
            try {
              out.push(...Array.from(root.querySelectorAll(sel)));
            } catch {
              // Ignore
            }
            const all = root.querySelectorAll("*");
            for (let i = 0; i < all.length; i++) {
              const sr = (all[i] as HTMLElement).shadowRoot;
              if (sr) visit(sr);
            }
          };
          visit(document);
          return out;
        };

        const unwrapToFileInput = (el: Element | null): HTMLInputElement | null => {
          if (!el) return null;
          if (isFile(el)) return el;
          if (el.tagName.toLowerCase() === "label") {
            const forId = (el as HTMLLabelElement).htmlFor;
            if (forId) {
              const byId = document.getElementById(forId);
              if (isFile(byId)) return byId;
            }
          }
          const nested = el.querySelector('input[type="file"]');
          if (isFile(nested)) return nested;
          const parentLabel = el.closest?.("label");
          const inLabel = parentLabel?.querySelector('input[type="file"]');
          return isFile(inLabel) ? inLabel : null;
        };

        let input: HTMLInputElement | null = null;
        if (refArg) {
          const el = window.__browsmeElementMap?.[refArg]?.deref();
          if (!el || !el.isConnected) {
            return {
              ok: false,
              errorCode: "ref_stale",
              error: `Element '${refArg}' not found or disconnected.`
            };
          }
          input = unwrapToFileInput(el);
          if (!input) {
            return {
              ok: false,
              errorCode: "invalid_arguments",
              error: `Element '${refArg}' is not an <input type="file">.`
            };
          }
        } else if (selectorArg) {
          const found = document.querySelector(selectorArg) ?? queryAllWithShadows(selectorArg)[0] ?? null;
          if (!found) {
            return {
              ok: false,
              errorCode: "element_not_found",
              error: `No element matched selector '${selectorArg}'.`
            };
          }
          input = unwrapToFileInput(found);
          if (!input) {
            return {
              ok: false,
              errorCode: "invalid_arguments",
              error: `Selector '${selectorArg}' did not resolve to an <input type="file">.`
            };
          }
        } else {
          const all = queryAllWithShadows('input[type="file"]');
          if (all.length !== 1) {
            return {
              ok: false,
              errorCode: all.length === 0 ? "element_not_found" : "invalid_arguments",
              error:
                all.length === 0
                  ? "No <input type='file'> found on page."
                  : `Found ${all.length} <input type='file'> elements; specify 'ref' or 'selector'.`
            };
          }
          input = all[0] as HTMLInputElement;
        }

        const dt = new DataTransfer();
        let totalBytes = 0;
        const stagedBuckets = stagedId ? window.__browsmeUploadBuffers?.[stagedId] : undefined;

        for (let i = 0; i < fileList.length; i++) {
          const f = fileList[i]!;
          const type = f.mimeType || "application/octet-stream";
          let fileObj: File;
          if (stagedBuckets?.[i]) {
            const parts = stagedBuckets[i]!;
            for (const p of parts) totalBytes += p.byteLength;
            fileObj = new File(parts as BlobPart[], f.name, { type });
          } else {
            const bin = atob(f.data);
            const bytes = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
            totalBytes += bytes.byteLength;
            fileObj = new File([bytes], f.name, { type });
          }
          dt.items.add(fileObj);
        }

        input.files = dt.files;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        const rectOf = (node: Element | null | undefined) => {
          if (!node) return undefined;
          const r = node.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          }
          return undefined;
        };
        const forLabel = input.id
          ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)
          : null;
        const point =
          rectOf(input) ??
          rectOf(forLabel) ??
          rectOf(input.closest?.("label")) ??
          rectOf(input.parentElement);
        return { ok: true, count: dt.files.length, totalBytes, point };
      },
      args: [target.ref ?? "", target.selector ?? "", metaOrFiles, uploadId]
    });

    const out = res[0]?.result as
      | { ok: true; count: number; totalBytes?: number; point?: { x: number; y: number } }
      | { ok: false; errorCode: string; error: string }
      | undefined;

    if (!out?.ok) {
      return {
        success: false,
        error: out?.error || "File upload failed.",
        errorCode: (out?.errorCode as ToolResult["errorCode"]) || "tool_execution_failed"
      };
    }

    if (out.point && ctx) {
      await ctx.indicators.moveCursor(tabId, out.point.x, out.point.y, {
        pressed: true,
        label: "Upload file"
      });
    }

    const label = target.ref || target.selector || 'input[type="file"]';
    return {
      success: true,
      output: `Uploaded ${out.count} file(s) to '${label}'.`,
      data: {
        method: useChunked ? "chunked_datatransfer" : "datatransfer",
        ...(target.ref ? { ref: target.ref } : {}),
        ...(target.selector ? { selector: target.selector } : {}),
        frameId,
        uploadedCount: out.count,
        totalBytes: out.totalBytes ?? 0
      }
    };
  } finally {
    if (uploadId) {
      await cleanupUploadBuffers(tabId, frameId, uploadId);
    }
  }
}

async function dragDropFilesToCoordinate(
  tabId: number,
  x: number,
  y: number,
  files: FilePayload[],
  ctx?: ToolContext
): Promise<ToolResult> {
  if (ctx) {
    await ctx.indicators.moveCursor(tabId, x, y, { pressed: true, label: "Drop file" });
  }
  const totalChars = files.reduce((sum, f) => sum + f.data.length, 0);
  const useChunked = totalChars > SCRIPT_BASE64_CHUNK_CHARS;
  const uploadId = useChunked ? await stageChunkedFilesInPage(tabId, undefined, files) : "";

  try {
    const metaOrFiles = useChunked
      ? files.map((f) => ({ name: f.name, data: "", mimeType: f.mimeType }))
      : files;

    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func: (cx: number, cy: number, fileList: FilePayload[], stagedId: string) => {
        const target = document.elementFromPoint(cx, cy) || document.body;
        if (!target) return { ok: false, error: "No target element at coordinate." };

        const dt = new DataTransfer();
        const stagedBuckets = stagedId ? window.__browsmeUploadBuffers?.[stagedId] : undefined;
        for (let i = 0; i < fileList.length; i++) {
          const f = fileList[i]!;
          const type = f.mimeType || "application/octet-stream";
          let fileObj: File;
          if (stagedBuckets?.[i]) {
            fileObj = new File(stagedBuckets[i]! as BlobPart[], f.name, { type });
          } else {
            const bin = atob(f.data);
            const bytes = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
            fileObj = new File([bytes], f.name, { type });
          }
          dt.items.add(fileObj);
        }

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
        return { ok: true, tagName: target.tagName.toLowerCase(), count: dt.files.length };
      },
      args: [x, y, metaOrFiles, uploadId]
    });

    const out = res[0]?.result as
      | { ok: true; tagName: string; count?: number }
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
      output: `Dropped ${out.count ?? files.length} file(s) onto <${out.tagName}> at (${x}, ${y}).`
    };
  } finally {
    if (uploadId) {
      await cleanupUploadBuffers(tabId, undefined, uploadId);
    }
  }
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
      return dragDropFilesToCoordinate(
        tabId,
        Number(args.coordinate[0]),
        Number(args.coordinate[1]),
        [{ name: filename, data: exported.base64, mimeType: "image/gif" }]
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
          active: false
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
  const selector = typeof args.selector === "string" ? args.selector.trim() : "";
  const coordinate =
    Array.isArray(args.coordinate) && args.coordinate.length === 2
      ? ([Number(args.coordinate[0]), Number(args.coordinate[1])] as [number, number])
      : undefined;

  const paths = Array.isArray(args.paths)
    ? args.paths
        .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        .map((p) => p.trim())
    : [];
  const filesRaw = Array.isArray(args.files) ? args.files : [];

  if (paths.length === 0 && filesRaw.length === 0) {
    return {
      success: false,
      error: "Provide non-empty 'paths' (local disk paths, unlimited size) or 'files' (base64).",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;

  if (ref) {
    await ctx.tabs.ensureA11yScript(tabId, frameId);
  }

  if (paths.length > 0) {
    if (!ref && !selector && coordinate) {
      await ctx.indicators.moveCursor(tabId, coordinate[0], coordinate[1], {
        pressed: true,
        label: "Drop file"
      });
      await ctx.cdp.dispatchFileDrop(tabId, coordinate[0], coordinate[1], paths);
      return {
        success: true,
        output: `Dropped ${paths.length} local file(s) via CDP at (${coordinate[0]}, ${coordinate[1]}).`,
        data: { method: "cdp_dispatchDragEvent", paths, coordinate }
      };
    }
    return uploadPathsToTarget(tabId, frameId, { ref, selector }, paths, ctx);
  }

  let files: FilePayload[];
  try {
    files = filesRaw.map((f) => {
      const item = f as { name?: unknown; data?: unknown; mimeType?: unknown };
      if (typeof item.name !== "string" || typeof item.data !== "string") {
        throw new Error("Each file item requires string 'name' and base64 'data'.");
      }
      return {
        name: item.name,
        data: stripBase64DataUrl(item.data),
        mimeType: typeof item.mimeType === "string" ? item.mimeType : "application/octet-stream"
      };
    });
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
      errorCode: "invalid_arguments"
    };
  }

  if (!ref && !selector && coordinate) {
    return dragDropFilesToCoordinate(tabId, coordinate[0], coordinate[1], files, ctx);
  }
  return injectFilesToTarget(tabId, frameId, { ref, selector }, files, ctx);
}

export async function handleUploadImage(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const imageId = typeof args.imageId === "string" ? args.imageId.trim() : "";
  const filePath = typeof args.filePath === "string" ? args.filePath.trim() : "";
  const ref = typeof args.ref === "string" ? args.ref.trim() : "";
  const selector = typeof args.selector === "string" ? args.selector.trim() : "";
  const coordinate =
    Array.isArray(args.coordinate) && args.coordinate.length === 2
      ? ([Number(args.coordinate[0]), Number(args.coordinate[1])] as [number, number])
      : undefined;

  if (!imageId && !filePath) {
    return {
      success: false,
      error: "Provide either 'imageId' or 'filePath'.",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;

  if (filePath) {
    if (ref) await ctx.tabs.ensureA11yScript(tabId, frameId);
    if (!ref && !selector && coordinate) {
      await ctx.indicators.moveCursor(tabId, coordinate[0], coordinate[1], {
        pressed: true,
        label: "Drop file"
      });
      await ctx.cdp.dispatchFileDrop(tabId, coordinate[0], coordinate[1], [filePath]);
      return {
        success: true,
        output: `Dropped local image '${filePath}' via CDP at (${coordinate[0]}, ${coordinate[1]}).`,
        data: { method: "cdp_dispatchDragEvent", filePath, coordinate }
      };
    }
    return uploadPathsToTarget(tabId, frameId, { ref, selector }, [filePath], ctx);
  }

  const entry = ctx.images.get(imageId);
  if (!entry) {
    return {
      success: false,
      error: `Image '${imageId}' not found in store. Take a screenshot first.`,
      errorCode: "element_not_found"
    };
  }

  const filename =
    typeof args.filename === "string" && args.filename.trim()
      ? args.filename.trim()
      : `browsme-${imageId}.${entry.format}`;
  const mimeType = `image/${entry.format}`;
  const payload: FilePayload = { name: filename, data: entry.base64, mimeType };

  if (ref || selector) {
    if (ref) await ctx.tabs.ensureA11yScript(tabId, frameId);
    return injectFilesToTarget(tabId, frameId, { ref, selector }, [payload], ctx);
  }

  if (coordinate) {
    return dragDropFilesToCoordinate(tabId, coordinate[0], coordinate[1], [payload], ctx);
  }

  return injectFilesToTarget(tabId, frameId, {}, [payload], ctx);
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
