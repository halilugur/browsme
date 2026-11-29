import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

function normalizeDestinationUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/**
 * Wait for the navigation that was *just started* to finish. Polling
 * `status === "complete"` right after `tabs.update` returns immediately for the
 * old document (status has not flipped to "loading" yet), so first wait briefly
 * for the load to begin, then for it to complete.
 */
async function waitForNavigationComplete(
  tabId: number,
  previousUrl: string | undefined,
  signal: AbortSignal,
  timeoutMs = 15_000
): Promise<void> {
  const start = Date.now();
  const startGraceMs = 1500;
  let sawLoading = false;
  while (Date.now() - start < timeoutMs) {
    if (signal.aborted) return;
    const t = await chrome.tabs.get(tabId);
    if (t.status === "loading") sawLoading = true;
    if (t.status === "complete") {
      const urlChanged = previousUrl !== undefined && t.url !== undefined && t.url !== previousUrl;
      if (sawLoading || urlChanged || Date.now() - start >= startGraceMs) return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

export async function handleNavigate(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
  if (!rawUrl) {
    return {
      success: false,
      error: "'url' is required.",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const wait = args.waitUntilLoad !== false;
  const beforeunloadPolicy =
    args.beforeunloadPolicy === "dismiss" ? "dismiss" : "accept";
  await ctx.cdp.attach(tabId).catch(() => {});
  ctx.cdp.setBeforeunloadPolicy(tabId, beforeunloadPolicy);

  const previousUrl = tab.url;
  const lower = rawUrl.toLowerCase();
  if (lower === "back") {
    await chrome.tabs.goBack(tabId);
  } else if (lower === "forward") {
    await chrome.tabs.goForward(tabId);
  } else if (lower === "reload") {
    await chrome.tabs.reload(tabId);
  } else {
    const dest = normalizeDestinationUrl(rawUrl);
    await chrome.tabs.update(tabId, { url: dest });
  }

  if (wait) {
    await waitForNavigationComplete(tabId, previousUrl, ctx.signal).catch(() => {});
  }
  // The policy only applies to this agent navigation; never leave it armed for
  // later user-initiated navigations.
  ctx.cdp.clearBeforeunloadPolicy(tabId);

  if (ctx.indicators.isTabActive(tabId)) {
    await ctx.indicators.syncTabOnLoad(tabId);
  }

  const beforeunloadOutcome = ctx.cdp.consumeBeforeunloadOutcome(tabId);
  const updated = await chrome.tabs.get(tabId);
  return {
    success: true,
    output: `Navigated tab ${tabId} to ${updated.url || rawUrl}.${beforeunloadOutcome ? ` (beforeunload ${beforeunloadOutcome.action})` : ""}`,
    data: {
      tabId,
      url: updated.url,
      title: updated.title,
      status: updated.status,
      ...(beforeunloadOutcome ? { beforeunloadOutcome } : {})
    }
  };
}

export async function handleTabsContext(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const preferred = typeof args.tabId === "number" ? args.tabId : undefined;
  const snapshot = await ctx.tabs.getContext(settings, preferred);
  const includeWindows = args.includeWindows !== false;

  const lines = snapshot.tabs.map(
    (t) =>
      `${t.id === snapshot.activeTabId ? "*" : " "} [${t.id}] (win=${t.windowId}, grp=${t.groupId}) ${t.title || "(untitled)"} — ${t.url}`
  );

  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No tabs found in current scope.",
    data: {
      accessScope: settings.accessScope,
      activeTabId: snapshot.activeTabId,
      tabCount: snapshot.tabs.length,
      tabs: snapshot.tabs,
      ...(includeWindows ? { windows: snapshot.windows } : {})
    }
  };
}

export async function handleTabsCreate(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const url =
    typeof args.url === "string" && args.url.trim()
      ? normalizeDestinationUrl(args.url)
      : undefined;

  const tab = await ctx.tabs.createTab(settings, {
    url,
    active: args.active === true,
    windowId: typeof args.windowId === "number" ? args.windowId : undefined,
    group: typeof args.group === "boolean" ? args.group : undefined
  });

  if (ctx.source !== "sidepanel") {
    ctx.tabs.markAgentCreated(tab.id);
  }

  return {
    success: true,
    output: `Created tab ${tab.id}${tab.url ? ` (${tab.url})` : ""}.`,
    data: tab
  };
}

export async function handleTabsClose(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const explicitIds = new Set<number>();
  if (typeof args.tabId === "number") explicitIds.add(args.tabId);
  if (Array.isArray(args.tabIds)) {
    for (const id of args.tabIds) {
      if (typeof id === "number") explicitIds.add(id);
    }
  }

  let closedAgentIds: number[] = [];
  if (args.closeAgentTabs === true) {
    closedAgentIds = await ctx.tabs.closeAgentCreatedTabs({ skipAudible: true });
    for (const id of closedAgentIds) {
      explicitIds.delete(id);
    }
  }

  if (explicitIds.size === 0 && closedAgentIds.length === 0) {
    if (args.closeAgentTabs === true) {
      return {
        success: true,
        output: "No agent-created tabs to close.",
        data: { closedTabIds: [] }
      };
    }
    return {
      success: false,
      error: "Provide 'tabId', 'tabIds', or 'closeAgentTabs: true' to close.",
      errorCode: "invalid_arguments"
    };
  }

  const remaining = Array.from(explicitIds);
  if (remaining.length > 0) {
    await ctx.tabs.closeTabs(remaining);
  }
  const allClosed = [...closedAgentIds, ...remaining];
  return {
    success: true,
    output: `Closed tab(s): ${allClosed.join(", ")}.`,
    data: { closedTabIds: allClosed }
  };
}

export async function handleTabsActivate(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const tabId = Number(args.tabId);
  if (!Number.isFinite(tabId)) {
    return {
      success: false,
      error: "'tabId' is required.",
      errorCode: "invalid_arguments"
    };
  }
  const bringToFront =
    args.bringToFront === true ||
    (args.bringToFront === undefined && ctx.source === "sidepanel");

  if (!bringToFront) {
    const tab = await ctx.tabs.getTabInfo(tabId);
    ctx.tabs.setAgentCurrentTab(tabId);
    return {
      success: true,
      output: `Selected tab ${tab.id} as the agent's current tab (not brought to front).`,
      data: tab
    };
  }

  const focusWindow =
    args.focusWindow === true ||
    (args.focusWindow === undefined && ctx.source === "sidepanel");
  const tab = await ctx.tabs.activateTab(tabId, { focusWindow });
  return {
    success: true,
    output: `Activated tab ${tab.id} (${tab.title || tab.url}).`,
    data: tab
  };
}

export async function handleTabsGroup(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const tabIds = Array.isArray(args.tabIds)
    ? args.tabIds.filter((n): n is number => typeof n === "number")
    : [];
  if (tabIds.length === 0) {
    return {
      success: false,
      error: "'tabIds' must be a non-empty array of tab IDs.",
      errorCode: "invalid_arguments"
    };
  }

  const groupId = await ctx.tabs.groupTabs(tabIds, {
    title: typeof args.title === "string" ? args.title : undefined,
    color: typeof args.color === "string" ? (args.color as chrome.tabGroups.ColorEnum) : undefined,
    ungroup: Boolean(args.ungroup)
  });

  return {
    success: true,
    output: args.ungroup
      ? `Ungrouped tab(s): ${tabIds.join(", ")}.`
      : `Grouped tab(s) ${tabIds.join(", ")} into group ${groupId}.`,
    data: { groupId, tabIds }
  };
}

export async function handleResizeWindow(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );

  const win = await ctx.tabs.resizeWindow(tab.id!, {
    width: typeof args.width === "number" ? args.width : undefined,
    height: typeof args.height === "number" ? args.height : undefined,
    state: typeof args.state === "string" ? (args.state as chrome.windows.windowStateEnum) : undefined
  });

  return {
    success: true,
    output: `Window ${win.id} updated (${win.width}x${win.height}, state=${win.state}).`,
    data: win
  };
}

export async function handleListFrames(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const frames = await ctx.tabs.listFrames(tab.id!);
  const lines = frames.map(
    (f) => `[frameId=${f.frameId}, parent=${f.parentFrameId}] ${f.url}`
  );
  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No frames reported.",
    data: { tabId: tab.id, frames }
  };
}
