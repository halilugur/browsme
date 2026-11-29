import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type BrowsmeSettings } from "@browsme/shared";
import { evaluatePermissionPolicy, migrateSettings } from "../src/background/permissions.js";

describe("Permission policy evaluation", () => {
  const mkSettings = (patch: Partial<BrowsmeSettings> = {}): BrowsmeSettings => ({
    ...structuredClone(DEFAULT_SETTINGS),
    ...patch
  });

  it("denies blocked URLs even in autonomous mode", () => {
    const settings = mkSettings({
      permissionMode: "autonomous",
      blockedUrlPatterns: ["bank.example.com/*"]
    });
    const res = evaluatePermissionPolicy(
      settings,
      new Set(),
      { name: "read_page", riskLevel: "read" },
      "https://bank.example.com/account"
    );
    expect(res.status).toBe("deny");
    if (res.status === "deny") {
      expect(res.errorCode).toBe("domain_blocked");
    }
  });

  it("allows allowlisted URLs even in ask_per_domain mode", () => {
    const settings = mkSettings({
      permissionMode: "ask_per_domain",
      allowedUrlPatterns: ["localhost/*"]
    });
    const res = evaluatePermissionPolicy(
      settings,
      new Set(),
      { name: "javascript_tool", riskLevel: "sensitive" },
      "http://localhost:3000/app"
    );
    expect(res.status).toBe("allow");
  });

  it("prompts only for sensitive tools in confirm_sensitive mode", () => {
    const settings = mkSettings({ permissionMode: "confirm_sensitive" });
    const readRes = evaluatePermissionPolicy(
      settings,
      new Set(),
      { name: "read_page", riskLevel: "read" },
      "https://example.com"
    );
    expect(readRes.status).toBe("allow");

    const jsRes = evaluatePermissionPolicy(
      settings,
      new Set(),
      { name: "javascript_tool", riskLevel: "sensitive" },
      "https://example.com"
    );
    expect(jsRes.status).toBe("prompt");
  });

  it("remembers domain grants in ask_per_domain mode", () => {
    const settings = mkSettings({ permissionMode: "ask_per_domain" });
    const ungranted = evaluatePermissionPolicy(
      settings,
      new Set(),
      { name: "read_page", riskLevel: "read" },
      "https://docs.example.com/page"
    );
    expect(ungranted.status).toBe("prompt");

    const granted = evaluatePermissionPolicy(
      settings,
      new Set(["docs.example.com"]),
      { name: "read_page", riskLevel: "read" },
      "https://docs.example.com/page"
    );
    expect(granted.status).toBe("allow");
  });

  it("migrates v1 settings so the status banner turns on once", () => {
    const stored = { indicators: { ...DEFAULT_SETTINGS.indicators, showStatusBanner: false } };
    const merged = { ...structuredClone(DEFAULT_SETTINGS), ...stored } as BrowsmeSettings;
    const migrated = migrateSettings(merged, stored as Partial<BrowsmeSettings>);
    expect(migrated.indicators.showStatusBanner).toBe(true);
    expect(migrated.settingsVersion).toBe(3);
    // A user who turns it off again on v2 keeps it off
    const v2 = { ...migrated, indicators: { ...migrated.indicators, showStatusBanner: false } };
    expect(migrateSettings(v2, v2).indicators.showStatusBanner).toBe(false);
  });
});
