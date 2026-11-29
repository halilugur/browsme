import type { ToolResult } from "@browsme/shared";
import { NoAgentTabError } from "../tabs.js";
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
  const lowerUrl = rawUrl.toLowerCase();
  const isHistoryNav = lowerUrl === "back" || lowerUrl === "forward" || lowerUrl === "reload";
  let tab: chrome.tabs.Tab;
  let createdTab = false;
  try {
    tab = await ctx.tabs.resolveTabId(typeof args.tabId === "number" ? args.tabId : undefined, settings);
  } catch (err) {
    if (!(err instanceof NoAgentTabError) || isHistoryNav) throw err;
    // First navigation of an agent session: open its own tab (in the session's
    // tab group) instead of navigating away from a page the user is on.
    const info = await ctx.tabs.createTab(settings, { url: "about:blank", active: false });
    ctx.tabs.markAgentCreated(info.id);
    tab = await chrome.tabs.get(info.id);
    createdTab = true;
  }

  // An agent goes somewhere new in *its own* tab group. Pointing navigate at one
  // of the user's tabs would take the user's page away, so the destination opens
  // in a fresh tab of the session's group instead (reading/acting on user tabs
  // stays allowed; allowUserTab:true when the user really asked to navigate it).
  let redirectedFromTabId: number | undefined;
  if (
    !createdTab &&
    !isHistoryNav &&
    typeof args.tabId === "number" &&
    args.allowUserTab !== true &&
    ctx.source !== "sidepanel" &&
    (settings.agentTabPolicy ?? "own_tabs") === "own_tabs" &&
    !(await ctx.tabs.isAgentOwnedTab(tab, settings))
  ) {
    redirectedFromTabId = tab.id;
    const info = await ctx.tabs.createTab(settings, { url: "about:blank", active: false });
    ctx.tabs.markAgentCreated(info.id);
    tab = await chrome.tabs.get(info.id);
    createdTab = true;
  }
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
    output: `${
      redirectedFromTabId !== undefined
        ? `Tab ${redirectedFromTabId} is the user's tab, so the page was opened in your own tab ${tabId} (group '${ctx.tabs.groupTitleFor(settings, ctx.session)}') instead; keep using tab ${tabId}. Navigated`
        : createdTab
          ? `Opened tab ${tabId} in the '${ctx.tabs.groupTitleFor(settings, ctx.session)}' group and navigated`
          : `Navigated tab ${tabId}`
    } to ${updated.url || rawUrl}.${beforeunloadOutcome ? ` (beforeunload ${beforeunloadOutcome.action})` : ""}`,
    data: {
      tabId,
      url: updated.url,
      title: updated.title,
      status: updated.status,
      ...(createdTab ? { createdTab: true, groupTitle: ctx.tabs.groupTitleFor(settings, ctx.session) } : {}),
      ...(redirectedFromTabId !== undefined ? { redirectedFromTabId } : {}),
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
  const agentTabId = ctx.source === "sidepanel" ? undefined : ctx.tabs.getAgentCurrentTab();

  const groupTitles = new Map<number, string>();
  for (const gid of new Set(snapshot.tabs.map((t) => t.groupId).filter((g) => g >= 0))) {
    try {
      const g = await chrome.tabGroups.get(gid);
      if (g?.title) groupTitles.set(gid, g.title);
    } catch {
      // Ignore
    }
  }
  const ownGroup = ctx.tabs.groupTitleFor(settings, ctx.session);

  const lines = snapshot.tabs.map((t) => {
    const marks = [
      t.id === agentTabId ? "YOUR TAB" : "",
      t.id === snapshot.activeTabId ? "user-active" : ""
    ].filter(Boolean);
    const group = groupTitles.get(t.groupId);
    return `[${t.id}]${marks.length ? ` (${marks.join(", ")})` : ""}${group ? ` {group: ${group}}` : ""} ${t.title || "(untitled)"} — ${t.url}`;
  });
  if (ctx.source !== "sidepanel") {
    lines.unshift(
      agentTabId !== undefined
        ? `Your session tab: ${agentTabId} (group '${ownGroup}'). Other tabs belong to the user — only pass their tabId when the user asked you to work on them.`
        : `No tab of your own yet: call navigate {url} or tabs_create {url} (opens in the '${ownGroup}' group).`
    );
  }

  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No tabs found in current scope.",
    data: {
      accessScope: settings.accessScope,
      activeTabId: snapshot.activeTabId,
      ...(agentTabId !== undefined ? { agentTabId } : {}),
      sessionGroup: ownGroup,
      tabCount: snapshot.tabs.length,
      tabs: snapshot.tabs.map((t) => ({ ...t, ...(groupTitles.get(t.groupId) ? { groupTitle: groupTitles.get(t.groupId) } : {}) })),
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
    output: `Created tab ${tab.id}${tab.url ? ` (${tab.url})` : ""}${tab.groupId >= 0 ? ` in the '${ctx.tabs.groupTitleFor(settings, ctx.session)}' group` : ""}.`,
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
