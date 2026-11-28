import type { ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

export async function handleWorkflowRecorder(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "status");

  if (action === "start") {
    const status = await ctx.workflowRecorder.start(
      typeof args.tabId === "number" ? args.tabId : undefined
    );
    return {
      success: true,
      output: `Workflow recording started${status.tabId ? ` on tab ${status.tabId}` : " across tabs"}.`,
      data: status
    };
  }

  if (action === "stop") {
    const status = await ctx.workflowRecorder.stop();
    return {
      success: true,
      output: `Workflow recording stopped (${status.eventCount} raw event(s), ${status.compiledStepCount} compiled step(s)).`,
      data: status
    };
  }

  if (action === "status") {
    const status = ctx.workflowRecorder.getStatus();
    return {
      success: true,
      output: status.recording
        ? `Recording active (${status.compiledStepCount} compiled step(s)).`
        : `Recorder idle (${status.compiledStepCount} compiled step(s) buffered).`,
      data: status
    };
  }

  if (action === "clear") {
    const status = await ctx.workflowRecorder.clear();
    return {
      success: true,
      output: "Cleared recorded workflow buffer.",
      data: status
    };
  }

  if (action === "save_as_shortcut") {
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (!name) {
      return {
        success: false,
        error: "'name' is required for save_as_shortcut.",
        errorCode: "invalid_arguments"
      };
    }
    const saved = await ctx.workflowRecorder.saveAsShortcut(
      name,
      typeof args.description === "string" ? args.description : undefined,
      ctx.shortcuts
    );
    return {
      success: true,
      output: `Saved recorded workflow as shortcut '${saved.name}' (${saved.steps.length} step(s)).`,
      data: saved
    };
  }

  return {
    success: false,
    error: `Unknown workflow_recorder action '${action}'.`,
    errorCode: "invalid_arguments"
  };
}
