import type { BrowsmeSettings } from "@browsme/shared";

const BROWSME_FAVICON_DATA_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#090C10"/><path d="M17 44V20C17 17.8 18.8 16 21 16H43C45.2 16 47 17.8 47 20V29" stroke="#ECF6F9" stroke-width="4.5" stroke-linecap="round"/><path d="M17 31V43C17 45.2 18.8 47 21 47H28" stroke="#ECF6F9" stroke-width="4.5" stroke-linecap="round"/><path d="M31 28L50 36L41 39.5L37.5 48.5L31 28Z" fill="#00F0FF"/></svg>'
  );

export class IndicatorManager {
  private activeTabs = new Set<number>();
  private mainTabId: number | undefined;
  private staticGroupTabs = new Set<number>();
  private staticDismissed = false;
  private lastSettings: BrowsmeSettings | null = null;
  private lastBannerByTab = new Map<number, string | undefined>();

  private injectFailedAt = new Map<number, number>();

  /**
   * Tabs that were already open when the extension was installed/reloaded (or
   * pages that were restored from bfcache) have no content script, so the
   * overlay silently never appeared. Inject the indicator scripts on demand.
   */
  private async injectIndicatorScripts(tabId: number): Promise<boolean> {
    const lastFail = this.injectFailedAt.get(tabId);
    if (lastFail && Date.now() - lastFail < 10_000) return false;
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/cursor-motion.js", "content/visual-indicator.js"]
      });
      this.injectFailedAt.delete(tabId);
      return true;
    } catch {
      // chrome://, Web Store, PDF viewer, etc. cannot be scripted
      this.injectFailedAt.set(tabId, Date.now());
      return false;
    }
  }

  private async sendToTab(tabId: number, msg: Record<string, unknown>): Promise<void> {
    try {
      await chrome.tabs.sendMessage(tabId, msg);
      return;
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      const missingReceiver = /receiving end does not exist|could not establish connection/i.test(text);
      const wantsVisible =
        msg.type === "SHOW_AGENT_INDICATORS" ||
        msg.type === "SHOW_STATIC_INDICATOR" ||
        msg.type === "UPDATE_PHANTOM_CURSOR";
      if (!missingReceiver || !wantsVisible) return;
    }
    if (!(await this.injectIndicatorScripts(tabId))) return;
    try {
      if (msg.type === "UPDATE_PHANTOM_CURSOR" && this.lastSettings) {
        await chrome.tabs.sendMessage(tabId, this.buildShowMessage(this.lastSettings, tabId));
      }
      await chrome.tabs.sendMessage(tabId, msg);
    } catch {
      // Give up quietly; page may be navigating
    }
  }

  private buildShowMessage(settings: BrowsmeSettings, tabId: number): Record<string, unknown> {
    return {
      type: "SHOW_AGENT_INDICATORS",
      options: {
        showGlowBorder: settings.indicators.showGlowBorder,
        showStatusBanner: Boolean(settings.indicators.showStatusBanner),
        showPhantomCursor: settings.indicators.showPhantomCursor,
        showActionLabels: settings.indicators.showActionLabels,
        bannerText: this.lastBannerByTab.get(tabId),
        tabIcon: BROWSME_FAVICON_DATA_URL
      }
    };
  }

  getMainTabId(): number | undefined {
    return this.mainTabId;
  }

  isTabActive(tabId: number): boolean {
    return this.activeTabs.has(tabId);
  }

  isTabActiveOrInGroup(tabId: number): boolean {
    return this.activeTabs.has(tabId) || (!this.staticDismissed && this.staticGroupTabs.has(tabId));
  }

  hasActiveIndicators(): boolean {
    return this.activeTabs.size > 0 || this.staticGroupTabs.size > 0;
  }

  async show(tabId: number, settings: BrowsmeSettings, bannerText?: string): Promise<void> {
    this.activeTabs.add(tabId);
    this.mainTabId = tabId;
    this.staticDismissed = false;
    this.lastSettings = settings;
    this.lastBannerByTab.set(tabId, bannerText);
    await this.sendToTab(tabId, this.buildShowMessage(settings, tabId));

    // Show subtle static pill on sibling tabs in the same tab group
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.groupId !== undefined && tab.groupId >= 0) {
        const siblings = await chrome.tabs.query({ groupId: tab.groupId });
        for (const sib of siblings) {
          if (sib.id && sib.id !== tabId && !this.activeTabs.has(sib.id)) {
            this.staticGroupTabs.add(sib.id);
            if (!this.staticDismissed) {
              await this.sendToTab(sib.id, { type: "SHOW_STATIC_INDICATOR" });
            }
          }
        }
      }
    } catch {
      // Ignore tabGroup query issues
    }
  }

  async syncTabOnLoad(tabId: number): Promise<void> {
    if (this.activeTabs.has(tabId) && this.lastSettings) {
      await this.sendToTab(tabId, this.buildShowMessage(this.lastSettings, tabId));
      return;
    }
    if (!this.staticDismissed && this.staticGroupTabs.has(tabId)) {
      await this.sendToTab(tabId, { type: "SHOW_STATIC_INDICATOR" });
    }
  }

  async setPaused(paused: boolean): Promise<void> {
    await Promise.allSettled(
      Array.from(this.activeTabs).map((id) => this.sendToTab(id, { type: "SET_AGENT_PAUSED", paused }))
    );
  }

  async hide(tabId: number): Promise<void> {
    this.activeTabs.delete(tabId);
    this.lastBannerByTab.delete(tabId);
    await this.sendToTab(tabId, { type: "HIDE_AGENT_INDICATORS" });
  }

  async hideAll(): Promise<void> {
    const ids = Array.from(this.activeTabs);
    const staticIds = Array.from(this.staticGroupTabs);
    this.activeTabs.clear();
    this.staticGroupTabs.clear();
    this.lastBannerByTab.clear();
    this.lastSettings = null;
    this.mainTabId = undefined;
    await Promise.allSettled([
      ...ids.map((id) => this.sendToTab(id, { type: "HIDE_AGENT_INDICATORS" })),
      ...staticIds.map((id) => this.sendToTab(id, { type: "HIDE_STATIC_INDICATOR" }))
    ]);
  }

  async dismissStaticForGroup(): Promise<void> {
    this.staticDismissed = true;
    const staticIds = Array.from(this.staticGroupTabs);
    await Promise.allSettled(
      staticIds.map((id) => this.sendToTab(id, { type: "HIDE_STATIC_INDICATOR" }))
    );
  }

  async switchToMainTab(): Promise<void> {
    if (this.mainTabId === undefined) return;
    try {
      const tab = await chrome.tabs.update(this.mainTabId, { active: true });
      if (tab?.windowId !== undefined) {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
    } catch {
      // Ignore
    }
  }

  async hideForCapture(tabId: number, at?: { x: number; y: number }): Promise<void> {
    if (!this.activeTabs.has(tabId)) return;
    await this.sendToTab(tabId, { type: "HIDE_FOR_TOOL_USE", at });
  }

  async showAfterCapture(tabId: number): Promise<void> {
    if (!this.activeTabs.has(tabId)) return;
    await this.sendToTab(tabId, { type: "SHOW_AFTER_TOOL_USE" });
  }

  async dodgeForPointer(tabId: number, at: { x: number; y: number }): Promise<void> {
    if (!this.activeTabs.has(tabId)) return;
    await this.sendToTab(tabId, { type: "DODGE_BANNER_FOR_POINTER", at });
  }

  async moveCursor(
    tabId: number,
    x: number,
    y: number,
    options: { pressed?: boolean; label?: string } = {}
  ): Promise<void> {
    if (!this.activeTabs.has(tabId)) return;
    await this.sendToTab(tabId, {
      type: "UPDATE_PHANTOM_CURSOR",
      x,
      y,
      pressed: options.pressed,
      label: options.label
    });
  }
}
