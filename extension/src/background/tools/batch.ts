import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

interface BatchActionItem {
  tool: string;
  args: Record<string, unknown>;
  delayAfterMs?: number;
}

export async function handleBrowserBatch(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const actions = Array.isArray(args.actions)
    ? (args.actions as BatchActionItem[])
    : [];
  if (actions.length === 0) {
    return {
      success: false,
      error: "'actions' must be a non-empty array.",
      errorCode: "invalid_arguments"
    };
  }

  const defaultTabId = typeof args.tabId === "number" ? args.tabId : undefined;
  const stopOnError = args.stopOnError !== false;
  const results: Array<{ index: number; tool: string; result: ToolResult }> = [];
  let allSucceeded = true;

  for (let i = 0; i < actions.length; i++) {
    if (ctx.signal.aborted) {
      return {
        success: false,
        error: "Batch execution stopped by user.",
        errorCode: "aborted",
        data: { completed: results.length, results }
      };
    }

    const item = actions[i]!;
    if (item.tool === "browser_batch") {
      const errRes: ToolResult = {
        success: false,
        error: "Nested browser_batch calls are not allowed.",
        errorCode: "invalid_arguments"
      };
      results.push({ index: i, tool: item.tool, result: errRes });
      allSucceeded = false;
      if (stopOnError) break;
      continue;
    }

    const mergedArgs: Record<string, unknown> = { ...(item.args || {}) };
    if (defaultTabId !== undefined && mergedArgs.tabId === undefined) {
      mergedArgs.tabId = defaultTabId;
    }

    const res = await ctx.executeTool(item.tool, mergedArgs, ctx.source);
    results.push({ index: i, tool: item.tool, result: res });

    if (!res.success) {
      allSucceeded = false;
      if (stopOnError) break;
    }

    if (item.delayAfterMs && item.delayAfterMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(item.delayAfterMs!, 10_000)));
    }
  }

  const okCount = results.filter((r) => r.result.success).length;
  return {
    success: allSucceeded,
    output: `Batch finished: ${okCount}/${actions.length} action(s) succeeded.`,
    error: allSucceeded ? undefined : results.find((r) => !r.result.success)?.result.error,
    data: {
      total: actions.length,
      executed: results.length,
      succeeded: okCount,
      results
    }
  };
}
