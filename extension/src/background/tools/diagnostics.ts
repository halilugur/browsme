import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

export async function handleReadConsoleMessages(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  await ctx.cdp.attach(tabId);

  const clear = Boolean(args.clear);
  const onlyErrors = Boolean(args.onlyErrors);
  const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, args.limit)) : 100;
  const pattern = typeof args.pattern === "string" ? args.pattern : undefined;

  let items = ctx.cdp.getConsoleMessages(tabId, clear);
  if (onlyErrors) {
    items = items.filter((m) => m.type === "error" || m.type === "exception");
  }
  if (pattern) {
    let re: RegExp | null = null;
    try {
      re = new RegExp(pattern, "i");
    } catch {
      re = null;
    }
    items = items.filter((m) =>
      re ? re.test(m.text) : m.text.toLowerCase().includes(pattern.toLowerCase())
    );
  }

  const sliced = items.slice(-limit);
  const lines = sliced.map(
    (m) =>
      `[${new Date(m.timestamp).toISOString()}] (${m.type}) ${m.text}${m.url ? ` — ${m.url}:${m.lineNumber ?? 0}` : ""}`
  );

  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No matching console messages captured.",
    data: { tabId, count: sliced.length, messages: sliced }
  };
}

export async function handleReadNetworkRequests(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  await ctx.cdp.attach(tabId);

  const clear = Boolean(args.clear);
  const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, args.limit)) : 100;
  const urlPattern = typeof args.urlPattern === "string" ? args.urlPattern.toLowerCase() : undefined;

  let items = ctx.cdp.getNetworkRequests(tabId, clear);
  if (urlPattern) {
    items = items.filter((r) => r.url.toLowerCase().includes(urlPattern));
  }

  const sliced = items.slice(-limit);
  const lines = sliced.map(
    (r) =>
      `[${r.requestId}] ${r.method} ${r.status ?? (r.failure ? `ERR(${r.failure})` : "pending")} ${r.url}`
  );

  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No matching network requests captured.",
    data: { tabId, count: sliced.length, requests: sliced }
  };
}

export async function handleReadNetworkResponse(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const reqIdArg = typeof args.requestId === "string" ? args.requestId.trim() : "";
  const urlPattern = typeof args.urlPattern === "string" ? args.urlPattern.trim().toLowerCase() : "";
  if (!reqIdArg && !urlPattern) {
    return {
      success: false,
      error: "Provide 'requestId' or 'urlPattern' to inspect a network response.",
      errorCode: "invalid_arguments"
    };
  }

  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  await ctx.cdp.attach(tabId);

  const requests = ctx.cdp.getNetworkRequests(tabId, false);
  const target = reqIdArg
    ? [...requests].reverse().find((r) => r.requestId === reqIdArg)
    : [...requests].reverse().find((r) => r.url.toLowerCase().includes(urlPattern));

  const targetId = target?.requestId || reqIdArg;
  if (!targetId) {
    return {
      success: false,
      error: `No captured request matched urlPattern '${urlPattern}'.`,
      errorCode: "element_not_found"
    };
  }

  const res = await ctx.cdp.getNetworkResponseBody(tabId, targetId);
  const maxChars = Math.max(200, Math.min(200_000, Number(args.maxChars ?? 20_000)));
  let displayBody = res.body;
  let parsedJson: unknown;

  if (!res.base64Encoded && args.parseJson !== false) {
    try {
      parsedJson = JSON.parse(res.body);
      displayBody = JSON.stringify(parsedJson, null, 2);
    } catch {
      // Leave raw body as-is if not JSON
    }
  }

  const truncated = displayBody.length > maxChars;
  if (truncated) {
    displayBody =
      displayBody.slice(0, maxChars) +
      `\n...[truncated at ${maxChars} of ${displayBody.length} chars]`;
  }

  return {
    success: true,
    output: [
      `${target?.method ?? "GET"} ${target?.status ?? ""} ${target?.url ?? targetId}`,
      displayBody || "(empty response body)"
    ].join("\n"),
    data: {
      tabId,
      requestId: targetId,
      url: target?.url,
      method: target?.method,
      status: target?.status,
      mimeType: target?.mimeType,
      requestHeaders: target?.requestHeaders,
      responseHeaders: target?.responseHeaders,
      base64Encoded: res.base64Encoded,
      truncated,
      body: res.body,
      ...(parsedJson !== undefined ? { json: parsedJson } : {})
    }
  };
}

export async function handleNetworkIntercept(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "");
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;

  if (action === "list_rules") {
    const rules = ctx.cdp.listInterceptRules(tabId);
    return {
      success: true,
      output: rules.length
        ? rules
            .map(
              (r) =>
                `[${r.id}] ${r.mode.toUpperCase()} ${r.method || "*"} ${r.urlPattern} (hits=${r.hitCount})`
            )
            .join("\n")
        : "No active intercept rules on this tab.",
      data: { tabId, count: rules.length, rules }
    };
  }

  if (action === "clear_rules") {
    const cleared = await ctx.cdp.clearInterceptRules(tabId);
    return {
      success: true,
      output: `Cleared ${cleared} intercept rule(s) on tab ${tabId}.`,
      data: { tabId, cleared }
    };
  }

  if (action === "remove_rule") {
    const ruleId = typeof args.ruleId === "string" ? args.ruleId.trim() : "";
    if (!ruleId) {
      return {
        success: false,
        error: "'ruleId' is required for remove_rule.",
        errorCode: "invalid_arguments"
      };
    }
    const removed = await ctx.cdp.removeInterceptRule(tabId, ruleId);
    return {
      success: removed,
      output: removed ? `Removed intercept rule '${ruleId}'.` : `Rule '${ruleId}' not found.`,
      ...(removed ? {} : { error: `Rule '${ruleId}' not found.`, errorCode: "element_not_found" as const }),
      data: { tabId, ruleId, removed }
    };
  }

  if (action === "add_rule") {
    const urlPattern = typeof args.urlPattern === "string" ? args.urlPattern.trim() : "";
    const mode = String(args.mode || "");
    if (!urlPattern || !["block", "mock", "modify_headers"].includes(mode)) {
      return {
        success: false,
        error: "add_rule requires 'urlPattern' and 'mode' ('block' | 'mock' | 'modify_headers').",
        errorCode: "invalid_arguments"
      };
    }

    const headers: Record<string, string> | undefined =
      args.headers && typeof args.headers === "object" && !Array.isArray(args.headers)
        ? Object.fromEntries(
            Object.entries(args.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)])
          )
        : undefined;

    const rule = await ctx.cdp.addInterceptRule(tabId, {
      id: typeof args.ruleId === "string" ? args.ruleId.trim() : undefined,
      urlPattern,
      method: typeof args.method === "string" && args.method.trim() ? args.method.trim().toUpperCase() : undefined,
      mode: mode as "block" | "mock" | "modify_headers",
      status: typeof args.status === "number" ? args.status : 200,
      body: typeof args.body === "string" ? args.body : undefined,
      contentType: typeof args.contentType === "string" ? args.contentType : undefined,
      headers
    });

    return {
      success: true,
      output: `Added intercept rule [${rule.id}] (${rule.mode} ${rule.method || "*"} ${rule.urlPattern}).`,
      data: { tabId, rule }
    };
  }

  return {
    success: false,
    error: `Unknown network_intercept action '${action}'.`,
    errorCode: "invalid_arguments"
  };
}

export async function handleDialog(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "get");
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;

  if (action === "get") {
    const dialogs = ctx.cdp.getOpenDialogs(tabId);
    return {
      success: true,
      output: dialogs.length
        ? `Open ${dialogs[0]!.type} dialog: "${dialogs[0]!.message}"`
        : "No open JavaScript dialog on this tab.",
      data: { tabId, dialog: dialogs[0] ?? null }
    };
  }

  if (action === "set_beforeunload_policy") {
    const policy = args.policy === "accept" ? "accept" : "dismiss";
    await ctx.cdp.attach(tabId);
    ctx.cdp.setBeforeunloadPolicy(tabId, policy);
    return {
      success: true,
      output: `Set beforeunload policy for tab ${tabId} to '${policy}'.`,
      data: { tabId, policy }
    };
  }

  const accept = action === "accept";
  const promptText = typeof args.promptText === "string" ? args.promptText : undefined;
  await ctx.cdp.handleDialog(tabId, accept, promptText);
  return {
    success: true,
    output: `Dialog ${accept ? "accepted" : "dismissed"} on tab ${tabId}.`
  };
}
