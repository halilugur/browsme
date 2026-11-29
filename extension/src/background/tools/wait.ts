import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

function matchesUrlCondition(currentUrl: string, pattern: string): boolean {
  const p = pattern.trim();
  if (!p) return true;
  if (p.includes("*")) {
    const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(escaped, "i").test(currentUrl);
  }
  return currentUrl.toLowerCase().includes(p.toLowerCase());
}

export async function handleWaitFor(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const selector = typeof args.selector === "string" ? args.selector.trim() : "";
  const state =
    typeof args.state === "string" &&
    ["visible", "attached", "hidden", "detached"].includes(args.state)
      ? (args.state as "visible" | "attached" | "hidden" | "detached")
      : "visible";
  const text = typeof args.text === "string" ? args.text : "";
  const urlPattern = typeof args.url === "string" ? args.url.trim() : "";
  const networkIdle = Boolean(args.networkIdle);
  const idleMs = Math.max(100, Math.min(10_000, Number(args.idleMs ?? 500)));
  const timeoutMs = Math.max(200, Math.min(60_000, Number(args.timeoutMs ?? 15_000)));
  const pollMs = Math.max(50, Math.min(2000, Number(args.pollMs ?? 150)));

  if (!selector && !text && !urlPattern && !networkIdle) {
    return {
      success: false,
      error: "Provide at least one wait condition: 'selector', 'text', 'url', or 'networkIdle: true'.",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;

  if (networkIdle) {
    await ctx.cdp.attach(tabId);
  }

  const start = Date.now();
  const deadline = start + timeoutMs;
  let lastReason = "Condition not satisfied yet";

  while (Date.now() <= deadline) {
    if (ctx.signal.aborted) {
      return {
        success: false,
        error: "Wait aborted by user.",
        errorCode: "aborted"
      };
    }

    let ok = true;

    if (urlPattern) {
      const freshTab = await chrome.tabs.get(tabId);
      const curUrl = freshTab.url || "";
      if (!matchesUrlCondition(curUrl, urlPattern)) {
        ok = false;
        lastReason = `URL '${curUrl}' does not match '${urlPattern}'`;
      }
    }

    if (ok && (selector || text)) {
      const evalRes = await chrome.scripting
        .executeScript({
          target: { tabId },
          func: (sel: string, expectedState: string, expectedText: string) => {
            const queryWithShadows = (q: string): Element | null => {
              try {
                const direct = document.querySelector(q);
                if (direct) return direct;
              } catch {
                // Ignore invalid selector here
              }
              const queue: Array<Document | ShadowRoot> = [document];
              while (queue.length > 0) {
                const root = queue.shift()!;
                try {
                  const hit = root.querySelector(q);
                  if (hit) return hit;
                } catch {
                  return null;
                }
                const all = root.querySelectorAll("*");
                for (let i = 0; i < all.length; i++) {
                  const sr = (all[i] as HTMLElement).shadowRoot;
                  if (sr) queue.push(sr);
                }
              }
              return null;
            };

            const isElemVisible = (el: Element): boolean => {
              const cs = getComputedStyle(el);
              if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") {
                return false;
              }
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };

            if (sel) {
              try {
                document.createDocumentFragment().querySelector(sel);
              } catch (err) {
                // An invalid selector made 'detached'/'hidden' waits succeed instantly.
                return {
                  ok: false,
                  invalidSelector: true,
                  reason: `Invalid CSS selector '${sel}': ${err instanceof Error ? err.message : String(err)}`
                };
              }
              const el = queryWithShadows(sel);
              if (expectedState === "attached" && !el) {
                return { ok: false, reason: `Selector '${sel}' not attached` };
              }
              if (expectedState === "detached" && el) {
                return { ok: false, reason: `Selector '${sel}' still attached` };
              }
              if (expectedState === "visible" && (!el || !isElemVisible(el))) {
                return { ok: false, reason: `Selector '${sel}' not visible` };
              }
              if (expectedState === "hidden" && el && isElemVisible(el)) {
                return { ok: false, reason: `Selector '${sel}' still visible` };
              }
            }

            if (expectedText) {
              const bodyText = document.body?.innerText || document.body?.textContent || "";
              if (!bodyText.includes(expectedText)) {
                return { ok: false, reason: `Text '${expectedText}' not found on page` };
              }
            }

            return { ok: true, reason: "DOM conditions met" };
          },
          args: [selector, state, text]
        })
        .catch((err) => [{ result: { ok: false, reason: String(err) } }]);

      const domStatus = evalRes[0]?.result as
        | { ok: boolean; reason: string; invalidSelector?: boolean }
        | undefined;
      if (domStatus?.invalidSelector) {
        return { success: false, error: domStatus.reason, errorCode: "invalid_arguments" };
      }
      if (!domStatus?.ok) {
        ok = false;
        lastReason = domStatus?.reason || "DOM condition pending";
      }
    }

    if (ok && networkIdle) {
      const net = ctx.cdp.getNetworkActivity(tabId);
      const quietForMs = net.lastActivityAt > 0 ? Date.now() - net.lastActivityAt : Date.now() - start;
      if (net.inFlight > 0 || quietForMs < idleMs) {
        ok = false;
        lastReason = `Network busy (${net.inFlight} in-flight, quiet ${quietForMs}ms/${idleMs}ms)`;
      }
    }

    if (ok) {
      const elapsedMs = Date.now() - start;
      const tabAfter = await chrome.tabs.get(tabId);
      return {
        success: true,
        output: `Wait condition satisfied in ${elapsedMs}ms.`,
        data: {
          tabId,
          elapsedMs,
          url: tabAfter.url,
          ...(selector ? { selector, state } : {}),
          ...(text ? { text } : {}),
          ...(networkIdle ? { networkIdle: true } : {})
        }
      };
    }

    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
  }

  return {
    success: false,
    error: `wait_for timed out after ${timeoutMs}ms: ${lastReason}.`,
    errorCode: "tool_execution_failed"
  };
}
