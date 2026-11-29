import {
  computeNextScheduledTime,
  type ShortcutDefinition,
  type ShortcutStep,
  type ToolExecutionSource,
  type ToolResult
} from "@browsme/shared";

const SHORTCUTS_KEY = "browsme_shortcuts";
export const SCHEDULE_ALARM_PREFIX = "browsme_schedule_";

export type ShortcutToolExecutor = (
  tool: string,
  args: Record<string, unknown>,
  source: ToolExecutionSource
) => Promise<ToolResult>;

function substituteVariables(
  value: unknown,
  variables: Record<string, string>
): unknown {
  if (typeof value === "string") {
    return value.replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (_m, key: string) =>
      Object.prototype.hasOwnProperty.call(variables, key) ? variables[key]! : `{{${key}}}`
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => substituteVariables(item, variables));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = substituteVariables(v, variables);
    }
    return out;
  }
  return value;
}

export class ShortcutManager {
  private shortcuts: ShortcutDefinition[] = [];
  private loaded = false;
  private onChangeCallback?: () => void;

  onChange(cb: () => void): void {
    this.onChangeCallback = cb;
  }

  async load(): Promise<ShortcutDefinition[]> {
    if (this.loaded) return this.shortcuts;
    try {
      const data = await chrome.storage.local.get(SHORTCUTS_KEY);
      if (Array.isArray(data[SHORTCUTS_KEY])) {
        this.shortcuts = data[SHORTCUTS_KEY] as ShortcutDefinition[];
      }
    } catch {
      this.shortcuts = [];
    }
    this.loaded = true;
    await this.syncAlarms();
    return this.shortcuts;
  }

  getAll(): ShortcutDefinition[] {
    return [...this.shortcuts];
  }

  findByIdOrName(id?: string, name?: string): ShortcutDefinition | undefined {
    if (id) return this.shortcuts.find((s) => s.id === id);
    if (name) {
      const lower = name.trim().toLowerCase();
      return this.shortcuts.find((s) => s.name.trim().toLowerCase() === lower);
    }
    return undefined;
  }

  private async persist(): Promise<void> {
    await chrome.storage.local.set({ [SHORTCUTS_KEY]: this.shortcuts });
    this.onChangeCallback?.();
  }

  async syncAlarms(): Promise<void> {
    if (!chrome.alarms) return;
    try {
      const existing = await chrome.alarms.getAll();
      const existingByName = new Map(existing.map((a) => [a.name, a]));
      const desiredIds = new Set<string>();
      const now = Date.now();

      for (const sc of this.shortcuts) {
        if (!sc.schedule?.enabled) continue;
        const freq = sc.schedule.frequency ?? "interval";
        const alarmName = `${SCHEDULE_ALARM_PREFIX}${sc.id}`;

        if (freq === "interval") {
          const period = Math.max(1, sc.schedule.intervalMinutes ?? 60);
          desiredIds.add(alarmName);
          const current = existingByName.get(alarmName);
          // syncAlarms runs on every service-worker start (MV3 workers restart
          // every few minutes). Re-creating the alarm restarted its countdown, so
          // interval shortcuts longer than the worker lifetime never fired.
          if (current && current.periodInMinutes === period) {
            sc.schedule.nextRunAt = current.scheduledTime;
          } else {
            await chrome.alarms.create(alarmName, { periodInMinutes: period });
            sc.schedule.nextRunAt = now + period * 60_000;
          }
        } else {
          const nextMs = computeNextScheduledTime(sc.schedule, now);
          sc.schedule.nextRunAt = nextMs ?? undefined;
          if (nextMs !== null) {
            desiredIds.add(alarmName);
            const current = existingByName.get(alarmName);
            if (!current || current.periodInMinutes !== undefined || Math.abs(current.scheduledTime - nextMs) > 1000) {
              await chrome.alarms.create(alarmName, { when: nextMs });
            }
          } else if (freq === "once") {
            sc.schedule.enabled = false;
          }
        }
      }

      for (const alarm of existing) {
        if (alarm.name.startsWith(SCHEDULE_ALARM_PREFIX) && !desiredIds.has(alarm.name)) {
          await chrome.alarms.clear(alarm.name);
        }
      }
    } catch {
      // Alarms optional in test environments
    }
  }

  async handleAlarmFired(
    shortcutId: string,
    executor: ShortcutToolExecutor
  ): Promise<void> {
    await this.load();
    const sc = this.findByIdOrName(shortcutId);
    if (!sc || !sc.schedule?.enabled) return;

    try {
      await this.execute(
        { id: shortcutId },
        executor,
        { tabId: sc.schedule.tabId, source: "schedule" }
      );
    } finally {
      if ((sc.schedule.frequency ?? "interval") === "once") {
        sc.schedule.enabled = false;
        sc.schedule.nextRunAt = undefined;
      }
      await this.syncAlarms();
      await this.persist();
    }
  }

  async save(
    input: Omit<ShortcutDefinition, "id" | "createdAt" | "updatedAt"> & { id?: string }
  ): Promise<ShortcutDefinition> {
    await this.load();
    const now = Date.now();
    const steps: ShortcutStep[] = (input.steps || []).map((st, idx) => ({
      id: st.id || `step_${idx + 1}`,
      tool: st.tool,
      args: st.args || {},
      delayAfterMs: st.delayAfterMs,
      continueOnError: st.continueOnError
    }));

    const existingIdx = input.id
      ? this.shortcuts.findIndex((s) => s.id === input.id)
      : -1;

    let saved: ShortcutDefinition;
    if (existingIdx >= 0) {
      const prev = this.shortcuts[existingIdx]!;
      saved = {
        ...prev,
        ...input,
        id: prev.id,
        steps,
        updatedAt: now
      };
      this.shortcuts[existingIdx] = saved;
    } else {
      saved = {
        id: input.id || `sc_${now}_${Math.random().toString(36).slice(2, 7)}`,
        name: input.name,
        description: input.description,
        steps,
        schedule: input.schedule,
        createdAt: now,
        updatedAt: now
      };
      this.shortcuts.unshift(saved);
    }

    await this.persist();
    await this.syncAlarms();
    return saved;
  }

  async delete(id: string): Promise<boolean> {
    await this.load();
    const next = this.shortcuts.filter((s) => s.id !== id);
    if (next.length === this.shortcuts.length) return false;
    this.shortcuts = next;
    await this.persist();
    await this.syncAlarms();
    return true;
  }

  async execute(
    idOrName: { id?: string; name?: string },
    executor: ShortcutToolExecutor,
    options: {
      tabId?: number;
      variables?: Record<string, string>;
      source?: ToolExecutionSource;
    } = {}
  ): Promise<{
    shortcut: ShortcutDefinition;
    stepResults: Array<{ stepId: string; tool: string; result: ToolResult }>;
    allSucceeded: boolean;
  }> {
    await this.load();
    const shortcut = this.findByIdOrName(idOrName.id, idOrName.name);
    if (!shortcut) {
      throw new Error(
        `Shortcut '${idOrName.id || idOrName.name || ""}' not found.`
      );
    }

    const variables = options.variables ?? {};
    const source = options.source ?? "shortcut";
    const stepResults: Array<{ stepId: string; tool: string; result: ToolResult }> = [];
    let allSucceeded = true;

    for (const step of shortcut.steps) {
      const resolvedArgs = substituteVariables(step.args, variables) as Record<string, unknown>;
      if (options.tabId !== undefined && resolvedArgs.tabId === undefined) {
        resolvedArgs.tabId = options.tabId;
      }

      const result = await executor(step.tool, resolvedArgs, source);
      stepResults.push({ stepId: step.id, tool: step.tool, result });

      if (!result.success) {
        allSucceeded = false;
        if (!step.continueOnError) break;
      }

      if (step.delayAfterMs && step.delayAfterMs > 0) {
        await new Promise((r) => setTimeout(r, Math.min(step.delayAfterMs!, 10_000)));
      }
    }

    shortcut.lastRunAt = Date.now();
    shortcut.lastRunSuccess = allSucceeded;
    shortcut.updatedAt = Date.now();
    await this.persist();

    return { shortcut, stepResults, allSucceeded };
  }
}
