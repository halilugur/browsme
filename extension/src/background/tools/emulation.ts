import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

interface DevicePreset {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
  touch: boolean;
  userAgent: string;
}

const PRESETS: Record<string, DevicePreset> = {
  iphone_15: {
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    mobile: true,
    touch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
  },
  pixel_8: {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    touch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
  },
  ipad_pro: {
    width: 1024,
    height: 1366,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
  },
  desktop_hd: {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
    touch: false,
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
  }
};

const NETWORK_PROFILES: Record<
  string,
  { offline: boolean; latency: number; downloadThroughput: number; uploadThroughput: number }
> = {
  online: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  slow_3g: { offline: false, latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000 },
  fast_3g: { offline: false, latency: 562, downloadThroughput: 180_000, uploadThroughput: 84_375 },
  "4g": { offline: false, latency: 70, downloadThroughput: 4_000_000, uploadThroughput: 3_000_000 }
};

export async function handleEmulateDevice(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = args.action === "reset" ? "reset" : "set";
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;

  if (action === "reset") {
    await Promise.allSettled([
      ctx.cdp.sendCommand(tabId, "Emulation.clearDeviceMetricsOverride"),
      ctx.cdp.sendCommand(tabId, "Emulation.setTouchEmulationEnabled", { enabled: false }),
      ctx.cdp.sendCommand(tabId, "Emulation.setUserAgentOverride", { userAgent: "" }),
      ctx.cdp.sendCommand(tabId, "Emulation.setEmulatedMedia", { features: [] }),
      ctx.cdp.sendCommand(tabId, "Emulation.clearGeolocationOverride"),
      ctx.cdp.sendCommand(tabId, "Emulation.setTimezoneOverride", { timezoneId: "" }),
      ctx.cdp.sendCommand(tabId, "Emulation.setLocaleOverride", { locale: "" }),
      ctx.cdp.sendCommand(tabId, "Network.emulateNetworkConditions", NETWORK_PROFILES.online!)
    ]);
    ctx.cdp.setPinned(tabId, "emulation", false);
    return {
      success: true,
      output: `Cleared all device/media/network/geolocation emulation on tab ${tabId}.`,
      data: { tabId, action: "reset" }
    };
  }

  const applied: Record<string, unknown> = { tabId, action: "set" };
  const warnings: string[] = [];
  const preset =
    typeof args.preset === "string" && PRESETS[args.preset] ? PRESETS[args.preset] : undefined;

  const width = typeof args.width === "number" ? args.width : preset?.width;
  const height = typeof args.height === "number" ? args.height : preset?.height;
  const dpr =
    typeof args.deviceScaleFactor === "number"
      ? args.deviceScaleFactor
      : (preset?.deviceScaleFactor ?? 1);
  const mobile =
    typeof args.mobile === "boolean" ? args.mobile : (preset?.mobile ?? false);
  const touch =
    typeof args.touch === "boolean" ? args.touch : (preset?.touch ?? mobile);
  const userAgent =
    typeof args.userAgent === "string" ? args.userAgent : preset?.userAgent;
  const locale =
    typeof args.locale === "string" && args.locale.trim() ? args.locale.trim() : undefined;
  const timezoneId =
    typeof args.timezoneId === "string" && args.timezoneId.trim() ? args.timezoneId.trim() : undefined;

  if (preset) applied.preset = args.preset;

  if (width !== undefined && height !== undefined) {
    await ctx.cdp.sendCommand(tabId, "Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile
    });
    await ctx.cdp.sendCommand(tabId, "Emulation.setTouchEmulationEnabled", {
      enabled: touch
    });
    applied.viewport = { width, height, deviceScaleFactor: dpr, mobile, touch };
  } else if (typeof args.touch === "boolean") {
    await ctx.cdp.sendCommand(tabId, "Emulation.setTouchEmulationEnabled", {
      enabled: args.touch
    });
    applied.touch = args.touch;
  }

  if (userAgent || locale) {
    await ctx.cdp.sendCommand(tabId, "Emulation.setUserAgentOverride", {
      userAgent: userAgent || "",
      ...(locale ? { acceptLanguage: locale } : {})
    });
    if (userAgent) applied.userAgent = userAgent;
    if (locale) applied.acceptLanguage = locale;
  }

  const features: Array<{ name: string; value: string }> = [];
  if (typeof args.colorScheme === "string") {
    features.push({ name: "prefers-color-scheme", value: args.colorScheme });
    applied.colorScheme = args.colorScheme;
  }
  if (typeof args.reducedMotion === "string") {
    features.push({ name: "prefers-reduced-motion", value: args.reducedMotion });
    applied.reducedMotion = args.reducedMotion;
  }
  if (features.length > 0) {
    await ctx.cdp.sendCommand(tabId, "Emulation.setEmulatedMedia", { features });
  }

  if (args.geolocation && typeof args.geolocation === "object") {
    const geo = args.geolocation as { latitude?: unknown; longitude?: unknown; accuracy?: unknown };
    if (typeof geo.latitude === "number" && typeof geo.longitude === "number") {
      await ctx.cdp.sendCommand(tabId, "Emulation.setGeolocationOverride", {
        latitude: geo.latitude,
        longitude: geo.longitude,
        accuracy: typeof geo.accuracy === "number" ? geo.accuracy : 50
      });
      applied.geolocation = {
        latitude: geo.latitude,
        longitude: geo.longitude,
        accuracy: typeof geo.accuracy === "number" ? geo.accuracy : 50
      };
    }
  }

  const isTrustedClientError = (err: unknown): boolean => {
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    return msg.includes("trusted clients") || msg.includes("not allowed") || msg.includes("unsupported");
  };

  if (timezoneId) {
    try {
      await ctx.cdp.sendCommand(tabId, "Emulation.setTimezoneOverride", { timezoneId });
      applied.timezoneId = timezoneId;
    } catch (err) {
      if (isTrustedClientError(err)) {
        warnings.push("timezoneId override is restricted by Chrome for chrome.debugger extensions");
      } else {
        throw err;
      }
    }
  }

  if (locale) {
    try {
      await ctx.cdp.sendCommand(tabId, "Emulation.setLocaleOverride", { locale });
      applied.locale = locale;
    } catch (err) {
      if (isTrustedClientError(err)) {
        warnings.push(
          "locale ICU override is restricted by Chrome for chrome.debugger extensions; applied via Accept-Language header"
        );
      } else {
        throw err;
      }
    }
  }

  if (typeof args.network === "string" && NETWORK_PROFILES[args.network]) {
    await ctx.cdp.sendCommand(
      tabId,
      "Network.emulateNetworkConditions",
      NETWORK_PROFILES[args.network]
    );
    applied.network = args.network;
  }

  if (warnings.length > 0) {
    applied.warnings = warnings;
  }

  // Emulation lives only as long as the debugger session; keep it attached
  // (no idle auto-detach) until emulate_device {action:"reset"} or Stop.
  ctx.cdp.setPinned(tabId, "emulation", true);

  const summary =
    Object.keys(applied)
      .filter((k) => k !== "tabId" && k !== "action" && k !== "warnings")
      .join(", ") || "none";

  return {
    success: true,
    output:
      `Applied emulation on tab ${tabId}: ${summary}.` +
      (warnings.length ? ` Warnings: ${warnings.join("; ")}` : ""),
    data: applied
  };
}
