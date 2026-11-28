import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

export async function handleReadConsoleMessages(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  await ctx.cdp.attach(tabId);

  const clear = Boolean(args.clear);
  const onlyErrors = Boolean(args.onlyErrors);
  const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, args.limit)) : 100;
  const pattern = typeof args.pattern === "string" ? args.pattern : undefined;

  let items = ctx.cdp.getConsoleMessages(tabId, clear);
  if (onlyErrors) {
    items = items.filter((m) => m.type === "error" || m.type === "exception");
  }
  if (pattern) {
    let re: RegExp | null = null;
    try {
      re = new RegExp(pattern, "i");
    } catch {
      re = null;
    }
    items = items.filter((m) =>
      re ? re.test(m.text) : m.text.toLowerCase().includes(pattern.toLowerCase())
    );
  }

  const sliced = items.slice(-limit);
  const lines = sliced.map(
    (m) =>
      `[${new Date(m.timestamp).toISOString()}] (${m.type}) ${m.text}${m.url ? ` — ${m.url}:${m.lineNumber ?? 0}` : ""}`
  );

  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No matching console messages captured.",
    data: { tabId, count: sliced.length, messages: sliced }
  };
}

export async function handleReadNetworkRequests(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  await ctx.cdp.attach(tabId);

  const clear = Boolean(args.clear);
  const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, args.limit)) : 100;
  const urlPattern = typeof args.urlPattern === "string" ? args.urlPattern.toLowerCase() : undefined;

  let items = ctx.cdp.getNetworkRequests(tabId, clear);
  if (urlPattern) {
    items = items.filter((r) => r.url.toLowerCase().includes(urlPattern));
  }

  const sliced = items.slice(-limit);
  const lines = sliced.map(
    (r) =>
      `${r.method} ${r.status ?? (r.failure ? `ERR(${r.failure})` : "pending")} ${r.url}`
  );

  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No matching network requests captured.",
    data: { tabId, count: sliced.length, requests: sliced }
  };
}

export async function handleDialog(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "get");
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;

  if (action === "get") {
    const dialogs = ctx.cdp.getOpenDialogs(tabId);
    return {
      success: true,
      output: dialogs.length
        ? `Open ${dialogs[0]!.type} dialog: "${dialogs[0]!.message}"`
        : "No open JavaScript dialog on this tab.",
      data: { tabId, dialog: dialogs[0] ?? null }
    };
  }

  if (action === "set_beforeunload_policy") {
    const policy = args.policy === "accept" ? "accept" : "dismiss";
    await ctx.cdp.attach(tabId);
    ctx.cdp.setBeforeunloadPolicy(tabId, policy);
    return {
      success: true,
      output: `Set beforeunload policy for tab ${tabId} to '${policy}'.`,
      data: { tabId, policy }
    };
  }

  const accept = action === "accept";
  const promptText = typeof args.promptText === "string" ? args.promptText : undefined;
  await ctx.cdp.handleDialog(tabId, accept, promptText);
  return {
    success: true,
    output: `Dialog ${accept ? "accepted" : "dismissed"} on tab ${tabId}.`
  };
}
