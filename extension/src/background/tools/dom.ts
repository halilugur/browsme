import {
  scoreFindNodes,
  type AccessibilityFindNode,
  type ToolResult
} from "@browsme/shared";
import type { ToolContext } from "./context.js";

export async function handleReadPage(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;
  const filter = args.filter === "interactive" ? "interactive" : "all";
  const depth = typeof args.depth === "number" ? args.depth : 15;
  const maxChars = typeof args.max_chars === "number" ? args.max_chars : 50_000;
  const refId = typeof args.ref_id === "string" ? args.ref_id : null;

  await ctx.tabs.ensureA11yScript(tabId, frameId);

  const res = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (
      f: string,
      d: number,
      m: number,
      r: string | null,
      redact: boolean
    ) => {
      if (typeof window.__browsmeGenerateAccessibilityTree !== "function") {
        throw new Error("Accessibility tree helper failed to initialize.");
      }
      return window.__browsmeGenerateAccessibilityTree(f, d, m, r, {
        fileInputRefs: true,
        redactMaskedFields: redact
      });
    },
    args: [filter, depth, maxChars, refId, settings.indicators.redactSensitiveFields]
  });

  const payload = res[0]?.result;
  if (!payload) {
    return {
      success: false,
      error: "Failed to generate accessibility tree.",
      errorCode: "tool_execution_failed"
    };
  }
  if (payload.error) {
    return {
      success: false,
      error: payload.error,
      errorCode: "ref_stale"
    };
  }

  return {
    success: true,
    output: payload.pageContent || "(empty page)",
    data: {
      tabId,
      frameId,
      viewport: payload.viewport,
      fileInputRefs: payload.fileInputRefs ?? []
    }
  };
}

export async function handleFind(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const query = typeof args.query === "string" ? args.query.replace(/\s+/g, " ").trim() : "";
  if (!query) {
    return {
      success: false,
      error: "'query' is required.",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const allFrames = Boolean(args.allFrames);
  const targetFrameIds = allFrames
    ? (await ctx.tabs.listFrames(tabId))
        .filter((f) => f.url && !f.url.startsWith("about:blank"))
        .map((f) => f.frameId)
    : [typeof args.frameId === "number" ? args.frameId : 0];

  if (targetFrameIds.length === 0) targetFrameIds.push(0);

  const collectedNodes: AccessibilityFindNode[] = [];
  let truncated = false;

  for (const fid of targetFrameIds) {
    try {
      await ctx.tabs.ensureA11yScript(tabId, fid);
      const res = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [fid] },
        func: (redact: boolean) => {
          if (typeof window.__browsmeGenerateAccessibilityTree !== "function") return null;
          return window.__browsmeGenerateAccessibilityTree("all", null, null, null, {
            findData: true,
            fileInputRefs: true,
            redactMaskedFields: redact
          });
        },
        args: [settings.indicators.redactSensitiveFields]
      });
      const data = res[0]?.result;
      if (data?.findNodes) {
        for (const node of data.findNodes) {
          collectedNodes.push({ ...node, frameId: fid });
        }
        if (data.findTruncated) truncated = true;
      }
    } catch {
      // Some cross-origin frames may reject injection; continue others
    }
  }

  const summary = scoreFindNodes(collectedNodes, query, 20);
  const lines = summary.matches.map(({ node, score }) => {
    const label = node.name ? `"${node.name}"` : "(unnamed)";
    const hints: string[] = [];
    if (node.frameId && node.frameId !== 0) hints.push(`frame=${node.frameId}`);
    if (node.meta && !node.meta.visible) hints.push("hidden");
    if (node.meta?.disabled) hints.push("disabled");
    if (node.placeholder) hints.push(`placeholder="${node.placeholder}"`);
    return `[${node.ref}] ${node.role} ${label} (score=${score.toFixed(2)}${hints.length ? `, ${hints.join(", ")}` : ""})`;
  });

  if (summary.moreMatchesHint) lines.push(summary.moreMatchesHint);
  if (truncated) lines.push("Note: page exceeded 10,000 elements; some deep nodes may be omitted.");

  return {
    success: true,
    output: lines.length ? lines.join("\n") : `No elements matched '${query}'.`,
    data: {
      tabId,
      query,
      totalMatches: summary.totalPositiveMatches,
      matches: summary.matches.map((m) => ({
        ref: m.node.ref,
        role: m.node.role,
        name: m.node.name,
        frameId: m.node.frameId ?? 0,
        score: Number(m.score.toFixed(3)),
        visible: m.node.meta?.visible ?? true,
        inViewport: m.node.meta?.inViewport ?? true
      }))
    }
  };
}

export async function handleFormInput(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const ref = typeof args.ref === "string" ? args.ref.trim() : "";
  const value = args.value;
  if (!ref || value === undefined || value === null) {
    return {
      success: false,
      error: "'ref' and 'value' are required.",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;

  await ctx.tabs.ensureA11yScript(tabId, frameId);

  const pos = await ctx.tabs.resolveElementCoordinate(tabId, ref, frameId).catch(() => null);
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    await ctx.indicators.moveCursor(tabId, pos.x, pos.y, {
      pressed: true,
      label: "Fill input"
    });
  }

  const res = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (targetRef: string, newValue: string | boolean | number) => {
      const entry = window.__browsmeElementMap?.[targetRef];
      let el = entry?.deref();
      if (!el || !el.isConnected) {
        return { ok: false, errorCode: "ref_stale", error: `Element '${targetRef}' not found or removed.` };
      }

      if (el.tagName.toLowerCase() === "label") {
        const forId = (el as HTMLLabelElement).htmlFor;
        const resolved =
          (forId ? document.getElementById(forId) : null) ||
          el.querySelector('input:not([type="hidden"]), textarea, select, [contenteditable="true"]');
        if (resolved) el = resolved;
      }

      el.scrollIntoView({ behavior: "instant", block: "center" });
      const tag = el.tagName.toLowerCase();

      if (tag === "input") {
        const inp = el as HTMLInputElement;
        const type = (inp.type || "text").toLowerCase();
        if (type === "checkbox" || type === "radio") {
          const desired = Boolean(newValue);
          inp.focus();
          if (inp.checked !== desired) {
            inp.click();
          }
          inp.checked = desired;
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          inp.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true, message: `Set ${type} '${targetRef}' to ${desired}.` };
        }
        const nativeSetter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set;
        inp.focus();
        if (nativeSetter) nativeSetter.call(inp, String(newValue));
        else inp.value = String(newValue);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        inp.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, message: `Set input '${targetRef}' value.` };
      }

      if (tag === "textarea") {
        const ta = el as HTMLTextAreaElement;
        const nativeSetter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value"
        )?.set;
        ta.focus();
        if (nativeSetter) nativeSetter.call(ta, String(newValue));
        else ta.value = String(newValue);
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        ta.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, message: `Set textarea '${targetRef}' value.` };
      }

      if (tag === "select") {
        const sel = el as HTMLSelectElement;
        const targetStr = String(newValue);
        let matched = false;
        for (let i = 0; i < sel.options.length; i++) {
          const opt = sel.options[i];
          if (opt && (opt.value === targetStr || opt.text.trim() === targetStr)) {
            sel.selectedIndex = i;
            matched = true;
            break;
          }
        }
        if (!matched) {
          return {
            ok: false,
            errorCode: "invalid_arguments",
            error: `Option '${targetStr}' not found in <select> '${targetRef}'.`
          };
        }
        sel.focus();
        sel.dispatchEvent(new Event("input", { bubbles: true }));
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, message: `Selected '${targetStr}' in '${targetRef}'.` };
      }

      if ((el as HTMLElement).isContentEditable) {
        const editable = el as HTMLElement;
        editable.focus();
        editable.textContent = String(newValue);
        editable.dispatchEvent(new Event("input", { bubbles: true }));
        return { ok: true, message: `Set contenteditable '${targetRef}' text.` };
      }

      return {
        ok: false,
        errorCode: "invalid_arguments",
        error: `Element '${targetRef}' (<${tag}>) is not a supported form control.`
      };
    },
    args: [ref, value as string | boolean | number]
  });

  const outcome = res[0]?.result as
    | { ok: true; message: string }
    | { ok: false; errorCode: string; error: string }
    | undefined;

  if (!outcome?.ok) {
    return {
      success: false,
      error: outcome?.error || "Failed to update form input.",
      errorCode: (outcome?.errorCode as ToolResult["errorCode"]) || "tool_execution_failed"
    };
  }

  return { success: true, output: outcome.message };
}

export async function handleGetPageText(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;
  const maxChars = typeof args.max_chars === "number" ? args.max_chars : 50_000;

  const res = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (limit: number) => {
      const root =
        document.querySelector("article") ||
        document.querySelector("main") ||
        document.querySelector('[role="main"]') ||
        document.body;
      if (!root) return { title: document.title, url: location.href, text: "" };

      const clone = root.cloneNode(true) as Element;
      for (const el of clone.querySelectorAll("script, style, noscript, svg, template")) {
        el.remove();
      }
      const raw = (clone as HTMLElement).innerText || clone.textContent || "";
      const cleaned = raw
        .replace(/\r\n/g, "\n")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

      const truncated = cleaned.length > limit;
      const text = truncated
        ? cleaned.slice(0, limit) + `\n[truncated at ${limit} of ${cleaned.length} chars]`
        : cleaned;

      return { title: document.title, url: location.href, text, length: cleaned.length };
    },
    args: [maxChars]
  });

  const payload = res[0]?.result as
    | { title: string; url: string; text: string; length: number }
    | undefined;

  if (!payload) {
    return {
      success: false,
      error: "Failed to extract page text.",
      errorCode: "tool_execution_failed"
    };
  }

  return {
    success: true,
    output: payload.text || "(no text content)",
    data: {
      tabId,
      frameId,
      title: payload.title,
      url: payload.url,
      length: payload.length
    }
  };
}

export async function handleJavascriptTool(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const code = typeof args.text === "string" ? args.text : "";
  if (!code.trim()) {
    return {
      success: false,
      error: "'text' JavaScript code is required.",
      errorCode: "invalid_arguments"
    };
  }
  if (args.action !== undefined && args.action !== "javascript_exec") {
    return {
      success: false,
      error: "'action' must be 'javascript_exec'.",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const frameId = typeof args.frameId === "number" ? args.frameId : 0;

  if (frameId === 0) {
    const evalRes = await ctx.cdp.evaluate(tabId, code, {
      awaitPromise: true,
      returnByValue: true,
      replMode: true
    });
    if (evalRes.error) {
      return {
        success: false,
        error: evalRes.error,
        errorCode: "tool_execution_failed"
      };
    }
    const serialized =
      evalRes.value === undefined
        ? "undefined"
        : typeof evalRes.value === "string"
          ? evalRes.value
          : JSON.stringify(evalRes.value, null, 2);
    return {
      success: true,
      output: serialized,
      data: { value: evalRes.value }
    };
  }

  // Specific iframe execution in MAIN world
  const execRes = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world: "MAIN",
    func: async (src: string) => {
      try {
        const fn = new Function(`return (async () => { ${src} })()`);
        const value = await fn();
        return { ok: true, value };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.stack || err.message : String(err)
        };
      }
    },
    args: [code]
  });

  const out = execRes[0]?.result as
    | { ok: true; value: unknown }
    | { ok: false; error: string }
    | undefined;
  if (!out?.ok) {
    return {
      success: false,
      error: out?.error || "Script execution failed in iframe.",
      errorCode: "tool_execution_failed"
    };
  }

  return {
    success: true,
    output:
      out.value === undefined
        ? "undefined"
        : typeof out.value === "string"
          ? out.value
          : JSON.stringify(out.value, null, 2),
    data: { value: out.value, frameId }
  };
}
