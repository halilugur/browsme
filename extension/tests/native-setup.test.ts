import { describe, expect, it } from "vitest";
import { OFFICIAL_STORE_EXTENSION_IDS, mergeAllowedOrigins } from "@browsme/bridge";
import { classifyNativeError, nativeSetupCommands } from "../src/ui/nativeSetup.js";

const STORE_ID = "cbjbmjpabcdefghijklmnopabcdefghi";
const DEV_ID = "iolggfljgfhgjjbnhgionfnmobfmddjn";

describe("native host setup guidance", () => {
  it("classifies Chrome's native messaging errors", () => {
    expect(classifyNativeError("Access to the specified native messaging host is forbidden.")).toBe("forbidden");
    expect(classifyNativeError("Specified native messaging host not found.")).toBe("missing");
    expect(classifyNativeError("Native host has exited.")).toBeNull();
    expect(classifyNativeError(undefined)).toBeNull();
  });

  it("builds an ID-specific registration command", () => {
    expect(nativeSetupCommands("forbidden", STORE_ID)).toEqual([
      `node bridge/dist/installNativeHost.js --extension-id ${STORE_ID}`
    ]);
    const full = nativeSetupCommands("missing", STORE_ID);
    expect(full[0]).toContain("git clone");
    expect(full.at(-1)).toContain(`--extension-id ${STORE_ID}`);
  });

  it("keeps previously allowed extensions when registering a new one", () => {
    const existing = JSON.stringify({ allowed_origins: [`chrome-extension://${DEV_ID}/`] });
    expect(mergeAllowedOrigins(existing, [STORE_ID])).toEqual([
      `chrome-extension://${DEV_ID}/`,
      `chrome-extension://${STORE_ID}/`
    ]);
    expect(mergeAllowedOrigins(null, [STORE_ID, STORE_ID])).toEqual([`chrome-extension://${STORE_ID}/`]);
    expect(mergeAllowedOrigins("{not json", [DEV_ID])).toEqual([`chrome-extension://${DEV_ID}/`]);
    expect(() => mergeAllowedOrigins(null, ["Not-An-Id"])).toThrow(/Invalid Chrome extension ID/);
  });

  it("always allows the official Chrome Web Store build", () => {
    expect(OFFICIAL_STORE_EXTENSION_IDS).toContain("cbjbmjpmlcicmiinpgjfdhopmdpkbkjj");
    for (const id of OFFICIAL_STORE_EXTENSION_IDS) expect(id).toMatch(/^[a-p]{32}$/);
  });
});
