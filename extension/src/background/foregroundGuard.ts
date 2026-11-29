import type { BrowsmeSettings, TabInfo } from "@browsme/shared";
import type { TabManager } from "./tabs.js";

/**
 * Keeps agent clicks from stealing the user's focus when a page opens new tabs.
 *
 * - `<a target="_blank">` clicks are turned into background tabs before they
 *   open (no flicker). Anchors never need a return value, so this is safe.
 * - `window.open()` is NOT overridden any more: returning `null` broke sites that
 *   use the returned window (OAuth popups, `w.location = ...`, `postMessage`).
 *   The popup opens natively; afterwards we restore the previously active tab
 *   and the previously focused window, so the user's view is unchanged.
 */
export interface ClickInterceptionHandle {
  active: boolean;
  tabId: number;
  windowId: number;
  tabIndex: number;
  previousActiveByWindow: Map<number, number>;
  previousFocusedWindowId?: number;
  createdTabIds: Set<number>;
  startedAt: number;
  /** URLs the page opened (CDP Page.windowOpen); openerTabId is unreliable for background tabs. */
  getOpenedUrls?: (sinceMs: number) => string[];
  onCreated?: (tab: chrome.tabs.Tab) => void;
}

// The click already waited ~200ms inside the file-chooser guard.
const POPUP_SETTLE_MS = 150;

export async function startClickInterception(
  tabId: number,
  getOpenedUrls?: (sinceMs: number) => string[]
): Promise<ClickInterceptionHandle | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) return null;

    const previousActiveByWindow = new Map<number, number>();
    try {
      const actives = await chrome.tabs.query({ active: true });
      for (const t of actives ?? []) {
        if (t.id !== undefined && t.windowId !== undefined) {
          previousActiveByWindow.set(t.windowId, t.id);
        }
      }
    } catch {
      // Ignore
    }

    let previousFocusedWindowId: number | undefined;
    try {
      const win = await chrome.windows?.getLastFocused?.();
      if (win?.focused && win.id !== undefined) previousFocusedWindowId = win.id;
    } catch {
      // Ignore
    }

    const handle: ClickInterceptionHandle = {
      active: true,
      tabId,
      windowId: tab.windowId,
      tabIndex: tab.index,
      previousActiveByWindow,
      previousFocusedWindowId,
      createdTabIds: new Set(),
      startedAt: Date.now(),
      getOpenedUrls
    };
    // Collect every tab created during the click; attribution happens in finish
    // (Chrome reports the *active* tab as opener when a background tab opens one).
    handle.onCreated = (created) => {
      if (created.id !== undefined && created.id !== tabId) handle.createdTabIds.add(created.id);
    };
    chrome.tabs.onCreated?.addListener?.(handle.onCreated);

    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const w = window as unknown as {
          __browsmeQueuedPopups?: string[];
          __browsmePopupClickListener?: (e: MouseEvent) => void;
        };
        if (w.__browsmePopupClickListener) return;
        w.__browsmeQueuedPopups = [];
        w.__browsmePopupClickListener = (e: MouseEvent) => {
          if (e.defaultPrevented) return;
          const el = e.target as Element | null;
          const anchor = el?.closest?.("a[href]") as HTMLAnchorElement | null;
          if (anchor && anchor.target === "_blank" && anchor.href && !anchor.hasAttribute("download")) {
            e.preventDefault();
            w.__browsmeQueuedPopups?.push(anchor.href);
          }
        };
        // Bubble phase on window: page handlers run first and may cancel/replace
        // the navigation themselves.
        window.addEventListener("click", w.__browsmePopupClickListener, false);
      }
    });

    return handle;
  } catch {
    return null;
  }
}

async function drainAndRestore(tabId: number): Promise<string[]> {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const w = window as unknown as {
          __browsmeQueuedPopups?: string[];
          __browsmePopupClickListener?: (e: MouseEvent) => void;
        };
        const urls = [...(w.__browsmeQueuedPopups ?? [])];
        if (w.__browsmePopupClickListener) {
          window.removeEventListener("click", w.__browsmePopupClickListener, false);
          delete w.__browsmePopupClickListener;
        }
        delete w.__browsmeQueuedPopups;
        return urls;
      }
    });
    return Array.isArray(res[0]?.result) ? (res[0]!.result as string[]) : [];
  } catch {
    return [];
  }
}

function stopListening(handle: ClickInterceptionHandle): void {
  if (handle.onCreated) {
    chrome.tabs.onCreated?.removeListener?.(handle.onCreated);
    handle.onCreated = undefined;
  }
}

export async function abortClickInterception(
  handle: ClickInterceptionHandle | null
): Promise<void> {
  if (!handle?.active) return;
  handle.active = false;
  stopListening(handle);
  await drainAndRestore(handle.tabId);
}

/** Put the user's view back after a page opened a tab/popup by itself. */
async function restoreUserFocus(handle: ClickInterceptionHandle, created: chrome.tabs.Tab[]): Promise<void> {
  for (const t of created) {
    if (!t.active || t.windowId === undefined) continue;
    const prev = handle.previousActiveByWindow.get(t.windowId);
    if (prev !== undefined && prev !== t.id) {
      await chrome.tabs.update(prev, { active: true }).catch(() => {});
    }
  }
  if (handle.previousFocusedWindowId !== undefined) {
    try {
      const focused = await chrome.windows.getLastFocused();
      if (focused?.id !== undefined && focused.id !== handle.previousFocusedWindowId) {
        await chrome.windows.update(handle.previousFocusedWindowId, { focused: true });
      }
    } catch {
      // Ignore
    }
  }
}

export async function finishClickInterception(
  handle: ClickInterceptionHandle | null,
  settings: BrowsmeSettings,
  tabs: TabManager
): Promise<TabInfo[]> {
  if (!handle?.active) return [];
  handle.active = false;
  const rawUrls = await drainAndRestore(handle.tabId);

  // Give window.open()/target=<name> popups a moment to be created.
  if (handle.onCreated) {
    await new Promise((r) => setTimeout(r, POPUP_SETTLE_MS));
  }
  stopListening(handle);

  const opened: TabInfo[] = [];
  const nativeCreated: chrome.tabs.Tab[] = [];
  const openedUrls = new Set(handle.getOpenedUrls?.(handle.startedAt) ?? []);
  for (const id of handle.createdTabIds) {
    try {
      const t = await chrome.tabs.get(id);
      if (t?.id === undefined) continue;
      const url = t.url || (t as chrome.tabs.Tab & { pendingUrl?: string }).pendingUrl || "";
      if (t.openerTabId !== handle.tabId && !openedUrls.has(url)) continue;
      nativeCreated.push(t);
      tabs.markAgentCreated(t.id);
      if (settings.autoGroupNewTabs || settings.accessScope === "tab_group") {
        await tabs.ensureTabInManagedGroup(t.id, settings).catch(() => {});
      }
    } catch {
      // Tab closed already
    }
  }
  await restoreUserFocus(handle, nativeCreated);
  for (const t of nativeCreated) {
    try {
      opened.push(await tabs.getTabInfo(t.id!));
    } catch {
      // Ignore
    }
  }

  const urls = Array.from(new Set(rawUrls))
    .filter((u) => /^https?:/i.test(u))
    .slice(0, 3);
  for (const url of urls) {
    try {
      const info = await tabs.createTab(settings, {
        url,
        active: false,
        windowId: handle.windowId,
        group: settings.autoGroupNewTabs || settings.accessScope === "tab_group"
      });
      tabs.markAgentCreated(info.id);
      opened.push(info);
    } catch {
      // Best-effort popup creation
    }
  }
  return opened;
}
