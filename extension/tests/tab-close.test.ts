import { afterEach, describe, expect, it, vi } from "vitest";
import { TabManager } from "../src/background/tabs.js";

function installMinimalChrome(remove: (ids: number[]) => Promise<void>) {
  (globalThis as unknown as { chrome: unknown }).chrome = {
    tabs: { remove: vi.fn(remove) },
    storage: { session: { set: vi.fn(async () => {}), get: vi.fn(async () => ({})) } },
    runtime: { lastError: undefined }
  };
}

describe("TabManager.closeTabs", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the before-close hook (beforeunload auto-accept) before removing tabs", async () => {
    const order: string[] = [];
    installMinimalChrome(async () => {
      order.push("remove");
    });
    const tabs = new TabManager();
    tabs.setBeforeCloseHook(async (ids) => {
      order.push(`hook:${ids.join(",")}`);
    });
    await tabs.closeTabs([7, 8]);
    expect(order).toEqual(["hook:7,8", "remove"]);
  });

  it("fails with a clear error instead of hanging when a 'Leave site?' prompt blocks the close", async () => {
    vi.useFakeTimers();
    installMinimalChrome(() => new Promise<void>(() => {})); // never resolves
    const tabs = new TabManager();
    tabs.closeTimeoutMs = 1000;
    const undo = vi.fn();
    tabs.setBeforeCloseHook(async () => undo);
    const p = tabs.closeTabs([42]);
    const assertion = expect(p).rejects.toThrow(/did not close within 1s.*Leave site/);
    await vi.advanceTimersByTimeAsync(1100);
    await assertion;
    // The armed auto-accept is withdrawn so a later user close still gets the prompt.
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("does not undo the hook when the tabs close normally", async () => {
    installMinimalChrome(async () => {});
    const tabs = new TabManager();
    const undo = vi.fn();
    tabs.setBeforeCloseHook(async () => undo);
    await tabs.closeTabs([1]);
    expect(undo).not.toHaveBeenCalled();
  });
});
