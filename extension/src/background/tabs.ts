import type { BrowsmeSettings, FrameInfo, TabInfo, WindowInfo } from "@browsme/shared";

/**
 * Tab model (mirrors Claude in Chrome's MCP design):
 *
 * - Every external agent session (an MCP connection, a CLI session, a named
 *   HTTP/WebSocket caller) is bound to exactly one Chrome tab group, titled with
 *   the session name and remembered in chrome.storage.session.
 * - A confined session can only see and target tabs inside its own group.
 *   Naming any other tab is refused; calls without tabId use the session's tab.
 * - The user shares a tab with an agent by dragging it into the agent's group
 *   (membership is simply Chrome's groupId), and revokes access by dragging it out.
 * - Group creation is serialised per session, so parallel first calls never
 *   open duplicate groups/tabs.
 */

const SESSION_GROUP_COLORS = [
  "blue",
  "cyan",
  "green",
  "orange",
  "red",
  "pink",
  "purple",
  "grey"
] as chrome.tabGroups.ColorEnum[];

const TAB_STATE_KEY = "browsme_tab_state";
const STATUS_PREFIX_RE = /^(?:⌛|🔔|✅)\s*/u;

export type SessionStatus = "running" | "attention" | "done" | "none";
const STATUS_ICON: Record<SessionStatus, string> = { running: "⌛", attention: "🔔", done: "✅", none: "" };

export function withoutStatusPrefix(title: string): string {
  return title.replace(STATUS_PREFIX_RE, "");
}

/** Who is calling and whether they are confined to their session group. */
export interface TabScope {
  lane: string;
  /** Session label = tab group title (agents only). */
  label?: string;
  /** Confined agents may only see/target tabs inside their session group. */
  confined: boolean;
}

const SIDEPANEL_SCOPE: TabScope = { lane: "sidepanel", confined: false };

/** The session has no group/tab yet. */
export class NoAgentTabError extends Error {
  override name = "NoAgentTabError";
}

/** A confined session named a tab outside its group. */
export class TabOutsideGroupError extends Error {
  override name = "TabOutsideGroupError";
}

export class TabManager {
  /** Legacy default "Browsme" group used for non-agent auto-grouping. */
  private defaultGroupId: number | null = null;
  /** session lane -> bound Chrome tab group id. */
  private groupBySession = new Map<string, number>();
  private labelBySession = new Map<string, string>();
  private statusBySession = new Map<string, SessionStatus>();
  private agentCreatedTabIds = new Set<number>();
  /** Runs before tabs are removed, e.g. to auto-accept 'Leave site?' prompts. */
  private beforeCloseHook?: (tabIds: number[]) => Promise<(() => void) | void>;
  /** How long closeTabs waits for Chrome to actually remove the tabs. */
  closeTimeoutMs = 10_000;
  /** "Current tab" per caller lane; the Side Panel lane never records one. */
  private agentCurrentTabByLane = new Map<string, number>();
  private laneLocks = new Map<string, Promise<unknown>>();
  private colorCursor = 0;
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

  /** Survive MV3 service-worker restarts: session groups, current tabs, agent tabs. */
  async restoreState(): Promise<void> {
    const area = chrome.storage?.session;
    if (!area?.get) return;
    try {
      const data = (await area.get(TAB_STATE_KEY))?.[TAB_STATE_KEY] as
        | {
            lanes?: Array<[string, number]>;
            created?: number[];
            sessions?: Array<[string, number, string]>;
            colorCursor?: number;
          }
        | undefined;
      for (const [lane, id] of data?.lanes ?? []) {
        if (!this.agentCurrentTabByLane.has(lane)) this.agentCurrentTabByLane.set(lane, id);
      }
      for (const id of data?.created ?? []) this.agentCreatedTabIds.add(id);
      for (const [lane, groupId, label] of data?.sessions ?? []) {
        if (!this.groupBySession.has(lane)) {
          this.groupBySession.set(lane, groupId);
          this.labelBySession.set(lane, label);
        }
      }
      if (typeof data?.colorCursor === "number") this.colorCursor = data.colorCursor;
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
            sessions: Array.from(this.groupBySession, ([lane, gid]) => [lane, gid, this.labelBySession.get(lane) ?? ""]),
            colorCursor: this.colorCursor
          }
        })
        .catch(() => {});
    }, 0);
  }

  /** A view of this manager bound to one caller scope (lane / session / confinement). */
  forLane(laneOrScope: string | TabScope, sessionLabel?: string): TabManager {
    const scope: TabScope =
      typeof laneOrScope === "string"
        ? { lane: laneOrScope, label: sessionLabel, confined: false }
        : laneOrScope;
    return new Proxy(this, {
      get: (target, prop, receiver) => {
        switch (prop) {
          case "scope":
            return scope;
          case "sessionLabel":
            return scope.label;
          case "resolveTabId":
            return (id: number | undefined, settings: BrowsmeSettings) => target.resolveTabId(id, settings, scope);
          case "createTab":
            return (settings: BrowsmeSettings, options?: Parameters<TabManager["createTab"]>[1]) =>
              target.createTab(settings, options, scope);
          case "ensureTabInManagedGroup":
            return (id: number, settings: BrowsmeSettings) =>
              scope.label ? target.addTabToSessionGroup(id, settings, scope) : target.ensureTabInManagedGroup(id, settings);
          case "activateTab":
            return (id: number, options?: { focusWindow?: boolean }) => target.activateTab(id, options, scope.lane);
          case "setAgentCurrentTab":
            return (id: number) => target.setAgentCurrentTab(id, scope.lane);
          case "getAgentCurrentTab":
            return () => target.getAgentCurrentTab(scope.lane);
          case "getContext":
            return (settings: BrowsmeSettings, preferred?: number) => target.getContext(settings, preferred, scope);
          case "getSessionGroupId":
            return () => target.getSessionGroupId(scope);
          case "ensureSessionTab":
            return (settings: BrowsmeSettings) => target.ensureSessionTab(settings, scope);
          case "isInSessionGroup":
            return (tab: chrome.tabs.Tab) => target.isInSessionGroup(tab, scope);
          case "describeOutsideGroup":
            return (id: number, settings: BrowsmeSettings) => target.describeOutsideGroup(id, settings, scope);
          default: {
            const v = Reflect.get(target, prop, receiver) as unknown;
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          }
        }
      }
    });
  }

  /** Scope bound by forLane() (Side Panel scope on the base manager). */
  readonly scope: TabScope = SIDEPANEL_SCOPE;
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

  /** Serialise work per session so parallel first calls never create duplicate groups/tabs. */
  private runExclusive<T>(lane: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.laneLocks.get(lane) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this.laneLocks.set(lane, tail);
    void tail.then(() => {
      if (this.laneLocks.get(lane) === tail) this.laneLocks.delete(lane);
    });
    return next;
  }

  async getContext(
    settings: BrowsmeSettings,
    preferredTabId?: number,
    scope: TabScope = SIDEPANEL_SCOPE
  ): Promise<{
    tabs: TabInfo[];
    windows: WindowInfo[];
    activeTabId?: number;
    tabGroupId?: number;
  }> {
    const allTabs = await chrome.tabs.query({});
    const allWindows = await chrome.windows.getAll({ populate: true });

    let filtered = allTabs;
    let tabGroupId: number | undefined;
    if (scope.confined) {
      // A confined agent only ever sees its own session group.
      const gid = await this.getSessionGroupId(scope);
      tabGroupId = gid ?? undefined;
      filtered = gid === null ? [] : allTabs.filter((t) => t.groupId === gid).sort((a, b) => a.index - b.index);
    } else if (settings.accessScope === "tab_group") {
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
      const laneTab = scope.confined ? this.agentCurrentTabByLane.get(scope.lane) : undefined;
      const focusedActive = tabs.find((t) => t.active);
      activeTabId = tabs.some((t) => t.id === laneTab) ? laneTab : (focusedActive?.id ?? tabs[0]?.id);
    }

    return { tabs, windows, activeTabId, ...(tabGroupId !== undefined ? { tabGroupId } : {}) };
  }

  /** Group title for a session (its label) or the default group title. */
  groupTitleFor(settings: BrowsmeSettings, sessionLabel?: string): string {
    return sessionLabel?.trim() || settings.defaultGroupTitle;
  }

  // ---------- session groups ----------

  /**
   * The Chrome group bound to this session, validated. After a browser or
   * extension restart the binding is re-established by adopting an unbound
   * group whose title (without status prefix) equals the session label.
   */
  async getSessionGroupId(scope: TabScope = this.scope): Promise<number | null> {
    if (!scope.label) return null;
    const bound = this.groupBySession.get(scope.lane);
    if (bound !== undefined) {
      try {
        await chrome.tabGroups.get(bound);
        return bound;
      } catch {
        this.groupBySession.delete(scope.lane);
        this.schedulePersist();
      }
    }
    try {
      const boundIds = new Set(this.groupBySession.values());
      const groups = await chrome.tabGroups.query({});
      const match = (groups ?? []).find(
        (g) => !boundIds.has(g.id) && g.title !== undefined && withoutStatusPrefix(g.title) === scope.label
      );
      if (match) {
        this.bindSession(scope, match.id);
        return match.id;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  private bindSession(scope: TabScope, groupId: number): void {
    this.groupBySession.set(scope.lane, groupId);
    if (scope.label) this.labelBySession.set(scope.lane, scope.label);
    this.schedulePersist();
  }

  async isInSessionGroup(tab: chrome.tabs.Tab, scope: TabScope = this.scope): Promise<boolean> {
    if (tab.groupId === undefined || tab.groupId < 0) return false;
    return (await this.getSessionGroupId(scope)) === tab.groupId;
  }

  private async groupWindowId(groupId: number): Promise<number | undefined> {
    try {
      const g = (await chrome.tabGroups.get(groupId)) as chrome.tabGroups.TabGroup & { windowId?: number };
      return g?.windowId;
    } catch {
      return undefined;
    }
  }

  private async createSessionGroupWithTab(tabId: number, settings: BrowsmeSettings, scope: TabScope): Promise<number> {
    const groupId = await chrome.tabs.group({ tabIds: [tabId] });
    const color = SESSION_GROUP_COLORS[this.colorCursor % SESSION_GROUP_COLORS.length]!;
    this.colorCursor++;
    const status = this.statusBySession.get(scope.lane) ?? "none";
    await chrome.tabGroups.update(groupId, {
      title: `${STATUS_ICON[status] ? `${STATUS_ICON[status]} ` : ""}${this.groupTitleFor(settings, scope.label)}`,
      color,
      collapsed: false
    });
    this.bindSession(scope, groupId);
    return groupId;
  }

  /** Put a tab into the session's group (creating the group around it if needed). */
  async addTabToSessionGroup(tabId: number, settings: BrowsmeSettings, scope: TabScope): Promise<number> {
    const gid = await this.getSessionGroupId(scope);
    if (gid !== null) {
      try {
        await chrome.tabs.group({ tabIds: [tabId], groupId: gid });
        return gid;
      } catch {
        // e.g. popup-type window: fall through and leave it ungrouped
        return gid;
      }
    }
    return this.createSessionGroupWithTab(tabId, settings, scope);
  }

  /**
   * The session's working tab: its current tab if still in the group, else the
   * group's first tab, else (createIfMissing) a new background tab in a new
   * group. Serialised per session.
   */
  async ensureSessionTab(
    settings: BrowsmeSettings,
    scope: TabScope = this.scope,
    createIfMissing = true
  ): Promise<{ tab: chrome.tabs.Tab; created: boolean } | null> {
    return this.runExclusive(scope.lane, async () => {
      const gid = await this.getSessionGroupId(scope);
      if (gid !== null) {
        const members = (await chrome.tabs.query({ groupId: gid })).filter((t) => t.groupId === gid);
        const currentId = this.agentCurrentTabByLane.get(scope.lane);
        const current = members.find((t) => t.id === currentId) ?? members.sort((a, b) => a.index - b.index)[0];
        if (current?.id !== undefined) {
          this.setAgentCurrentTab(current.id, scope.lane);
          return { tab: current, created: false };
        }
      }
      if (!createIfMissing) return null;

      let windowId = gid !== null ? await this.groupWindowId(gid) : undefined;
      if (windowId === undefined) {
        try {
          const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
          windowId = win?.id;
        } catch {
          windowId = undefined;
        }
      }
      if (windowId === undefined) {
        try {
          const normal = (await chrome.windows.getAll({ windowTypes: ["normal"] })) ?? [];
          windowId = normal.find((w) => w.id !== undefined)?.id;
        } catch {
          windowId = undefined;
        }
      }
      let tab: chrome.tabs.Tab | undefined;
      if (windowId === undefined) {
        const win = await chrome.windows.create({ url: "about:blank", focused: false, type: "normal" });
        tab = win?.tabs?.[0];
      } else {
        tab = await chrome.tabs.create({ windowId, url: "about:blank", active: false });
      }
      if (!tab?.id) throw new Error("Failed to create a tab for this session.");
      if (gid !== null) await chrome.tabs.group({ tabIds: [tab.id], groupId: gid }).catch(() => {});
      else await this.createSessionGroupWithTab(tab.id, settings, scope);
      this.markAgentCreated(tab.id);
      this.setAgentCurrentTab(tab.id, scope.lane);
      return { tab: await chrome.tabs.get(tab.id), created: true };
    });
  }

  /** Reflect session state in its group title: ⌛ running, 🔔 needs the user, ✅ done. */
  async setSessionStatus(scope: TabScope, status: SessionStatus, settings: BrowsmeSettings): Promise<void> {
    if (!scope.label) return;
    if (this.statusBySession.get(scope.lane) === status) return;
    this.statusBySession.set(scope.lane, status);
    const gid = await this.getSessionGroupId(scope);
    if (gid === null) return;
    const icon = STATUS_ICON[status];
    try {
      await chrome.tabGroups.update(gid, {
        title: `${icon ? `${icon} ` : ""}${this.groupTitleFor(settings, scope.label)}`
      });
    } catch {
      // group closed meanwhile
    }
  }

  getSessionGroupIds(): number[] {
    return Array.from(this.groupBySession.values());
  }

  // ---------- legacy default group (non-agent auto-grouping) ----------

  async findManagedGroupId(settings: BrowsmeSettings): Promise<number | null> {
    if (this.defaultGroupId !== null) {
      try {
        const g = await chrome.tabGroups.get(this.defaultGroupId);
        if (!g?.title || withoutStatusPrefix(g.title) === settings.defaultGroupTitle) return this.defaultGroupId;
      } catch {
        // closed
      }
      this.defaultGroupId = null;
    }
    try {
      const groups = await chrome.tabGroups.query({ title: settings.defaultGroupTitle });
      const boundIds = new Set(this.groupBySession.values());
      const g = (groups ?? []).find((x) => !boundIds.has(x.id));
      if (g) {
        this.defaultGroupId = g.id;
        return g.id;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  /** The default Browsme group plus every live session group. */
  async managedGroupIds(settings: BrowsmeSettings): Promise<Set<number>> {
    const out = new Set<number>();
    const d = await this.findManagedGroupId(settings);
    if (d !== null) out.add(d);
    for (const [lane, gid] of Array.from(this.groupBySession)) {
      try {
        await chrome.tabGroups.get(gid);
        out.add(gid);
      } catch {
        this.groupBySession.delete(lane);
      }
    }
    return out;
  }

  async ensureTabInManagedGroup(tabId: number, settings: BrowsmeSettings): Promise<number> {
    let groupId = await this.findManagedGroupId(settings);
    if (groupId !== null) {
      await chrome.tabs.group({ tabIds: [tabId], groupId });
      return groupId;
    }
    groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(groupId, {
      title: settings.defaultGroupTitle,
      color: settings.defaultGroupColor as chrome.tabGroups.ColorEnum
    });
    this.defaultGroupId = groupId;
    return groupId;
  }

  private async assertInScope(tab: chrome.tabs.Tab, settings: BrowsmeSettings): Promise<void> {
    if (settings.accessScope !== "tab_group") return;
    const managed = await this.managedGroupIds(settings);
    if (managed.size > 0 && (tab.groupId === undefined || !managed.has(tab.groupId))) {
      throw new Error(`Tab ${tab.id} is outside the Browsme tab groups (access scope: tab group only).`);
    }
  }

  describeOutsideGroup(tabId: number, settings: BrowsmeSettings, scope: TabScope = this.scope): string {
    const group = this.groupTitleFor(settings, scope.label);
    return (
      `Tab ${tabId} is not in this session's tab group ('${group}'). Tools can only target tabs inside the group. ` +
      `Call tabs_context to list valid tabs (createIfEmpty: true creates the group), or tabs_create / navigate to open a tab. ` +
      `If the user wants you to use one of their tabs, ask them to drag it into the '${group}' tab group.`
    );
  }

  async resolveTabId(
    requestedTabId: number | undefined,
    settings: BrowsmeSettings,
    scope: TabScope = SIDEPANEL_SCOPE
  ): Promise<chrome.tabs.Tab> {
    if (scope.confined) {
      if (requestedTabId !== undefined) {
        let tab: chrome.tabs.Tab | undefined;
        try {
          tab = await chrome.tabs.get(requestedTabId);
        } catch {
          tab = undefined;
        }
        if (!tab?.id || !(await this.isInSessionGroup(tab, scope))) {
          throw new TabOutsideGroupError(this.describeOutsideGroup(requestedTabId, settings, scope));
        }
        this.setAgentCurrentTab(tab.id, scope.lane);
        return tab;
      }
      const existing = await this.ensureSessionTab(settings, scope, false);
      if (existing) return existing.tab;
      throw new NoAgentTabError(
        `This session ('${this.groupTitleFor(settings, scope.label)}') has no tab group yet. ` +
          `Call tabs_context with createIfEmpty: true, or navigate {url} / tabs_create {url} to open your first tab.`
      );
    }

    // ---- unconfined callers: Side Panel, shortcuts, schedules, legacy policy ----
    if (requestedTabId !== undefined) {
      const tab = await chrome.tabs.get(requestedTabId);
      if (!tab?.id) throw new Error(`Tab ${requestedTabId} not found.`);
      await this.assertInScope(tab, settings);
      this.setAgentCurrentTab(tab.id, scope.lane);
      return tab;
    }

    const laneTabId = scope.lane === "sidepanel" ? undefined : this.agentCurrentTabByLane.get(scope.lane);
    if (laneTabId !== undefined) {
      try {
        const laneTab = await chrome.tabs.get(laneTabId);
        if (laneTab?.id) {
          await this.assertInScope(laneTab, settings);
          return laneTab;
        }
      } catch {
        this.agentCurrentTabByLane.delete(scope.lane);
        this.schedulePersist();
      }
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
    scope: TabScope = SIDEPANEL_SCOPE
  ): Promise<TabInfo> {
    const createProps: chrome.tabs.CreateProperties = { active: options.active ?? false };
    if (options.url) createProps.url = options.url;

    // Agent sessions: always inside the session's own group.
    if (scope.label) {
      return this.runExclusive(scope.lane, async () => {
        const gid = await this.getSessionGroupId(scope);
        const windowId = options.windowId ?? (gid !== null ? await this.groupWindowId(gid) : undefined);
        if (windowId !== undefined) createProps.windowId = windowId;
        const tab = await chrome.tabs.create(createProps);
        if (!tab.id) throw new Error("Failed to create browser tab.");
        if (gid !== null) {
          await chrome.tabs.group({ tabIds: [tab.id], groupId: gid }).catch(() => {});
        } else {
          await this.createSessionGroupWithTab(tab.id, settings, scope);
        }
        this.setAgentCurrentTab(tab.id, scope.lane);
        return this.mapTab(await chrome.tabs.get(tab.id));
      });
    }

    const shouldGroup =
      options.group === true ||
      (options.group !== false && (settings.autoGroupNewTabs || settings.accessScope === "tab_group"));

    let targetWindowId = options.windowId;
    if (targetWindowId === undefined && shouldGroup) {
      const groupId = await this.findManagedGroupId(settings);
      if (groupId !== null) targetWindowId = await this.groupWindowId(groupId);
    }
    if (targetWindowId !== undefined) createProps.windowId = targetWindowId;

    const tab = await chrome.tabs.create(createProps);
    if (!tab.id) throw new Error("Failed to create browser tab.");
    if (shouldGroup) await this.ensureTabInManagedGroup(tab.id, settings);
    const fresh = await chrome.tabs.get(tab.id);
    this.setAgentCurrentTab(fresh.id ?? tab.id, scope.lane);
    return this.mapTab(fresh);
  }

  async closeTabs(tabIds: number[]): Promise<void> {
    if (tabIds.length === 0) return;
    for (const id of tabIds) {
      this.agentCreatedTabIds.delete(id);
      this.forgetTab(id);
    }
    this.schedulePersist();
    const undoHook = this.beforeCloseHook ? await this.beforeCloseHook(tabIds).catch(() => undefined) : undefined;
    // chrome.tabs.remove only resolves once the tabs are gone; a page that shows
    // a 'Leave site?' prompt would otherwise keep the call pending forever.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), this.closeTimeoutMs);
    });
    try {
      const outcome = await Promise.race([chrome.tabs.remove(tabIds).then(() => "closed" as const), timedOut]);
      if (outcome === "timeout") {
        // Do not leave the auto-accept armed for a later user-initiated close.
        undoHook?.();
        throw new Error(
          `Tab(s) ${tabIds.join(", ")} did not close within ${Math.round(this.closeTimeoutMs / 1000)}s; ` +
            "the page may be showing a 'Leave site?' prompt. Use handle_dialog to answer it."
        );
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  setBeforeCloseHook(hook: ((tabIds: number[]) => Promise<(() => void) | void>) | undefined): void {
    this.beforeCloseHook = hook;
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
