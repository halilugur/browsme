import { formatScheduleSummary, type ShortcutStep, type ScheduleConfig, type ToolResult } from "@browsme/shared";
import type { ToolContext } from "./context.js";

export async function handleShortcutsList(
  _args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const list = await ctx.shortcuts.load();
  const lines = list.map(
    (s) =>
      `[${s.id}] ${s.name} (${s.steps.length} step(s)${s.schedule?.enabled ? `, ${formatScheduleSummary(s.schedule)}` : ""})`
  );
  return {
    success: true,
    output: lines.length ? lines.join("\n") : "No saved shortcuts.",
    data: { count: list.length, shortcuts: list }
  };
}

export async function handleShortcutsExecute(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const id = typeof args.id === "string" ? args.id : undefined;
  const name = typeof args.name === "string" ? args.name : undefined;
  if (!id && !name) {
    return {
      success: false,
      error: "Provide either 'id' or 'name' to execute a shortcut.",
      errorCode: "invalid_arguments"
    };
  }

  const variables: Record<string, string> = {};
  if (typeof args.variables === "object" && args.variables !== null) {
    for (const [k, v] of Object.entries(args.variables)) {
      variables[k] = String(v);
    }
  }

  const outcome = await ctx.shortcuts.execute(
    { id, name },
    (toolName, toolArgs, src) => ctx.executeTool(toolName, toolArgs, src),
    {
      tabId: typeof args.tabId === "number" ? args.tabId : undefined,
      variables,
      source: "shortcut"
    }
  );

  return {
    success: outcome.allSucceeded,
    output: `Executed shortcut '${outcome.shortcut.name}': ${outcome.stepResults.filter((r) => r.result.success).length}/${outcome.stepResults.length} step(s) succeeded.`,
    data: outcome
  };
}

export async function handleShortcutsSave(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const name = typeof args.name === "string" ? args.name.trim() : "";
  const steps = Array.isArray(args.steps) ? (args.steps as ShortcutStep[]) : [];
  if (!name || steps.length === 0) {
    return {
      success: false,
      error: "'name' and non-empty 'steps' array are required.",
      errorCode: "invalid_arguments"
    };
  }

  const saved = await ctx.shortcuts.save({
    id: typeof args.id === "string" ? args.id : undefined,
    name,
    description: typeof args.description === "string" ? args.description : undefined,
    steps,
    schedule:
      typeof args.schedule === "object" && args.schedule !== null
        ? (args.schedule as ScheduleConfig)
        : undefined
  });

  return {
    success: true,
    output: `Saved shortcut '${saved.name}' (id: ${saved.id}).`,
    data: saved
  };
}

export async function handleShortcutsDelete(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!id) {
    return {
      success: false,
      error: "'id' is required.",
      errorCode: "invalid_arguments"
    };
  }
  const deleted = await ctx.shortcuts.delete(id);
  return {
    success: deleted,
    output: deleted ? `Deleted shortcut '${id}'.` : `Shortcut '${id}' not found.`,
    error: deleted ? undefined : `Shortcut '${id}' not found.`,
    errorCode: deleted ? undefined : "element_not_found"
  };
}
