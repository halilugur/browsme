import { t } from "../ui/i18n.js";
import {
  DEFAULT_SETTINGS,
  SETTINGS_VERSION,
  extractDomain,
  matchesUrlPattern,
  type BrowsmeSettings,
  type PendingPermissionRequest,
  type PermissionDecision,
  type ToolDefinition,
  type ToolExecutionSource
} from "@browsme/shared";

const SETTINGS_KEY = "browsme_settings";
const DOMAIN_GRANTS_KEY = "browsme_domain_grants";
export const PERMISSION_TIMEOUT_MS = 120_000;

function clearNotification(id: string): void {
  try {
    chrome.notifications?.clear?.(id, () => void chrome.runtime.lastError);
  } catch {
    // Ignore
  }
}

export type PolicyEvaluation =
  | { status: "allow" }
  | { status: "deny"; reason: string; errorCode: "domain_blocked" | "permission_denied" }
  | { status: "prompt"; domain: string };

export function evaluatePermissionPolicy(
  settings: BrowsmeSettings,
  grantedDomains: ReadonlySet<string>,
  tool: Pick<ToolDefinition, "name" | "riskLevel">,
  url?: string
): PolicyEvaluation {
  if (url) {
    for (const pattern of settings.blockedUrlPatterns) {
      if (matchesUrlPattern(url, pattern)) {
        return {
          status: "deny",
          reason: `URL '${url}' matches blocked pattern '${pattern}'.`,
          errorCode: "domain_blocked"
        };
      }
    }
    for (const pattern of settings.allowedUrlPatterns) {
      if (matchesUrlPattern(url, pattern)) {
        return { status: "allow" };
      }
    }
  }

  if (settings.permissionMode === "autonomous") {
    return { status: "allow" };
  }

  const domain = url ? extractDomain(url) : "";
  if (domain && grantedDomains.has(domain)) {
    return { status: "allow" };
  }

  if (settings.permissionMode === "confirm_sensitive") {
    const isSensitive =
      tool.riskLevel === "sensitive" || settings.sensitiveTools.includes(tool.name);
    if (!isSensitive) return { status: "allow" };
    return { status: "prompt", domain };
  }

  // ask_per_domain
  if (!url || !domain) {
    return { status: "allow" };
  }
  return { status: "prompt", domain };
}

export interface PermissionPreviewData {
  screenshotDataUrl?: string;
  coordinate?: [number, number];
  viewportWidth?: number;
  viewportHeight?: number;
}

interface PendingWaiter {
  request: PendingPermissionRequest;
  resolve: (allowed: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PermissionManager {
  private settings: BrowsmeSettings = structuredClone(DEFAULT_SETTINGS);
  private grantedDomains = new Set<string>();
  private pending = new Map<string, PendingWaiter>();
  private loaded = false;
  private onChangeCallback?: () => void;

  onChange(cb: () => void): void {
    this.onChangeCallback = cb;
  }

  async load(): Promise<BrowsmeSettings> {
    if (this.loaded) return this.settings;
    try {
      const data = await chrome.storage.local.get([SETTINGS_KEY, DOMAIN_GRANTS_KEY]);
      if (data[SETTINGS_KEY]) {
        const stored = data[SETTINGS_KEY] as Partial<BrowsmeSettings>;
        this.settings = migrateSettings(mergeSettings(DEFAULT_SETTINGS, stored), stored);
        if (stored.settingsVersion !== SETTINGS_VERSION) {
          await chrome.storage.local.set({ [SETTINGS_KEY]: this.settings });
        }
      }
      if (Array.isArray(data[DOMAIN_GRANTS_KEY])) {
        this.grantedDomains = new Set(
          data[DOMAIN_GRANTS_KEY].filter((d: unknown): d is string => typeof d === "string")
        );
      }
    } catch {
      // Fallback to defaults
    }
    this.loaded = true;
    return this.settings;
  }

  getSettings(): BrowsmeSettings {
    return this.settings;
  }

  getGrantedDomains(): string[] {
    return Array.from(this.grantedDomains).sort();
  }

  getPendingRequests(): PendingPermissionRequest[] {
    return Array.from(this.pending.values()).map((w) => w.request);
  }

  async updateSettings(patch: Partial<BrowsmeSettings>): Promise<BrowsmeSettings> {
    await this.load();
    this.settings = mergeSettings(this.settings, patch);
    await chrome.storage.local.set({ [SETTINGS_KEY]: this.settings });
    this.onChangeCallback?.();
    return this.settings;
  }

  async clearDomainGrants(): Promise<void> {
    this.grantedDomains.clear();
    await chrome.storage.local.set({ [DOMAIN_GRANTS_KEY]: [] });
    this.onChangeCallback?.();
  }

  async ensurePermission(
    tool: ToolDefinition,
    url: string | undefined,
    args: Record<string, unknown>,
    source: ToolExecutionSource,
    previewProvider?: () => Promise<PermissionPreviewData | undefined>
  ): Promise<{ allowed: true } | { allowed: false; error: string; errorCode: "domain_blocked" | "permission_denied" | "permission_timeout" }> {
    await this.load();

    // Direct user actions in Side Panel or scheduled runs bypass interactive confirmation prompts
    // while still respecting blockedUrlPatterns
    const evalResult = evaluatePermissionPolicy(
      this.settings,
      this.grantedDomains,
      tool,
      url
    );

    if (evalResult.status === "allow") {
      return { allowed: true };
    }
    if (evalResult.status === "deny") {
      return {
        allowed: false,
        error: evalResult.reason,
        errorCode: evalResult.errorCode
      };
    }

    if (source === "sidepanel") {
      return { allowed: true };
    }

    const preview = previewProvider ? await previewProvider().catch(() => undefined) : undefined;
    const requestId = `perm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const argsPreview = JSON.stringify(args, (_k, v) =>
      typeof v === "string" && v.length > 200 ? `<string ${v.length} chars>` : v
    ).slice(0, 180);
    const request: PendingPermissionRequest = {
      id: requestId,
      toolName: tool.name,
      riskLevel: tool.riskLevel,
      url: url || "(browser)",
      domain: evalResult.domain || "(browser)",
      argsPreview,
      source,
      createdAt: Date.now(),
      ...(preview ?? {})
    };

    try {
      chrome.notifications?.create?.(requestId, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
        title: t("Browsme Approval Needed"),
        message: t("{tool} on {domain}", { tool: tool.name, domain: request.domain }),
        contextMessage: t("Click to review in the Side Panel"),
        buttons: [{ title: t("Allow once") }, { title: t("Deny") }],
        requireInteraction: true,
        priority: 2
      });
    } catch {
      // Notifications optional
    }

    const allowed = await new Promise<boolean | "timeout">((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        clearNotification(requestId);
        this.onChangeCallback?.();
        resolve("timeout");
      }, PERMISSION_TIMEOUT_MS);

      this.pending.set(requestId, {
        request,
        resolve: (val) => resolve(val),
        timer
      });
      this.onChangeCallback?.();
    });

    if (allowed === "timeout") {
      return {
        allowed: false,
        error: `Permission prompt timed out after ${PERMISSION_TIMEOUT_MS / 1000}s for '${tool.name}' on '${request.domain}'.`,
        errorCode: "permission_timeout"
      };
    }
    if (!allowed) {
      return {
        allowed: false,
        error: `User denied '${tool.name}' on '${request.domain}'.`,
        errorCode: "permission_denied"
      };
    }
    return { allowed: true };
  }

  async resolveRequest(requestId: string, decision: PermissionDecision): Promise<boolean> {
    const waiter = this.pending.get(requestId);
    if (!waiter) return false;
    clearTimeout(waiter.timer);
    this.pending.delete(requestId);
    clearNotification(requestId);

    if (decision === "allow_domain" && waiter.request.domain && waiter.request.domain !== "(browser)") {
      this.grantedDomains.add(waiter.request.domain);
      await chrome.storage.local.set({
        [DOMAIN_GRANTS_KEY]: Array.from(this.grantedDomains)
      });
    }

    waiter.resolve(decision !== "deny");
    this.onChangeCallback?.();
    return true;
  }
}

/** Upgrade settings saved by older builds. */
export function migrateSettings(
  merged: BrowsmeSettings,
  stored: Partial<BrowsmeSettings>
): BrowsmeSettings {
  const from = stored.settingsVersion ?? 1;
  const next = structuredClone(merged);
  if (from < 2) {
    // v2: the status banner (current action + Stop) is on by default so users
    // can always tell the agent is working; it used to be saved as false.
    next.indicators.showStatusBanner = true;
    next.indicators.playNotificationSound = false;
  }
  if (from < 3) {
    // v3: agents work in persistent session tab groups. Auto-closing their tabs
    // after 30s idle closed them while the model was still thinking, and the
    // next step reopened the page in a new tab.
    if (next.indicators.autoCloseAgentTabsSec === 30) next.indicators.autoCloseAgentTabsSec = 0;
  }
  next.settingsVersion = SETTINGS_VERSION;
  return next;
}

function mergeSettings(
  base: BrowsmeSettings,
  patch: Partial<BrowsmeSettings>
): BrowsmeSettings {
  return {
    ...base,
    ...patch,
    bridge: {
      ...base.bridge,
      ...(patch.bridge ?? {})
    },
    indicators: {
      ...base.indicators,
      ...(patch.indicators ?? {})
    }
  };
}
