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

  if (args.source === "accessibility") {
    if (frameId !== 0) {
      return {
        success: false,
        error: "source 'accessibility' supports the main frame only; use source 'dom' with frameId.",
        errorCode: "invalid_arguments"
      };
    }
    const ax = await ctx.cdp.getAccessibilityTreeText(tabId, {
      interactiveOnly: filter === "interactive",
      maxChars,
      maxDepth: typeof args.depth === "number" ? args.depth : 40
    });
    return {
      success: true,
      output: ax.text || "(empty accessibility tree)",
      data: { tabId, frameId: 0, source: "accessibility", interactiveRefs: ax.refs }
    };
  }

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
          const desired =
            typeof newValue === "string" ? !["false", "0", "off", ""].includes(newValue.toLowerCase()) : Boolean(newValue);
          inp.focus();
          if (inp.checked === desired) {
            return { ok: true, message: `${type} '${targetRef}' already ${desired}.` };
          }
          // click() toggles and fires input/change itself; dispatching them again
          // made toggle-on-change handlers run twice and flip the state back.
          inp.click();
          if (inp.checked !== desired) {
            inp.checked = desired;
            inp.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            inp.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
          }
          return { ok: true, message: `Set ${type} '${targetRef}' to ${inp.checked}.` };
        }
        if (type === "file") {
          return {
            ok: false,
            errorCode: "invalid_arguments",
            error: `'${targetRef}' is a file input; use file_upload instead of form_input.`
          };
        }
        const nativeSetter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set;
        inp.focus();
        if (nativeSetter) nativeSetter.call(inp, String(newValue));
        else inp.value = String(newValue);
        inp.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            composed: true,
            data: String(newValue),
            inputType: "insertText"
          })
        );
        inp.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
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
        ta.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            composed: true,
            data: String(newValue),
            inputType: "insertText"
          })
        );
        ta.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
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
        sel.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        sel.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        return { ok: true, message: `Selected '${targetStr}' in '${targetRef}'.` };
      }

      if ((el as HTMLElement).isContentEditable) {
        const editable = el as HTMLElement;
        editable.focus();
        // Rich editors (ProseMirror, Lexical, Draft.js, Slate) ignore direct
        // textContent writes and revert them; go through the editing pipeline.
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(editable);
        sel?.removeAllRanges();
        sel?.addRange(range);
        let inserted = false;
        try {
          inserted = document.execCommand("insertText", false, String(newValue));
        } catch {
          inserted = false;
        }
        if (!inserted || (editable.innerText || "").trim() !== String(newValue).trim()) {
          editable.textContent = String(newValue);
          editable.dispatchEvent(
            new InputEvent("input", {
              bubbles: true,
              composed: true,
              data: String(newValue),
              inputType: "insertText"
            })
          );
        }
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
      // Prefer the main landmark; a lone <article> is a good content root, but on
      // feeds/listings (many articles) the first one is only a fragment.
      const articles = document.querySelectorAll("article");
      const root =
        (document.querySelector("main") as HTMLElement | null) ||
        (document.querySelector('[role="main"]') as HTMLElement | null) ||
        (articles.length === 1 ? (articles[0] as HTMLElement) : null) ||
        document.body;
      if (!root) return { title: document.title, url: location.href, text: "", length: 0 };

      // innerText must be read from the live (rendered) element: on a detached
      // clone it degrades to textContent, losing every line break and including
      // hidden text. Rendered innerText already skips script/style/hidden nodes.
      let raw = root.innerText || "";
      if (!raw.trim()) raw = root.textContent || "";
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
      returnByValue: true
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

  // iframe: tag the frame's MAIN world, then evaluate through its CDP execution
  // context (same REPL semantics as the top frame, and immune to page CSP).
  const mark = `bfm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world: "MAIN",
    func: (m: string) => {
      (globalThis as unknown as { __browsmeFrameMark?: string }).__browsmeFrameMark = m;
    },
    args: [mark]
  });
  const found = await ctx.cdp.findExecutionContextByMark(tabId, mark).catch(() => undefined);
  if (found !== undefined) {
    const evalRes = await ctx.cdp.evaluate(tabId, code, {
      awaitPromise: true,
      returnByValue: true,
      contextId: found.contextId,
      sessionId: found.sessionId
    });
    if (evalRes.error) {
      return { success: false, error: evalRes.error, errorCode: "tool_execution_failed" };
    }
    return {
      success: true,
      output:
        evalRes.value === undefined
          ? "undefined"
          : typeof evalRes.value === "string"
            ? evalRes.value
            : JSON.stringify(evalRes.value, null, 2),
      data: { value: evalRes.value, frameId, method: "cdp_context" }
    };
  }

  // Fallback when no CDP context was found (e.g. Chrome < 125 without OOPIF sessions).
  // Try the code as an expression first (REPL-like), then as a function body.
  const execRes = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world: "MAIN",
    func: async (src: string) => {
      try {
        let fn: () => unknown;
        const expr = src.trim().replace(/;+\s*$/, "");
        try {
          fn = new Function(`return (async () => (${expr}\n))()`) as () => unknown;
        } catch {
          fn = new Function(`return (async () => { ${src}\n })()`) as () => unknown;
        }
        const value = await fn();
        return { ok: true, value };
      } catch (err) {
        const msg = err instanceof Error ? err.stack || err.message : String(err);
        return {
          ok: false,
          error: /unsafe-eval|Content Security Policy/i.test(msg)
            ? `${msg}\n(This cross-origin iframe's CSP blocks eval and it is not reachable through the tab's debugger session.)`
            : msg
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
    data: { value: out.value, frameId, method: "scripting_main_world" }
  };
}

export async function handleExtractTable(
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
  const ref = typeof args.ref === "string" ? args.ref.trim() : "";
  const selector = typeof args.selector === "string" ? args.selector.trim() : "";
  const index = typeof args.index === "number" && args.index >= 0 ? Math.floor(args.index) : 0;
  const maxRows = Math.max(1, Math.min(1000, Number(args.maxRows ?? 100)));
  const includeLinks = Boolean(args.includeLinks);

  if (ref) {
    await ctx.tabs.ensureA11yScript(tabId, frameId);
  }

  const res = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (
      refArg: string,
      selectorArg: string,
      tableIndex: number,
      rowLimit: number,
      withLinks: boolean
    ) => {
      const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
      const queryAllWithShadows = (sel: string): Element[] => {
        const out: Element[] = [];
        const visit = (root: Document | ShadowRoot) => {
          try {
            out.push(...Array.from(root.querySelectorAll(sel)));
          } catch {
            // Ignore invalid selector
          }
          const all = root.querySelectorAll("*");
          for (let i = 0; i < all.length; i++) {
            const sr = (all[i] as HTMLElement).shadowRoot;
            if (sr) visit(sr);
          }
        };
        visit(document);
        return out;
      };

      const tables = queryAllWithShadows('table, [role="table"], [role="grid"]');
      let target: Element | null = null;

      if (refArg) {
        const el = window.__browsmeElementMap?.[refArg]?.deref() ?? null;
        if (!el || !el.isConnected) {
          return { ok: false, errorCode: "ref_stale", error: `Element '${refArg}' not found or disconnected.` };
        }
        target = el.closest('table, [role="table"], [role="grid"]') || el;
      } else if (selectorArg) {
        const hits = queryAllWithShadows(selectorArg);
        target = hits[0] ?? null;
        if (!target) {
          return { ok: false, errorCode: "element_not_found", error: `No table matched selector '${selectorArg}'.` };
        }
      } else {
        target = tables[tableIndex] ?? null;
        if (!target) {
          return {
            ok: false,
            errorCode: "element_not_found",
            error:
              tables.length === 0
                ? "No <table> or ARIA [role='table'/'grid'] found on page."
                : `Table index ${tableIndex} out of range (found ${tables.length}).`
          };
        }
      }

      let headers: string[] = [];
      const rawRows: string[][] = [];
      const links: Array<Array<{ text: string; href: string }>> = [];

      if (target.tagName.toLowerCase() === "table") {
        const tableEl = target as HTMLTableElement;
        const theadRow = tableEl.tHead?.rows?.[0];
        if (theadRow) {
          headers = Array.from(theadRow.cells).map((c) => clean(c.textContent));
        }

        const allRows = Array.from(tableEl.rows);
        for (const row of allRows) {
          if (theadRow && row === theadRow) continue;
          const cells = Array.from(row.cells);
          if (headers.length === 0 && cells.length > 0 && cells.every((c) => c.tagName.toLowerCase() === "th")) {
            headers = cells.map((c) => clean(c.textContent));
            continue;
          }
          if (rawRows.length >= rowLimit) break;

          const rowVals: string[] = [];
          const rowLinks: Array<{ text: string; href: string }> = [];
          for (const cell of cells) {
            const val = clean(cell.textContent);
            const span = Math.max(1, (cell as HTMLTableCellElement).colSpan || 1);
            for (let s = 0; s < span; s++) rowVals.push(val);
            if (withLinks) {
              for (const a of Array.from(cell.querySelectorAll("a[href]"))) {
                rowLinks.push({
                  text: clean(a.textContent),
                  href: (a as HTMLAnchorElement).href
                });
              }
            }
          }
          if (rowVals.length > 0) {
            rawRows.push(rowVals);
            if (withLinks) links.push(rowLinks);
          }
        }
      } else {
        const rowEls = Array.from(target.querySelectorAll('[role="row"]'));
        for (const rowEl of rowEls) {
          const headerCells = Array.from(rowEl.querySelectorAll('[role="columnheader"]'));
          if (headers.length === 0 && headerCells.length > 0) {
            headers = headerCells.map((c) => clean(c.textContent));
            continue;
          }
          if (rawRows.length >= rowLimit) break;
          const dataCells = Array.from(rowEl.querySelectorAll('[role="cell"], [role="gridcell"], [role="rowheader"]'));
          if (dataCells.length === 0) continue;
          rawRows.push(dataCells.map((c) => clean(c.textContent)));
          if (withLinks) {
            const rowLinks: Array<{ text: string; href: string }> = [];
            for (const c of dataCells) {
              for (const a of Array.from(c.querySelectorAll("a[href]"))) {
                rowLinks.push({
                  text: clean(a.textContent),
                  href: (a as HTMLAnchorElement).href
                });
              }
            }
            links.push(rowLinks);
          }
        }
      }

      const maxCols = Math.max(headers.length, ...rawRows.map((r) => r.length), 0);
      const normalizedHeaders = Array.from({ length: maxCols }, (_, i) => headers[i] || `col_${i + 1}`);
      const rows = rawRows.map((r) => {
        const obj: Record<string, string> = {};
        for (let i = 0; i < normalizedHeaders.length; i++) {
          obj[normalizedHeaders[i]!] = r[i] ?? "";
        }
        return obj;
      });

      return {
        ok: true,
        tableCount: tables.length,
        headers: normalizedHeaders,
        rows,
        rawRows,
        ...(withLinks ? { links } : {}),
        rowCount: rows.length,
        truncated: rawRows.length >= rowLimit
      };
    },
    args: [ref, selector, index, maxRows, includeLinks]
  });

  const out = res[0]?.result as
    | {
        ok: true;
        tableCount: number;
        headers: string[];
        rows: Array<Record<string, string>>;
        rawRows: string[][];
        links?: Array<Array<{ text: string; href: string }>>;
        rowCount: number;
        truncated: boolean;
      }
    | { ok: false; errorCode: string; error: string }
    | undefined;

  if (!out?.ok) {
    return {
      success: false,
      error: out?.error || "Failed to extract table.",
      errorCode: (out?.errorCode as ToolResult["errorCode"]) || "tool_execution_failed"
    };
  }

  return {
    success: true,
    output: JSON.stringify(
      { headers: out.headers, rowCount: out.rowCount, rows: out.rows },
      null,
      2
    ),
    data: {
      tabId,
      frameId,
      tableCount: out.tableCount,
      headers: out.headers,
      rows: out.rows,
      rawRows: out.rawRows,
      ...(out.links ? { links: out.links } : {}),
      rowCount: out.rowCount,
      truncated: out.truncated
    }
  };
}
