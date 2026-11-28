import {
  compileRecordedEventsToSteps,
  type RecordedWorkflowEvent,
  type ShortcutDefinition,
  type WorkflowRecorderStatus
} from "@browsme/shared";
import type { ShortcutManager } from "./shortcuts.js";

export class WorkflowRecorderManager {
  private recording = false;
  private tabId: number | undefined;
  private startedAt: number | undefined;
  private events: RecordedWorkflowEvent[] = [];
  private onChangeCallback?: () => void;

  onChange(cb: () => void): void {
    this.onChangeCallback = cb;
  }

  isRecording(): boolean {
    return this.recording;
  }

  getStatus(): WorkflowRecorderStatus {
    const steps = compileRecordedEventsToSteps(this.events);
    return {
      recording: this.recording,
      tabId: this.tabId,
      startedAt: this.startedAt,
      eventCount: this.events.length,
      compiledStepCount: steps.length,
      events: [...this.events]
    };
  }

  private async broadcastToTabs(
    type: "WORKFLOW_RECORDER_START" | "WORKFLOW_RECORDER_STOP" | "WORKFLOW_RECORDER_UPDATE_COUNT",
    count: number
  ): Promise<void> {
    try {
      const tabs =
        this.tabId !== undefined
          ? [await chrome.tabs.get(this.tabId).catch(() => null)].filter(Boolean)
          : await chrome.tabs.query({});
      for (const tab of tabs) {
        if (tab?.id) {
          chrome.tabs.sendMessage(tab.id, { type, count }).catch(() => {});
        }
      }
    } catch {
      // Ignore
    }
  }

  async start(tabId?: number): Promise<WorkflowRecorderStatus> {
    this.recording = true;
    this.tabId = tabId;
    this.startedAt = Date.now();
    this.events = [];
    await this.broadcastToTabs("WORKFLOW_RECORDER_START", 0);
    this.onChangeCallback?.();
    return this.getStatus();
  }

  async stop(): Promise<WorkflowRecorderStatus> {
    this.recording = false;
    await this.broadcastToTabs("WORKFLOW_RECORDER_STOP", this.events.length);
    this.onChangeCallback?.();
    return this.getStatus();
  }

  async clear(): Promise<WorkflowRecorderStatus> {
    this.recording = false;
    this.events = [];
    this.startedAt = undefined;
    this.tabId = undefined;
    await this.broadcastToTabs("WORKFLOW_RECORDER_STOP", 0);
    this.onChangeCallback?.();
    return this.getStatus();
  }

  recordEvent(
    raw: Omit<RecordedWorkflowEvent, "id" | "timestamp">,
    senderTabId?: number
  ): void {
    if (!this.recording) return;
    if (this.tabId !== undefined && senderTabId !== undefined && senderTabId !== this.tabId) {
      return;
    }
    this.events.push({
      ...raw,
      tabId: raw.tabId ?? senderTabId,
      id: `wev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now()
    });
    const compiledCount = compileRecordedEventsToSteps(this.events).length;
    void this.broadcastToTabs("WORKFLOW_RECORDER_UPDATE_COUNT", compiledCount);
    this.onChangeCallback?.();
  }

  recordNavigation(tabId: number, url: string, transitionType?: string): void {
    if (!this.recording) return;
    if (this.tabId !== undefined && tabId !== this.tabId) return;
    if (!url || !/^https?:/i.test(url)) return;
    // Record explicit address-bar / bookmark / reload navigations or initial URL
    if (
      this.events.length === 0 ||
      transitionType === "typed" ||
      transitionType === "generated" ||
      transitionType === "auto_bookmark" ||
      transitionType === "reload"
    ) {
      this.recordEvent({ kind: "navigate", url, tabId }, tabId);
    }
  }

  async syncTabOnLoad(tabId: number): Promise<void> {
    if (!this.recording) return;
    if (this.tabId !== undefined && tabId !== this.tabId) return;
    const count = compileRecordedEventsToSteps(this.events).length;
    await chrome.tabs
      .sendMessage(tabId, { type: "WORKFLOW_RECORDER_START", count })
      .catch(() => {});
  }

  async saveAsShortcut(
    name: string,
    description: string | undefined,
    shortcutManager: ShortcutManager
  ): Promise<ShortcutDefinition> {
    const steps = compileRecordedEventsToSteps(this.events);
    if (steps.length === 0) {
      throw new Error("No workflow steps recorded yet.");
    }
    return shortcutManager.save({
      name,
      description,
      steps
    });
  }
}
