import type { BrowsmeSettings, FrameInfo, TabInfo, WindowInfo } from "@browsme/shared";

const GROUP_COLORS: chrome.tabGroups.ColorEnum[] = [
  "blue",
  "green",
  "purple",
  "orange",
  "pink",
  "yellow",
  "red",
  "grey",
  "cyan"
] as chrome.tabGroups.ColorEnum[];

const TAB_STATE_KEY = "browsme_tab_state";

/** Raised when an agent call has no tab of its own and must not borrow the user's. */
export class NoAgentTabError extends Error {
  override name = "NoAgentTabError";
}

export class TabManager {
  /** group title -> groupId for the default "Browsme" group and every session group. */
  private groupIdByTitle = new Map<string, number>();
  private agentCreatedTabIds = new Set<number>();
  /**
   * "Current tab" per caller lane (source + session, e.g. "native:Claude Code · 3fa2")
   * so two agents, or an agent and the Side Panel, never silently retarget each
   * other. The Side Panel lane never records one: it always passes an explicit tab.
   */
  private agentCurrentTabByLane = new Map<string, number>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  setAgentCurrentTab(tabId: number, lane = "agent"): void {
    if (lane === "sidepanel") return;
    this.agentCurrentTabByLane.set(lane, tabId);
    this.schedulePersist();
  }

  getAgentCurrentTab(lane = "agent"): number | undefined {
    return this.agentCurrentTabByLane.get(lane);
  }

  private forgetTab(tabId: number): void {
    for (const [lane, id] of this.agentCurrentTabByLane) {
      if (id === tabId) this.agentCurrentTabByLane.delete(lane);
    }
    this.schedulePersist();
  }

  /**
   * MV3 service workers restart often; without this an agent would lose track
   * of its own tab (and, with the own-tabs policy, fail its next implicit call).
   */
  async restoreState(): Promise<void> {
    const area = chrome.storage?.session;
    if (!area?.get) return;
    try {
      const data = (await area.get(TAB_STATE_KEY))?.[TAB_STATE_KEY] as
        | { lanes?: Array<[string, number]>; created?: number[]; groups?: Array<[string, number]> }
        | undefined;
      for (const [lane, id] of data?.lanes ?? []) {
        if (!this.agentCurrentTabByLane.has(lane)) this.agentCurrentTabByLane.set(lane, id);
      }
      for (const id of data?.created ?? []) this.agentCreatedTabIds.add(id);
      for (const [title, id] of data?.groups ?? []) {
        if (!this.groupIdByTitle.has(title)) this.groupIdByTitle.set(title, id);
      }
    } catch {
      // storage.session unavailable
    }
  }

  private schedulePersist(): void {
    const area = chrome.storage?.session;
    if (!area?.set || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void area
        .set({
          [TAB_STATE_KEY]: {
            lanes: Array.from(this.agentCurrentTabByLane),
            created: Array.from(this.agentCreatedTabIds),
            groups: Array.from(this.groupIdByTitle)
          }
        })
        .catch(() => {});
    }, 0);
  }

  /** A view of this manager whose tab-targeting calls are bound to one lane / session. */
  forLane(lane: string, sessionLabel?: string): TabManager {
    return new Proxy(this, {
      get: (target, prop, receiver) => {
        if (prop === "resolveTabId") {
          return (id: number | undefined, settings: BrowsmeSettings) =>
            target.resolveTabId(id, settings, lane, sessionLabel);
        }
        if (prop === "setAgentCurrentTab") return (id: number) => target.setAgentCurrentTab(id, lane);
        if (prop === "getAgentCurrentTab") return () => target.getAgentCurrentTab(lane);
        if (prop === "createTab") {
          return (settings: BrowsmeSettings, options?: Parameters<TabManager["createTab"]>[1]) =>
            target.createTab(settings, options, lane, sessionLabel);
        }
        if (prop === "ensureTabInManagedGroup") {
          return (id: number, settings: BrowsmeSettings) =>
            target.ensureTabInManagedGroup(id, settings, sessionLabel);
        }
        if (prop === "activateTab") {
          return (id: number, options?: { focusWindow?: boolean }) => target.activateTab(id, options, lane);
        }
        if (prop === "sessionLabel") return sessionLabel;
        const v = Reflect.get(target, prop, receiver) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      }
    });
  }

  /** Session label bound by forLane() (undefined on the base manager). */
  readonly sessionLabel?: string;

  async getTabInfo(tabId: number): Promise<TabInfo> {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.id) throw new Error(`Tab ${tabId} not found.`);
    return this.mapTab(tab);
  }

  markAgentCreated(tabId: number): void {
    this.agentCreatedTabIds.add(tabId);
    this.schedulePersist();
  }

  isAgentCreated(tabId: number): boolean {
    return this.agentCreatedTabIds.has(tabId);
  }

  handleTabRemoved(tabId: number): void {
    this.agentCreatedTabIds.delete(tabId);
    this.forgetTab(tabId);
  }

  hasAgentCreatedTabs(): boolean {
    return this.agentCreatedTabIds.size > 0;
  }

  getAgentCreatedTabIds(): number[] {
    return Array.from(this.agentCreatedTabIds);
  }

  private mapTab(t: chrome.tabs.Tab): TabInfo {
    return {
      id: t.id ?? -1,
      windowId: t.windowId,
      groupId: t.groupId ?? -1,
      index: t.index,
      title: t.title ?? "",
      // A tab that is still loading reports its destination only in pendingUrl.
      url: t.url || (t as chrome.tabs.Tab & { pendingUrl?: string }).pendingUrl || "",
      active: t.active,
      pinned: t.pinned,
      audible: Boolean(t.audible),
      status: t.status,
      favIconUrl: t.favIconUrl
    };
  }

  async getContext(settings: BrowsmeSettings, preferredTabId?: number): Promise<{
    tabs: TabInfo[];
    windows: WindowInfo[];
    activeTabId?: number;
  }> {
    const allTabs = await chrome.tabs.query({});
    const allWindows = await chrome.windows.getAll({ populate: true });

    let filtered = allTabs;
    if (settings.accessScope === "tab_group") {
      const managed = await this.managedGroupIds(settings);
      filtered = allTabs.filter((t) => t.groupId !== undefined && managed.has(t.groupId));
    }

    const tabs = filtered.filter((t) => t.id !== undefined).map((t) => this.mapTab(t));
    const windows: WindowInfo[] = allWindows
      .filter((w) => w.id !== undefined)
      .map((w) => ({
        id: w.id!,
        focused: w.focused,
        state: w.state,
        width: w.width,
        height: w.height,
        tabCount: w.tabs?.length ?? 0
      }));

    let activeTabId = preferredTabId;
    if (activeTabId === undefined || !tabs.some((t) => t.id === activeTabId)) {
      const focusedActive = tabs.find((t) => t.active);
      activeTabId = focusedActive?.id ?? tabs[0]?.id;
    }

    return { tabs, windows, activeTabId };
  }

  /** Group title for a session: the session label itself, or the default group title. */
  groupTitleFor(settings: BrowsmeSettings, sessionLabel?: string): string {
    return sessionLabel?.trim() || settings.defaultGroupTitle;
  }

  private groupColorFor(settings: BrowsmeSettings, sessionLabel?: string): chrome.tabGroups.ColorEnum {
    if (!sessionLabel) return settings.defaultGroupColor as chrome.tabGroups.ColorEnum;
    let h = 0;
    for (const ch of sessionLabel) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return GROUP_COLORS[h % GROUP_COLORS.length]!;
  }

  private async findGroupByTitle(title: string): Promise<number | null> {
    const cached = this.groupIdByTitle.get(title);
    if (cached !== undefined) {
      try {
        const g = await chrome.tabGroups.get(cached);
        if (!g?.title || g.title === title) return cached;
      } catch {
        // group was closed
      }
      this.groupIdByTitle.delete(title);
      this.schedulePersist();
    }
    try {
      const groups = await chrome.tabGroups.query({ title });
      if (groups[0]) {
        this.groupIdByTitle.set(title, groups[0].id);
        this.schedulePersist();
        return groups[0].id;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  async findManagedGroupId(settings: BrowsmeSettings, sessionLabel?: string): Promise<number | null> {
    return this.findGroupByTitle(this.groupTitleFor(settings, sessionLabel));
  }

  /** The default Browsme group plus every live session group. */
  async managedGroupIds(settings: BrowsmeSettings): Promise<Set<number>> {
    const out = new Set<number>();
    const titles = new Set([settings.defaultGroupTitle, ...this.groupIdByTitle.keys()]);
    for (const title of titles) {
      const id = await this.findGroupByTitle(title);
      if (id !== null) out.add(id);
    }
    return out;
  }

  /** A tab the agents may treat as their own: created by an agent or inside a Browsme group. */
  async isAgentOwnedTab(tab: chrome.tabs.Tab, settings: BrowsmeSettings): Promise<boolean> {
    if (tab.id !== undefined && this.agentCreatedTabIds.has(tab.id)) return true;
    if (tab.groupId === undefined || tab.groupId < 0) return false;
    return (await this.managedGroupIds(settings)).has(tab.groupId);
  }

  async ensureTabInManagedGroup(
    tabId: number,
    settings: BrowsmeSettings,
    sessionLabel?: string
  ): Promise<number> {
    const title = this.groupTitleFor(settings, sessionLabel);
    let groupId = await this.findGroupByTitle(title);
    if (groupId !== null) {
      try {
        await chrome.tabs.group({ tabIds: [tabId], groupId });
        return groupId;
      } catch {
        // Group lives in another window type; fall through and create one here
      }
    }
    groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(groupId, {
      title,
      color: this.groupColorFor(settings, sessionLabel)
    });
    this.groupIdByTitle.set(title, groupId);
    this.schedulePersist();
    return groupId;
  }

  private async assertInScope(tab: chrome.tabs.Tab, settings: BrowsmeSettings): Promise<void> {
    if (settings.accessScope !== "tab_group") return;
    const managed = await this.managedGroupIds(settings);
    if (managed.size > 0 && (tab.groupId === undefined || !managed.has(tab.groupId))) {
      throw new Error(`Tab ${tab.id} is outside the Browsme tab groups (access scope: tab group only).`);
    }
  }

  async resolveTabId(
    requestedTabId: number | undefined,
    settings: BrowsmeSettings,
    lane = "agent",
    sessionLabel?: string
  ): Promise<chrome.tabs.Tab> {
    const ownTabsOnly = lane !== "sidepanel" && (settings.agentTabPolicy ?? "own_tabs") === "own_tabs";

    if (requestedTabId !== undefined) {
      const tab = await chrome.tabs.get(requestedTabId);
      if (!tab?.id) throw new Error(`Tab ${requestedTabId} not found.`);
      await this.assertInScope(tab, settings);
      // An explicit tabId is honoured, but a user's own tab is never "adopted"
      // as the agent's current tab, so later implicit calls cannot drift onto it.
      if (!ownTabsOnly || (await this.isAgentOwnedTab(tab, settings))) {
        this.setAgentCurrentTab(tab.id, lane);
      }
      return tab;
    }

    const laneTabId = lane === "sidepanel" ? undefined : this.agentCurrentTabByLane.get(lane);
    if (laneTabId !== undefined) {
      try {
        const agentTab = await chrome.tabs.get(laneTabId);
        if (agentTab?.id) {
          await this.assertInScope(agentTab, settings);
          return agentTab;
        }
      } catch {
        this.agentCurrentTabByLane.delete(lane);
        this.schedulePersist();
      }
    }

    if (ownTabsOnly) {
      const group = this.groupTitleFor(settings, sessionLabel);
      throw new NoAgentTabError(
        `This agent session has no tab of its own yet, and Browsme does not act on the user's tabs implicitly. ` +
          `Call navigate {url} or tabs_create {url} (opens in the '${group}' tab group), ` +
          `or pass an explicit tabId from tabs_context.`
      );
    }

    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id) {
      if (settings.accessScope === "tab_group") {
        const managed = await this.managedGroupIds(settings);
        if (managed.size === 0 || (active.groupId !== undefined && managed.has(active.groupId))) {
          return active;
        }
        for (const gid of managed) {
          const groupTabs = await chrome.tabs.query({ groupId: gid });
          if (groupTabs[0]?.id) return groupTabs[0];
        }
      }
      return active;
    }

    const anyTabs = await chrome.tabs.query({});
    if (anyTabs[0]?.id) return anyTabs[0];
    throw new Error("No open browser tabs available.");
  }

  async createTab(
    settings: BrowsmeSettings,
    options: { url?: string; active?: boolean; windowId?: number; group?: boolean } = {},
    lane = "agent",
    sessionLabel?: string
  ): Promise<TabInfo> {
    const createProps: chrome.tabs.CreateProperties = {
      active: options.active ?? false
    };
    if (options.url) createProps.url = options.url;

    // Agent sessions always get their own named group; the global auto-group
    // setting applies to unnamed callers.
    const shouldGroup =
      options.group === true ||
      (options.group !== false &&
        (Boolean(sessionLabel) || settings.autoGroupNewTabs || settings.accessScope === "tab_group"));

    let targetWindowId = options.windowId;
    if (targetWindowId === undefined && shouldGroup) {
      const groupId = await this.findManagedGroupId(settings, sessionLabel);
      if (groupId !== null) {
        try {
          const group = (await chrome.tabGroups.get(groupId)) as chrome.tabGroups.TabGroup & {
            windowId?: number;
          };
          if (group?.windowId !== undefined) {
            targetWindowId = group.windowId;
          }
        } catch {
          // Ignore
        }
      }
    }
    if (targetWindowId !== undefined) createProps.windowId = targetWindowId;

    const tab = await chrome.tabs.create(createProps);
    if (!tab.id) throw new Error("Failed to create browser tab.");

    if (shouldGroup) {
      await this.ensureTabInManagedGroup(tab.id, settings, sessionLabel);
    }
    const fresh = await chrome.tabs.get(tab.id);
    this.setAgentCurrentTab(fresh.id ?? tab.id, lane);
    return this.mapTab(fresh);
  }

  async closeTabs(tabIds: number[]): Promise<void> {
    if (tabIds.length === 0) return;
    for (const id of tabIds) {
      this.agentCreatedTabIds.delete(id);
      this.forgetTab(id);
    }
    this.schedulePersist();
    await chrome.tabs.remove(tabIds);
  }

  async closeAgentCreatedTabs(options: { skipAudible?: boolean } = {}): Promise<number[]> {
    if (this.agentCreatedTabIds.size === 0) return [];
    const skipAudible = options.skipAudible !== false;
    const allTabs = await chrome.tabs.query({});
    const byId = new Map<number, chrome.tabs.Tab>();
    const windowTabCounts = new Map<number, number>();

    for (const t of allTabs) {
      if (t.id !== undefined) {
        byId.set(t.id, t);
      }
      windowTabCounts.set(t.windowId, (windowTabCounts.get(t.windowId) ?? 0) + 1);
    }

    const toClose: number[] = [];
    for (const id of Array.from(this.agentCreatedTabIds)) {
      const tab = byId.get(id);
      if (!tab) {
        this.agentCreatedTabIds.delete(id);
        continue;
      }
      if (tab.pinned) continue;
      if (skipAudible && tab.audible) continue;
      const winCount = windowTabCounts.get(tab.windowId) ?? 0;
      if (winCount <= 1) continue;
      windowTabCounts.set(tab.windowId, winCount - 1);
      toClose.push(id);
    }

    if (toClose.length > 0) {
      await this.closeTabs(toClose);
    }
    return toClose;
  }

  async activateTab(
    tabId: number,
    options: { focusWindow?: boolean } = {},
    lane = "agent"
  ): Promise<TabInfo> {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (!tab) throw new Error(`Tab ${tabId} not found.`);
    this.setAgentCurrentTab(tab.id ?? tabId, lane);
    if (options.focusWindow === true && tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return this.mapTab(tab);
  }

  async groupTabs(
    tabIds: number[],
    options: { title?: string; color?: chrome.tabGroups.ColorEnum; ungroup?: boolean } = {}
  ): Promise<number | null> {
    if (options.ungroup) {
      await chrome.tabs.ungroup(tabIds);
      return null;
    }
    const groupId = await chrome.tabs.group({ tabIds });
    if (options.title || options.color) {
      await chrome.tabGroups.update(groupId, {
        ...(options.title ? { title: options.title } : {}),
        ...(options.color ? { color: options.color } : {})
      });
    }
    return groupId;
  }

  async resizeWindow(
    tabId: number,
    options: { width?: number; height?: number; state?: chrome.windows.windowStateEnum }
  ): Promise<WindowInfo> {
    const tab = await chrome.tabs.get(tabId);
    const updateProps: chrome.windows.UpdateInfo = {};
    if (options.state) updateProps.state = options.state;
    if (options.width !== undefined) updateProps.width = options.width;
    if (options.height !== undefined) updateProps.height = options.height;

    const win = await chrome.windows.update(tab.windowId, updateProps);
    return {
      id: win.id!,
      focused: win.focused,
      state: win.state,
      width: win.width,
      height: win.height,
      tabCount: win.tabs?.length ?? 0
    };
  }

  async listFrames(tabId: number): Promise<FrameInfo[]> {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    if (!frames) return [];
    return frames.map((f) => ({
      frameId: f.frameId,
      parentFrameId: f.parentFrameId,
      url: f.url,
      documentId: f.documentId,
      errorOccurred: f.errorOccurred
    }));
  }

  async ensureA11yScript(tabId: number, frameId = 0): Promise<void> {
    const check = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: () => typeof window.__browsmeGenerateAccessibilityTree === "function"
    });
    if (check[0]?.result) return;

    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ["content/accessibility-tree.js"]
    });
  }

  /**
   * Identify the exact <iframe> element hosting `childFrameId` inside its parent:
   * the child posts a token to window.parent and the parent matches
   * `event.source` against each iframe's contentWindow. Works cross-origin, with
   * srcdoc/about:blank frames and with several iframes sharing the same src.
   */
  private async probeFrameOffset(
    tabId: number,
    childFrameId: number,
    parentFrameId: number
  ): Promise<{ left: number; top: number } | null> {
    const token = `bp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [parentFrameId] },
        func: (tok: string) => {
          const w = window as unknown as {
            __browsmeFrameProbes?: Record<string, { left: number; top: number } | null>;
          };
          w.__browsmeFrameProbes ??= {};
          w.__browsmeFrameProbes[tok] = null;
          const onMsg = (e: MessageEvent) => {
            const data = e.data as { __browsmeFrameProbe?: string } | null;
            if (!data || data.__browsmeFrameProbe !== tok) return;
            window.removeEventListener("message", onMsg, true);
            e.stopImmediatePropagation();
            for (const f of Array.from(document.querySelectorAll("iframe, frame"))) {
              if ((f as HTMLIFrameElement).contentWindow === e.source) {
                const rect = f.getBoundingClientRect();
                const cs = getComputedStyle(f);
                w.__browsmeFrameProbes![tok] = {
                  left: Math.round(rect.left + f.clientLeft + (parseFloat(cs.paddingLeft) || 0)),
                  top: Math.round(rect.top + f.clientTop + (parseFloat(cs.paddingTop) || 0))
                };
                return;
              }
            }
          };
          window.addEventListener("message", onMsg, true);
          setTimeout(() => window.removeEventListener("message", onMsg, true), 3000);
        },
        args: [token]
      });
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [childFrameId] },
        func: (tok: string) => {
          window.parent.postMessage({ __browsmeFrameProbe: tok }, "*");
        },
        args: [token]
      });
      const res = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [parentFrameId] },
        func: async (tok: string) => {
          const w = window as unknown as {
            __browsmeFrameProbes?: Record<string, { left: number; top: number } | null>;
          };
          for (let i = 0; i < 20; i++) {
            const hit = w.__browsmeFrameProbes?.[tok];
            if (hit) {
              delete w.__browsmeFrameProbes![tok];
              return hit;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          delete w.__browsmeFrameProbes?.[tok];
          return null;
        },
        args: [token]
      });
      const out = res[0]?.result as { left?: unknown; top?: unknown } | null | undefined;
      return out && typeof out.left === "number" && typeof out.top === "number" &&
        Number.isFinite(out.left) && Number.isFinite(out.top)
        ? { left: out.left, top: out.top }
        : null;
    } catch {
      return null;
    }
  }

  /** Fallback when the probe cannot run: match the iframe by its src URL. */
  private async guessFrameOffsetBySrc(
    tabId: number,
    parentFrameId: number,
    childUrl: string
  ): Promise<{ left: number; top: number } | null> {
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [parentFrameId] },
        func: (url: string) => {
          for (const f of Array.from(document.querySelectorAll("iframe, frame"))) {
            const src = (f as HTMLIFrameElement).src;
            if (src && url.startsWith(src.split("#")[0] || "")) {
              const rect = f.getBoundingClientRect();
              return {
                left: Math.round(rect.left + f.clientLeft),
                top: Math.round(rect.top + f.clientTop)
              };
            }
          }
          return null;
        },
        args: [childUrl]
      });
      const out = res[0]?.result as { left?: unknown; top?: unknown } | null | undefined;
      return out && typeof out.left === "number" && typeof out.top === "number" &&
        Number.isFinite(out.left) && Number.isFinite(out.top)
        ? { left: out.left, top: out.top }
        : null;
    } catch {
      return null;
    }
  }

  /** Resolve a CSS selector (piercing open shadow roots) to a viewport point. */
  async resolveSelectorCoordinate(
    tabId: number,
    selector: string,
    frameId = 0
  ): Promise<{ x: number; y: number; width: number; height: number }> {
    const res = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (sel: string) => {
        try {
          document.createDocumentFragment().querySelector(sel);
        } catch (err) {
          return { found: false, error: `Invalid CSS selector '${sel}': ${err instanceof Error ? err.message : String(err)}` };
        }
        const queue: Array<Document | ShadowRoot> = [document];
        let el: Element | null = null;
        while (queue.length && !el) {
          const root = queue.shift()!;
          el = root.querySelector(sel);
          if (el) break;
          for (const n of Array.from(root.querySelectorAll("*"))) {
            const sr = (n as HTMLElement).shadowRoot;
            if (sr) queue.push(sr);
          }
        }
        if (!el) return { found: false, error: `No element matches selector '${sel}'.` };
        el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) {
          return { found: false, error: `Element '${sel}' is not rendered (zero size).` };
        }
        return {
          found: true,
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          width: r.width,
          height: r.height
        };
      },
      args: [selector]
    });
    const out = res[0]?.result as
      | { found: boolean; x?: number; y?: number; width?: number; height?: number; error?: string }
      | undefined;
    if (!out?.found || out.x === undefined || out.y === undefined) {
      throw new Error(out?.error || `Selector '${selector}' could not be resolved.`);
    }
    let x = out.x;
    let y = out.y;
    if (frameId !== 0) {
      // Reuse the iframe offset walk of resolveElementCoordinate.
      const base = await this.frameChainOffset(tabId, frameId);
      x += base.left;
      y += base.top;
    }
    return { x, y, width: out.width ?? 0, height: out.height ?? 0 };
  }

  private async frameChainOffset(tabId: number, frameId: number): Promise<{ left: number; top: number }> {
    let left = 0;
    let top = 0;
    const frames = await this.listFrames(tabId);
    const frameMap = new Map(frames.map((f) => [f.frameId, f]));
    let curId = frameId;
    while (curId !== 0) {
      const curFrame = frameMap.get(curId);
      if (!curFrame) break;
      const parentId = curFrame.parentFrameId;
      if (parentId < 0) break;
      const offset =
        (await this.probeFrameOffset(tabId, curId, parentId)) ??
        (await this.guessFrameOffsetBySrc(tabId, parentId, curFrame.url));
      if (offset) {
        left += offset.left;
        top += offset.top;
      }
      curId = parentId;
    }
    return { left, top };
  }

  async resolveElementCoordinate(
    tabId: number,
    ref: string,
    frameId = 0
  ): Promise<{ x: number; y: number; width: number; height: number }> {
    await this.ensureA11yScript(tabId, frameId);
    const res = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (r: string) => {
        if (typeof window.__browsmeResolveElement !== "function") {
          return { found: false, error: "Accessibility helper not available." };
        }
        return window.__browsmeResolveElement(r, true);
      },
      args: [ref]
    });

    const resolved = res[0]?.result as
      | { found: boolean; x?: number; y?: number; width?: number; height?: number; error?: string }
      | undefined;

    if (!resolved?.found || resolved.x === undefined || resolved.y === undefined) {
      throw new Error(resolved?.error || `Element '${ref}' could not be resolved.`);
    }

    let finalX = resolved.x;
    let finalY = resolved.y;

    // If inside an iframe, add each ancestor iframe's content-box offset.
    if (frameId !== 0) {
      const offset = await this.frameChainOffset(tabId, frameId);
      finalX += offset.left;
      finalY += offset.top;
    }

    return {
      x: finalX,
      y: finalY,
      width: resolved.width ?? 0,
      height: resolved.height ?? 0
    };
  }
}
