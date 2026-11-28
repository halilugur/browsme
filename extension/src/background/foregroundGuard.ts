import type { BrowsmeSettings, TabInfo } from "@browsme/shared";
import type { TabManager } from "./tabs.js";

export interface ClickInterceptionHandle {
  active: boolean;
  tabId: number;
  windowId: number;
  tabIndex: number;
}

export async function startClickInterception(
  tabId: number
): Promise<ClickInterceptionHandle | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) return null;

    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const w = window as unknown as {
          __browsmeOrigOpen?: typeof window.open;
          __browsmeQueuedPopups?: string[];
          __browsmePopupClickListener?: (e: MouseEvent) => void;
        };
        if (w.__browsmeOrigOpen) return;
        w.__browsmeQueuedPopups = [];
        w.__browsmeOrigOpen = window.open;
        window.open = function (url?: string | URL, target?: string) {
          if (url && (!target || target === "_blank")) {
            w.__browsmeQueuedPopups?.push(new URL(String(url), location.href).href);
            return null;
          }
          return w.__browsmeOrigOpen!.apply(window, arguments as unknown as Parameters<typeof window.open>);
        };
        w.__browsmePopupClickListener = (e: MouseEvent) => {
          const el = e.target as Element | null;
          const anchor = el?.closest?.("a[href]") as HTMLAnchorElement | null;
          if (anchor && anchor.target === "_blank" && anchor.href) {
            e.preventDefault();
            w.__browsmeQueuedPopups?.push(anchor.href);
          }
        };
        document.addEventListener("click", w.__browsmePopupClickListener, false);
      }
    });

    return {
      active: true,
      tabId,
      windowId: tab.windowId,
      tabIndex: tab.index
    };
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
          __browsmeOrigOpen?: typeof window.open;
          __browsmeQueuedPopups?: string[];
          __browsmePopupClickListener?: (e: MouseEvent) => void;
        };
        const urls = [...(w.__browsmeQueuedPopups ?? [])];
        if (w.__browsmeOrigOpen) {
          window.open = w.__browsmeOrigOpen;
          delete w.__browsmeOrigOpen;
        }
        if (w.__browsmePopupClickListener) {
          document.removeEventListener("click", w.__browsmePopupClickListener, false);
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

export async function abortClickInterception(
  handle: ClickInterceptionHandle | null
): Promise<void> {
  if (!handle?.active) return;
  await drainAndRestore(handle.tabId);
}

export async function finishClickInterception(
  handle: ClickInterceptionHandle | null,
  settings: BrowsmeSettings,
  tabs: TabManager
): Promise<TabInfo[]> {
  if (!handle?.active) return [];
  const rawUrls = await drainAndRestore(handle.tabId);
  const urls = Array.from(new Set(rawUrls))
    .filter((u) => /^https?:/i.test(u))
    .slice(0, 3);
  if (urls.length === 0) return [];

  let isMinimized = false;
  try {
    const win = await chrome.windows.get(handle.windowId);
    isMinimized = win?.state === "minimized";
  } catch {
    // Ignore
  }

  const created: TabInfo[] = [];
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i]!;
    const active = !isMinimized && i === 0;
    try {
      const info = await tabs.createTab(settings, {
        url,
        active,
        windowId: handle.windowId,
        group: settings.autoGroupNewTabs || settings.accessScope === "tab_group"
      });
      created.push(info);
    } catch {
      // Best-effort popup creation
    }
  }
  return created;
}
