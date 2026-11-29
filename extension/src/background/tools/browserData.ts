import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

export async function handleCookiesManage(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "get");
  const settings = ctx.permissions.getSettings();

  let targetUrl = typeof args.url === "string" && args.url.trim() ? args.url.trim() : undefined;
  if (!targetUrl && !args.domain) {
    try {
      const tab = await ctx.tabs.resolveTabId(
        typeof args.tabId === "number" ? args.tabId : undefined,
        settings
      );
      if (tab.url?.startsWith("http")) targetUrl = tab.url;
    } catch {
      // Ignore if no HTTP tab is active
    }
  }

  if (action === "get") {
    const query: chrome.cookies.GetAllDetails = {};
    if (targetUrl) query.url = targetUrl;
    if (typeof args.domain === "string" && args.domain.trim()) query.domain = args.domain.trim();
    if (typeof args.name === "string" && args.name.trim()) query.name = args.name.trim();

    const cookies = await chrome.cookies.getAll(query);
    return {
      success: true,
      output: `Found ${cookies.length} cookie(s).`,
      data: { count: cookies.length, cookies }
    };
  }

  if (action === "set") {
    if (!targetUrl || typeof args.name !== "string" || typeof args.value !== "string") {
      return {
        success: false,
        error: "'url', 'name', and 'value' are required to set a cookie.",
        errorCode: "invalid_arguments"
      };
    }
    const details: chrome.cookies.SetDetails = {
      url: targetUrl,
      name: args.name,
      value: args.value,
      path: typeof args.path === "string" ? args.path : "/"
    };
    if (typeof args.domain === "string" && args.domain) details.domain = args.domain;
    if (typeof args.secure === "boolean") details.secure = args.secure;
    if (typeof args.httpOnly === "boolean") details.httpOnly = args.httpOnly;
    if (typeof args.sameSite === "string") {
      details.sameSite = args.sameSite as chrome.cookies.SameSiteStatus;
    }
    if (typeof args.expirationDate === "number") {
      details.expirationDate = args.expirationDate;
    }

    const cookie = await chrome.cookies.set(details);
    return {
      success: true,
      output: `Set cookie '${args.name}' on ${targetUrl}.`,
      data: cookie
    };
  }

  if (action === "remove") {
    if (!targetUrl || typeof args.name !== "string") {
      return {
        success: false,
        error: "'url' and 'name' are required to remove a cookie.",
        errorCode: "invalid_arguments"
      };
    }
    const removed = await chrome.cookies.remove({
      url: targetUrl,
      name: args.name
    });
    return {
      success: true,
      output: removed
        ? `Removed cookie '${args.name}'.`
        : `Cookie '${args.name}' was not found on ${targetUrl}.`,
      data: removed
    };
  }

  return {
    success: false,
    error: `Unknown cookies_manage action '${action}'.`,
    errorCode: "invalid_arguments"
  };
}

export async function handleStorageManage(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const storageArea = args.storage === "session" ? "session" : "local";
  const action = String(args.action || "get_all");
  const key = typeof args.key === "string" ? args.key : undefined;
  const value = typeof args.value === "string" ? args.value : undefined;

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;

  const res = await chrome.scripting.executeScript({
    target: { tabId: tab.id!, frameIds: [frameId] },
    func: (
      area: "local" | "session",
      act: string,
      k: string | null,
      v: string | null
    ) => {
      const store = area === "session" ? window.sessionStorage : window.localStorage;
      if (act === "get") {
        if (!k) return { ok: false, error: "'key' is required for get." };
        return { ok: true, value: store.getItem(k) };
      }
      if (act === "get_all") {
        const items: Record<string, string | null> = {};
        for (let i = 0; i < store.length; i++) {
          const itemKey = store.key(i);
          if (itemKey !== null) items[itemKey] = store.getItem(itemKey);
        }
        return { ok: true, items };
      }
      if (act === "set") {
        if (!k || v === null) return { ok: false, error: "'key' and 'value' are required for set." };
        store.setItem(k, v);
        return { ok: true, key: k };
      }
      if (act === "remove") {
        if (!k) return { ok: false, error: "'key' is required for remove." };
        store.removeItem(k);
        return { ok: true, key: k };
      }
      if (act === "clear") {
        store.clear();
        return { ok: true };
      }
      return { ok: false, error: `Unknown storage action '${act}'.` };
    },
    args: [storageArea, action, key ?? null, value ?? null]
  });

  const out = res[0]?.result as Record<string, unknown> | undefined;
  if (!out?.ok) {
    return {
      success: false,
      error: String(out?.error || "Storage operation failed."),
      errorCode: "tool_execution_failed"
    };
  }

  return {
    success: true,
    output: JSON.stringify(out, null, 2),
    data: out
  };
}

async function waitForDownload(
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<ToolResult> {
  const timeoutMs = Math.max(500, Math.min(600_000, Number(args.timeoutMs ?? 60_000)));
  let id = typeof args.downloadId === "number" ? args.downloadId : undefined;
  if (id === undefined) {
    const [latest] = await chrome.downloads.search({ limit: 1, orderBy: ["-startTime"] });
    if (!latest) {
      return { success: false, error: "No downloads found to wait for.", errorCode: "element_not_found" };
    }
    id = latest.id;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (signal?.aborted) return { success: false, error: "Wait aborted by user.", errorCode: "aborted" };
    const [item] = await chrome.downloads.search({ id });
    if (!item) return { success: false, error: `Download ${id} not found.`, errorCode: "element_not_found" };
    const summary = {
      id: item.id,
      filename: item.filename,
      url: item.url,
      state: item.state,
      bytesReceived: item.bytesReceived,
      totalBytes: item.totalBytes,
      error: item.error
    };
    if (item.state === "complete") {
      return { success: true, output: `Download ${id} complete: ${item.filename}`, data: summary };
    }
    if (item.state === "interrupted") {
      return {
        success: false,
        error: `Download ${id} interrupted (${item.error ?? "unknown"}).`,
        errorCode: "tool_execution_failed",
        data: summary
      };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return {
    success: false,
    error: `Download ${id} did not finish within ${timeoutMs}ms.`,
    errorCode: "tool_execution_failed"
  };
}

export async function handleClipboard(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "");
  if (action === "write") {
    if (typeof args.text !== "string") {
      return { success: false, error: "'text' is required for write.", errorCode: "invalid_arguments" };
    }
    await ctx.offscreen.clipboard("write", args.text);
    return { success: true, output: `Copied ${args.text.length} character(s) to the clipboard.` };
  }
  if (action === "read") {
    const text = await ctx.offscreen.clipboard("read");
    return { success: true, output: text, data: { text, length: text.length } };
  }
  return { success: false, error: `Unknown clipboard action '${action}'.`, errorCode: "invalid_arguments" };
}

export async function handleDownloadsManage(
  args: Record<string, unknown>,
  ctx?: ToolContext
): Promise<ToolResult> {
  const signal = ctx?.signal;
  const action = String(args.action || "list");

  if (action === "list") {
    const limit = typeof args.limit === "number" ? Math.max(1, Math.min(100, args.limit)) : 20;
    const query: chrome.downloads.DownloadQuery = {
      limit,
      orderBy: ["-startTime"]
    };
    if (typeof args.query === "string" && args.query.trim()) {
      query.query = [args.query.trim()];
    }
    const items = await chrome.downloads.search(query);
    return {
      success: true,
      output: `Found ${items.length} download(s).`,
      data: {
        count: items.length,
        downloads: items.map((d) => ({
          id: d.id,
          filename: d.filename,
          url: d.url,
          state: d.state,
          bytesReceived: d.bytesReceived,
          totalBytes: d.totalBytes,
          startTime: d.startTime
        }))
      }
    };
  }

  if (action === "download") {
    if (typeof args.url !== "string" || !args.url.trim()) {
      return {
        success: false,
        error: "'url' is required for download.",
        errorCode: "invalid_arguments"
      };
    }
    const id = await chrome.downloads.download({
      url: args.url.trim(),
      filename: typeof args.filename === "string" ? args.filename.trim() : undefined,
      saveAs: false
    });
    return {
      success: true,
      output: `Started download (id: ${id}).`,
      data: { downloadId: id }
    };
  }

  if (action === "wait") {
    return waitForDownload(args, signal);
  }

  const downloadId = Number(args.downloadId);
  if (!Number.isFinite(downloadId)) {
    return {
      success: false,
      error: "'downloadId' is required.",
      errorCode: "invalid_arguments"
    };
  }

  if (action === "cancel") {
    await chrome.downloads.cancel(downloadId);
    return { success: true, output: `Cancelled download ${downloadId}.` };
  }
  if (action === "open") {
    await chrome.downloads.open(downloadId);
    return { success: true, output: `Opened download ${downloadId}.` };
  }
  if (action === "show") {
    chrome.downloads.show(downloadId);
    return { success: true, output: `Revealed download ${downloadId} in folder.` };
  }

  return {
    success: false,
    error: `Unknown downloads_manage action '${action}'.`,
    errorCode: "invalid_arguments"
  };
}

export async function handleHistorySearch(
  args: Record<string, unknown>
): Promise<ToolResult> {
  const query: chrome.history.HistoryQuery = {
    text: typeof args.text === "string" ? args.text : "",
    maxResults: typeof args.maxResults === "number" ? Math.max(1, Math.min(200, args.maxResults)) : 30
  };
  if (typeof args.startTime === "number") query.startTime = args.startTime;
  if (typeof args.endTime === "number") query.endTime = args.endTime;

  const items = await chrome.history.search(query);
  const lines = items.map(
    (h) => `${h.title || "(untitled)"} — ${h.url} (visits=${h.visitCount ?? 0})`
  );

  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No matching history entries.",
    data: { count: items.length, items }
  };
}

export async function handleBookmarksManage(
  args: Record<string, unknown>
): Promise<ToolResult> {
  const action = String(args.action || "search");

  if (action === "search") {
    const q = typeof args.query === "string" ? args.query : "";
    const results = q ? await chrome.bookmarks.search(q) : await chrome.bookmarks.getRecent(30);
    return {
      success: true,
      output: `Found ${results.length} bookmark(s).`,
      data: { count: results.length, bookmarks: results }
    };
  }

  if (action === "list") {
    const parentId = typeof args.parentId === "string" ? args.parentId : undefined;
    const nodes = parentId
      ? await chrome.bookmarks.getChildren(parentId)
      : await chrome.bookmarks.getTree();
    return {
      success: true,
      output: `Loaded bookmark tree/children.`,
      data: { nodes }
    };
  }

  if (action === "create") {
    if (typeof args.title !== "string" || !args.title.trim()) {
      return {
        success: false,
        error: "'title' is required to create a bookmark.",
        errorCode: "invalid_arguments"
      };
    }
    const created = await chrome.bookmarks.create({
      parentId: typeof args.parentId === "string" ? args.parentId : undefined,
      title: args.title.trim(),
      url: typeof args.url === "string" ? args.url.trim() : undefined
    });
    return {
      success: true,
      output: `Created bookmark '${created.title}' (id: ${created.id}).`,
      data: created
    };
  }

  if (action === "remove") {
    if (typeof args.id !== "string" || !args.id.trim()) {
      return {
        success: false,
        error: "'id' is required to remove a bookmark.",
        errorCode: "invalid_arguments"
      };
    }
    await chrome.bookmarks.removeTree(args.id.trim());
    return {
      success: true,
      output: `Removed bookmark '${args.id}'.`
    };
  }

  return {
    success: false,
    error: `Unknown bookmarks_manage action '${action}'.`,
    errorCode: "invalid_arguments"
  };
}
